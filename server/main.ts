import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { loadConfig } from './config.ts'
import { createApp } from './http/app.ts'
import { markStopped } from './runner/experiment.ts'
import { markAttacksStopped } from './security/runner.ts'
import { openDb } from './store/db.ts'
import { keepClean } from './store/settings.ts'

function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

try {
  const config = loadConfig()
  const db = openDb(join(config.dataDir, 'clearun.db'))
  const app = createApp({ db, key: config.key, port: config.port, dataDir: config.dataDir })

  app.once('error', (error: NodeJS.ErrnoException) =>
    stop(error.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Set CLEARUN_PORT to use another.` : error.message))

  app.listen(config.port, '127.0.0.1', () => {
    keepClean(db)
    markStopped(db)
    markAttacksStopped(db)
    app.worker.start()
    const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`
    console.log(`Clearun is running at ${url}\n\nTo connect an agent, set these before starting it:\n  CLEARUN_URL=${url}\n  CLEARUN_KEY=${config.key}\n\nPress Ctrl+C to stop.`)
  })

  // SIGHUP is what Node reports when the window is closed on Windows.
  let stopping = false
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (stopping) return
      stopping = true
      void Promise.allSettled([app.stopTests(), app.worker.stop()]).finally(() => {
        app.closeAllConnections()
        db.close()
        process.exit(0)
      })
    })
  }
} catch (error) {
  stop((error as Error).message)
}
