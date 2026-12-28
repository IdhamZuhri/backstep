import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import { HttpError } from './body.ts'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
}

const policy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'"

export async function serveFile(res: ServerResponse, webDir: string, pathname: string): Promise<void> {
  const root = resolve(webDir)
  let name: string
  try {
    name = decodeURIComponent(pathname)
  } catch {
    throw new HttpError(400, 'The address is not valid.')
  }
  let file = resolve(join(root, name))
  if (name.includes('\0') || (file !== root && !file.startsWith(root + sep))) throw new HttpError(404, 'Page not found.')
  // Addresses without a file extension are pages inside the web app. The ids of runs and conversations may contain dots.
  if (!extname(file) || /^\/(runs|conversations)\//.test(name)) file = join(root, 'index.html')

  let content: Buffer
  try {
    content = await readFile(file)
  } catch {
    const missingBuild = file === join(root, 'index.html')
    throw new HttpError(404, missingBuild ? 'The web app is not built yet. Run: npm run build' : 'Page not found.')
  }
  res.writeHead(200, {
    'content-type': types[extname(file)] ?? 'application/octet-stream',
    'content-security-policy': policy,
    'cache-control': file.includes(`${sep}assets${sep}`) ? 'max-age=31536000, immutable' : 'no-cache',
  })
  res.end(content)
}
