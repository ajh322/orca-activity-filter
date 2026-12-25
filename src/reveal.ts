// Talks to Orca's runtime the way the `orca` CLI does: one JSON line over the local named pipe
// (or socket) listed in orca-runtime.json, with that file's auth token. None of this is a
// documented plugin API, so every caller has a fallback.
//
// Opening a chat: the plugin host API can only show a workspace or focus a terminal, and chats
// are not terminals. The runtime's `agentSession.reveal` opens and activates a chat tab; when it
// fails the worker falls back to the documented `workspace.open`.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'

export type RevealResult = { ok: true; workspaceId?: string } | { ok: false; error: string }
export type Revealer = (sessionId: string) => Promise<RevealResult>

function runtimeFile(): string {
  const env = process.env
  const dir =
    env.ORCA_USER_DATA_PATH ??
    (process.platform === 'win32'
      ? join(env.APPDATA ?? '', 'orca')
      : process.platform === 'darwin'
        ? join(env.HOME ?? '', 'Library', 'Application Support', 'orca')
        : join(env.XDG_CONFIG_HOME ?? join(env.HOME ?? '', '.config'), 'orca'))
  return join(dir, 'orca-runtime.json')
}

/** Calls one runtime method. Resolves with its `result`; rejects with a short Korean reason. */
export function runtimeCall(method: string, params: Record<string, unknown>, timeoutMs = 8000): Promise<any> {
  return new Promise((resolve, reject) => {
    let runtime: any
    try {
      runtime = JSON.parse(readFileSync(runtimeFile(), 'utf8'))
    } catch (e) {
      return reject(new Error(`Orca 실행 정보를 읽지 못했습니다: ${String((e as Error)?.message ?? e)}`))
    }
    const transports: any[] = Array.isArray(runtime?.transports) ? runtime.transports : []
    const t = transports.find((x) => x?.kind === 'named-pipe' || x?.kind === 'unix-socket' || x?.kind === 'unix') ?? transports[0]
    const endpoint: string | undefined = t?.endpoint ?? t?.path
    if (!endpoint || typeof runtime?.authToken !== 'string') return reject(new Error('Orca 연결 정보가 없습니다'))

    const id = randomUUID()
    let buf = ''
    let settled = false
    const finish = (err: Error | null, result?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sock.destroy()
      if (err) reject(err)
      else resolve(result)
    }
    const timer = setTimeout(() => finish(new Error('응답이 없습니다')), timeoutMs)
    const sock = createConnection(endpoint)
    sock.setEncoding('utf8')
    sock.on('connect', () => {
      sock.write(JSON.stringify({ id, authToken: runtime.authToken, method, params }) + '\n')
    })
    sock.on('data', (chunk: string) => {
      buf += chunk
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        let msg: any
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        if (msg?.id !== id) continue // keepalive frames
        if (msg.ok) return finish(null, msg.result)
        return finish(new Error(msg.error?.message ?? msg.error?.code ?? `${method} 실패`))
      }
    })
    sock.on('error', (e: Error) => finish(e))
    sock.on('close', () => finish(new Error('연결이 끊겼습니다')))
  })
}

export const pipeRevealer: Revealer = (sessionId) =>
  runtimeCall('agentSession.reveal', { sessionId }).then(
    (res: any): RevealResult =>
      res?.ok ? { ok: true, workspaceId: res.workspaceId } : { ok: false, error: res?.refusal?.message ?? '채팅을 열지 못했습니다' },
    (e: unknown): RevealResult => ({ ok: false, error: String((e as Error)?.message ?? e) })
  )

// On globalThis for the same reason as the reader: tests swap it out.
const KEY = Symbol.for('activity-filter.revealer')
const slot = globalThis as unknown as Record<symbol, Revealer | undefined>

export function getRevealer(): Revealer {
  return slot[KEY] ?? pipeRevealer
}

export function setRevealer(r: Revealer | null): void {
  slot[KEY] = r ?? undefined
}
