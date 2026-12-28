import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export interface Config {
  dataDir: string
  port: number
  key: string
}

const projectDir = resolve(import.meta.dirname, '..')

export const newKey = () => randomBytes(32).toString('base64url')

export function saveKey(dataDir: string, key: string): void {
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ key }, null, 2) + '\n', { mode: 0o600 })
}

export function loadConfig(dataDir = process.env.BACKSTEP_DATA || join(projectDir, 'data')): Config {
  mkdirSync(dataDir, { recursive: true })
  const file = join(dataDir, 'config.json')
  if (!existsSync(file)) saveKey(dataDir, newKey())
  const { key } = JSON.parse(readFileSync(file, 'utf8')) as { key: string }

  const port = Number(process.env.BACKSTEP_PORT || 4747)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('BACKSTEP_PORT must be a number from 0 to 65535.')
  return { dataDir, port, key }
}
