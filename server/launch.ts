/** Starts Clearun and opens it in the browser. Used by "Start Clearun.cmd". Options: --no-open, --no-build. */
import { execSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { loadConfig } from './config.ts'

const root = resolve(import.meta.dirname, '..')
const url = `http://127.0.0.1:${loadConfig().port}`

async function isRunning(): Promise<boolean> {
  try {
    const reply = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) })
    const body = (await reply.json()) as { ok?: unknown; version?: unknown }
    return body.ok === true && typeof body.version === 'string'
  } catch {
    return false
  }
}

function openBrowser(): void {
  if (process.argv.includes('--no-open')) return
  const [command, args]: [string, string[]] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]]
  spawn(command, args, { detached: true, stdio: 'ignore' }).on('error', () => console.log(`Open ${url} in your browser.`)).unref()
}

function prepare(): void {
  if (process.argv.includes('--no-build')) return
  const run = (command: string) => execSync(command, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
  if (!existsSync(join(root, 'node_modules', 'vite'))) {
    console.log('First start: getting the parts Clearun needs. This uses the internet once.')
    run('npm install')
  }
  console.log('Preparing the screens...')
  try {
    run('npm run build')
  } catch (error) {
    if (!existsSync(join(root, 'web', 'dist', 'index.html'))) throw error
    console.log('The screens could not be updated, so the earlier ones are used.')
  }
}

if (await isRunning()) {
  console.log(`Clearun is already running at ${url}`)
  openBrowser()
} else {
  prepare()
  await import('./main.ts')
  for (let tries = 0; tries < 50 && !(await isRunning()); tries++) await sleep(100)
  openBrowser()
}
