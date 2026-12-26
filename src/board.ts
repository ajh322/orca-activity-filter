// The feed in its own window: a small HTTP server on 127.0.0.1 that only this computer can reach,
// opened in an Edge (or Chrome) app window with no tabs or address bar. Every request needs the
// token in the URL, so other local pages cannot read the feed. The page itself is src/board-page.ts.
// To open it from another of the owner's computers, Tailscale Serve can pass tailnet requests on to
// 127.0.0.1 (README): the server still listens only here, and those requests carry a tailnet name.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import type { MessageResult } from './message'
import type { Entry, Filter } from './protocol'
import { boardPage } from './board-page'

export type BoardState = { entries: Entry[]; filter: Filter }

export type BoardActions = {
  state(): Promise<BoardState>
  setFilter(filter: unknown): Promise<void>
  open(id: string): Promise<{ opened: boolean; error?: string }>
  /** The full answer behind an entry, read from the chat when asked. */
  message(id: string): Promise<MessageResult>
  /** Sends `text` to the entry's chat as a reply to its answer. */
  reply(id: string, text: string): Promise<{ ok: boolean; error?: string }>
  /** The ids the window shows now (filter and search applied). */
  markRead(ids: string[]): Promise<void>
  remove(ids: string[]): Promise<void>
  /** Where an entry's chat tab is, so another computer paired to this one can open it itself. */
  where?(id: string): Promise<{ ok: boolean; sessionId?: string; terminalId?: string; worktreeId?: string; tabId?: string; leafId?: string; error?: string }>
}

export type Board = {
  url: string
  /** Sends the current state to every open board window. */
  push(state: BoardState): void
  close(): Promise<void>
}

/** A fixed port keeps an open board window working after the worker restarts. */
export const PREFERRED_PORT = 47815

export async function startBoard(token: string, actions: BoardActions, port = PREFERRED_PORT): Promise<Board> {
  const clients = new Set<any>()
  const server = createServer((req: any, res: any) => {
    void handle(req, res).catch((e: unknown) => {
      if (!res.headersSent) send(res, 500, { error: String((e as Error)?.message ?? e) })
    })
  })

  async function handle(req: any, res: any): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    // Only under this computer's own or tailnet names (stops DNS-rebinding pages), with the token.
    if (!allowedHost(String(req.headers.host ?? ''))) return send(res, 403, { error: 'host' })
    if (url.searchParams.get('t') !== token) return send(res, 403, { error: 'token' })

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      return void res.end(boardPage(token))
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, await actions.state())
    if (req.method === 'GET' && url.pathname === '/api/message') return send(res, 200, await actions.message(url.searchParams.get('id') ?? ''))
    if (req.method === 'GET' && url.pathname === '/api/where' && actions.where)
      return send(res, 200, await actions.where(url.searchParams.get('id') ?? ''))
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
      res.write(`event: state\ndata: ${JSON.stringify(await actions.state())}\n\n`)
      clients.add(res)
      req.on('close', () => clients.delete(res))
      return
    }
    if (req.method === 'POST') {
      const body = await readJson(req)
      if (url.pathname === '/api/filter') return (await actions.setFilter(body.filter), send(res, 200, { ok: true }))
      if (url.pathname === '/api/open') return send(res, 200, await actions.open(String(body.id ?? '')))
      if (url.pathname === '/api/reply') return send(res, 200, await actions.reply(String(body.id ?? ''), String(body.text ?? '')))
      if (url.pathname === '/api/read') {
        await actions.markRead(idsOf(body))
        return send(res, 200, { ok: true })
      }
      if (url.pathname === '/api/remove') return (await actions.remove(idsOf(body)), send(res, 200, { ok: true }))
    }
    send(res, 404, { error: 'not found' })
  }

  // Keeps proxies and the browser from dropping an idle event stream.
  const ping = setInterval(() => {
    for (const c of clients) c.write(': ping\n\n')
  }, 25_000)
  ;(ping as unknown as { unref?: () => void }).unref?.()

  const bound = await listen(server, port).catch(() => listen(server, 0))
  return {
    url: `http://127.0.0.1:${bound}/?t=${token}`,
    push(state) {
      const msg = `event: state\ndata: ${JSON.stringify(state)}\n\n`
      for (const c of clients) c.write(msg)
    },
    close() {
      clearInterval(ping)
      for (const c of clients) c.end()
      clients.clear()
      return new Promise((r) => server.close(() => r()))
    }
  }
}

/**
 * Host names the board answers to: this computer's loopback, and the names Tailscale gives it
 * (a 100.64.0.0/10 address, `*.ts.net`, or this computer's bare name), which only reach it
 * through Tailscale Serve, as the server listens on 127.0.0.1 alone.
 */
export function allowedHost(host: string, machine = process.env.COMPUTERNAME ?? process.env.HOSTNAME ?? ''): boolean {
  const name = host.replace(/:\d+$/, '').toLowerCase()
  if (name === '127.0.0.1' || name === 'localhost') return true
  const ip = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(name)
  if (ip) return Number(ip[1]) >= 64 && Number(ip[1]) <= 127
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(name)) return true
  return !!machine && name === machine.toLowerCase()
}

function listen(server: any, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (e: unknown) => {
      server.off('listening', onListening)
      reject(e)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve(server.address().port)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, '127.0.0.1')
  })
}

function idsOf(body: any): string[] {
  return Array.isArray(body?.ids) ? body.ids.filter((x: unknown): x is string => typeof x === 'string') : []
}

function send(res: any, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

function readJson(req: any): Promise<any> {
  return new Promise((resolve) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c: string) => {
      raw += c
      if (raw.length > 64 * 1024) req.destroy()
    })
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        resolve({})
      }
    })
    req.on('error', () => resolve({}))
  })
}

/** Opens `url` as an app window (no tabs, no address bar); the default browser when neither is found. */
export function openAppWindow(url: string): void {
  const env = process.env
  const browsers =
    process.platform === 'win32'
      ? [
          join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          join(env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          join(env.ProgramFiles ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          join(env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe')
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
          ]
        : ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium']
  const browser = browsers.find((p) => {
    try {
      return !!p && existsSync(p)
    } catch {
      return false
    }
  })
  const [cmd, args] = browser
    ? [browser, [`--app=${url}`, '--window-size=640,860']]
    : process.platform === 'win32'
      ? ['cmd.exe', ['/c', 'start', '', url]]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]]
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: !browser })
  // A failed start is reported as an event; unhandled it would stop the worker.
  child.on('error', () => undefined)
  child.unref()
}
