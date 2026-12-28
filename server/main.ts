import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { loadConfig } from './config.ts'
import { createApp } from './http/app.ts'
import { openDb } from './store/db.ts'
import { keepClean } from './store/settings.ts'

function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

try {
  const config = loadConfig()
  const db = openDb(join(config.dataDir, 'backstep.db'))
  const app = createApp({ db, key: config.key, port: config.port, dataDir: config.dataDir })

  app.once('error', (error: NodeJS.ErrnoException) =>
    stop(error.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Set BACKSTEP_PORT to use another.` : error.message))

  app.listen(config.port, '127.0.0.1', () => {
    keepClean(db)
    const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`
    console.log(`Backstep is running at ${url}\n\nTo connect an agent, set these before starting it:\n  BACKSTEP_URL=${url}\n  BACKSTEP_KEY=${config.key}\n\nPress Ctrl+C to stop.`)
  })

  process.once('SIGINT', () => {
    app.closeAllConnections()
    db.close()
    process.exit(0)
  })
} catch (error) {
  stop((error as Error).message)
}
