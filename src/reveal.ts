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
import { runCli } from './reader'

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

/**
 * Where a chat's or terminal's tab is: its workspace (`<repo id>::<path>`), tab and, for a
 * terminal, its pane, as its own host names them.
 */
export type ChatPlace = { worktreeId: string; tabId: string; leafId?: string }
export type Locator = (sessionId: string) => Promise<ChatPlace | null>
/** The same for a terminal, by the handle Orca gave it (`term_…`). */
export type TerminalLocator = (terminalId: string) => Promise<ChatPlace | null>
/** Opens a chat that lives on a paired Orca server in this computer's own Orca window. */
export type RemoteOpener = (place: ChatPlace) => Promise<RevealResult>

/**
 * A chat's tab is named `agent-session:<session id>`: Orca 1.4.326 and later (stablyai/orca#89093)
 * show that chat when a paired computer reveals a tab of that form. Earlier versions open only its
 * workspace whatever the tab is called.
 */
export function chatTabId(sessionId: string): string {
  return `agent-session:${sessionId}`
}

export const cliLocator: Locator = async (sessionId) => {
  const list = await runCli(['agent', 'list'])
  const a = (Array.isArray(list?.agents) ? list.agents : []).find((x: any) => x?.orcaSessionId === sessionId)
  if (typeof a?.worktreeId !== 'string' || !a.worktreeId) return null
  return { worktreeId: a.worktreeId, tabId: chatTabId(sessionId) }
}

/** `terminal.show` names a terminal's workspace, tab and pane; a closed terminal is not found. */
export const pipeTerminalLocator: TerminalLocator = async (terminalId) => {
  const r = await runtimeCall('terminal.show', { terminal: terminalId })
  const t = r?.terminal
  if (typeof t?.worktreeId !== 'string' || !t.worktreeId || typeof t?.tabId !== 'string' || !t.tabId) return null
  return { worktreeId: t.worktreeId, tabId: t.tabId, ...(typeof t.leafId === 'string' && t.leafId ? { leafId: t.leafId } : {}) }
}

/**
 * The way Orca's own CLI shows a paired server's terminal here (paired-terminal-desktop-reveal):
 * this computer's runtime gets `terminal.reveal` with the server as `runtime:<environment id>`, and
 * its window opens that workspace and activates the tab on the server for this window. It works
 * for chat tabs too. Each saved server is tried until one has the workspace.
 */
export const pipeRemoteOpener: RemoteOpener = async (place) => {
  const list = await runCli(['environment', 'list']).catch(() => null)
  const ids: string[] = (Array.isArray(list?.environments) ? list.environments : [])
    .map((e: any) => e?.id)
    .filter((id: unknown): id is string => typeof id === 'string' && !!id)
  if (!ids.length) return { ok: false, error: '이 컴퓨터의 Orca에 연결된 서버가 없습니다' }
  let error = 'Orca 창에서 그 탭을 찾지 못했습니다'
  for (const id of ids) {
    try {
      const r = await runtimeCall('terminal.reveal', { ...place, executionHostId: `runtime:${encodeURIComponent(id)}` })
      if (r?.reveal?.navigated) return { ok: true, workspaceId: place.worktreeId }
    } catch (e) {
      error = String((e as Error)?.message ?? e)
    }
  }
  return { ok: false, error }
}

const LOCATOR = Symbol.for('activity-filter.locator')
const OPENER = Symbol.for('activity-filter.remoteOpener')
const TERMINAL_LOCATOR = Symbol.for('activity-filter.terminalLocator')
const slots = globalThis as unknown as Record<symbol, any>

export function getLocator(): Locator {
  return slots[LOCATOR] ?? cliLocator
}

export function getTerminalLocator(): TerminalLocator {
  return slots[TERMINAL_LOCATOR] ?? pipeTerminalLocator
}

export function setTerminalLocator(locator: TerminalLocator | null): void {
  slots[TERMINAL_LOCATOR] = locator ?? undefined
}

export function getRemoteOpener(): RemoteOpener {
  return slots[OPENER] ?? pipeRemoteOpener
}

export function setRemoteOpening(locator: Locator | null, opener: RemoteOpener | null): void {
  slots[LOCATOR] = locator ?? undefined
  slots[OPENER] = opener ?? undefined
}

// On globalThis for the same reason as the reader: tests swap it out.
const KEY = Symbol.for('activity-filter.revealer')
const slot = globalThis as unknown as Record<symbol, Revealer | undefined>

export function getRevealer(): Revealer {
  return slot[KEY] ?? pipeRevealer
}

export function setRevealer(r: Revealer | null): void {
  slot[KEY] = r ?? undefined
}
