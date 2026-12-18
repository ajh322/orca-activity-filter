// Opens a chat's own tab in Orca by its session id.
// The plugin host API can only show a workspace or focus a terminal, and chats are not terminals.
// Orca's runtime has `agentSession.reveal`, which opens and activates a chat tab; this calls it the
// way the `orca` CLI talks to the runtime: one JSON line over the local named pipe (or socket)
// listed in orca-runtime.json, with that file's auth token. It is not a documented plugin API, so
// every failure here falls back to the documented `workspace.open`.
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

export const pipeRevealer: Revealer = (sessionId) =>
  new Promise((resolve) => {
    let runtime: any
    try {
      runtime = JSON.parse(readFileSync(runtimeFile(), 'utf8'))
    } catch (e) {
      return resolve({ ok: false, error: `Orca 실행 정보를 읽지 못했습니다: ${String((e as Error)?.message ?? e)}` })
    }
    const transports: any[] = Array.isArray(runtime?.transports) ? runtime.transports : []
    const t = transports.find((x) => x?.kind === 'named-pipe' || x?.kind === 'unix-socket' || x?.kind === 'unix') ?? transports[0]
    const endpoint: string | undefined = t?.endpoint ?? t?.path
    if (!endpoint || typeof runtime?.authToken !== 'string') return resolve({ ok: false, error: 'Orca 연결 정보가 없습니다' })

    const id = randomUUID()
    let buf = ''
    let settled = false
    const finish = (r: RevealResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sock.destroy()
      resolve(r)
    }
    const timer = setTimeout(() => finish({ ok: false, error: '응답이 없습니다' }), 8000)
    const sock = createConnection(endpoint)
    sock.setEncoding('utf8')
    sock.on('connect', () => {
      sock.write(JSON.stringify({ id, authToken: runtime.authToken, method: 'agentSession.reveal', params: { sessionId } }) + '\n')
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
        const res = msg.result
        if (msg.ok && res?.ok) return finish({ ok: true, workspaceId: res.workspaceId })
        return finish({ ok: false, error: res?.refusal?.message ?? msg.error?.message ?? msg.error?.code ?? '채팅을 열지 못했습니다' })
      }
    })
    sock.on('error', (e: Error) => finish({ ok: false, error: e.message }))
    sock.on('close', () => finish({ ok: false, error: '연결이 끊겼습니다' }))
  })

// On globalThis for the same reason as the reader: tests swap it out.
const KEY = Symbol.for('activity-filter.revealer')
const slot = globalThis as unknown as Record<symbol, Revealer | undefined>

export function getRevealer(): Revealer {
  return slot[KEY] ?? pipeRevealer
}

export function setRevealer(r: Revealer | null): void {
  slot[KEY] = r ?? undefined
}
