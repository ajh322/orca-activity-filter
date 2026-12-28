// Reads a finished chat's last answer through Orca's own CLI (`orca agent list` / `orca agent read`).
// The host API gives agent status and titles but not what an agent said; the CLI reads the
// conversation itself (a chat's history or a terminal agent's transcript). Nothing read here is
// stored: the worker keeps only the tag, a short first line and names.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type ReadQuery = {
  paneKey: string
  sessionId?: string
  terminalId?: string
  /** Names the workspace of a chat Orca does not list (a bot's background run). */
  workspaceId?: string
  /** Do not read the answer of a chat last active before this time. */
  activeSince?: number
}

export type ReadResult = {
  sessionId?: string
  /** Workspace display name. */
  workspace?: string
  /** Chat title. */
  chat?: string
  /** `worktreeId` from the CLI: the id `workspace.list`/`workspace.open` use. */
  worktreeId?: string
  /** The full last assistant message, or null when none could be read. */
  text: string | null
  /** Assistant messages of the same stretch before `text` (no user message in between), oldest first.
   *  A turn started by a background task can end right after another, so its 확인요청 is not last. */
  earlier?: string[]
  /** When the chat was last really active (chats only; a terminal agent's time is not reliable). */
  activeAt?: number
  /** State the transcript reports for its latest turn (`working` = reply may not be there yet). */
  state?: string
}

export type Reader = (q: ReadQuery) => Promise<ReadResult>

type ListedAgent = {
  orcaSessionId?: string
  paneKey?: string
  workspace?: string
  title?: string
  worktreeId?: string
  lastAssistantMessage?: string
  state?: string
  kind?: string
  updatedAt?: number
}

let cliPath: string | undefined

export function resolveCli(): string {
  if (cliPath) return cliPath
  const candidates: string[] = []
  // Orca 1.4.324 and later hand every plugin worker its own CLI's full path; older ones and
  // development setups fall through to the guesses below.
  for (const fromEnv of [process.env.ORCA_CLI_COMMAND, process.env.ORCA_CLI_PATH]) if (fromEnv) candidates.push(fromEnv)
  const exeDir = dirname(process.execPath)
  if (process.platform === 'win32') {
    candidates.push(join(exeDir, 'resources', 'bin', 'orca.exe'))
    if (process.env.LOCALAPPDATA) {
      candidates.push(join(process.env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'))
    }
  } else {
    candidates.push(join(exeDir, '..', 'Resources', 'bin', 'orca'))
    candidates.push(join(exeDir, 'resources', 'bin', 'orca'))
    candidates.push('/Applications/Orca.app/Contents/Resources/bin/orca')
  }
  cliPath = candidates.find((p) => {
    try {
      return existsSync(p)
    } catch {
      return false
    }
  }) ?? (process.platform === 'win32' ? 'orca.exe' : 'orca')
  return cliPath
}

export function runCli(args: string[]): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(
      resolveCli(),
      [...args, '--json'],
      { timeout: 20_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
      (err, stdout) => {
        if (err && !stdout) return reject(err)
        try {
          const parsed = JSON.parse(stdout)
          if (parsed && parsed.ok === false) return reject(new Error(parsed.error?.code ?? 'cli_error'))
          resolve(parsed?.result)
        } catch (e) {
          reject(err ?? e)
        }
      }
    )
  })
}

const isAnswer = (e: any) =>
  !!e && e.kind === 'message' && e.role === 'assistant' && typeof e.text === 'string' && !!e.text.trim()

/** The last assistant message, and the ones before it back to the previous user message. */
export function lastAssistant(entries: any[]): { text: string | null; earlier: string[] } {
  let i = entries.length - 1
  while (i >= 0 && !isAnswer(entries[i])) i--
  if (i < 0) return { text: null, earlier: [] }
  const earlier: string[] = []
  for (let j = i - 1; j >= 0; j--) {
    const e = entries[j]
    if (e && e.kind === 'message' && e.role === 'user') break
    if (isAnswer(e)) earlier.unshift(e.text)
  }
  return { text: entries[i].text, earlier }
}

/**
 * Lets callers that ask at the same moment share one run. A caller never joins a run that has already
 * started, as that one may show the state from before its event; all who come meanwhile share the next.
 */
export function shared<T>(run: () => Promise<T>): () => Promise<T> {
  let last: Promise<unknown> = Promise.resolve()
  let next: Promise<T> | undefined
  return () => {
    if (next) return next
    const mine = last.then(() => {
      next = undefined
      return run()
    })
    next = mine
    last = mine.catch(() => undefined)
    return mine
  }
}

/** Orca refuses some calls while busy (`runtime_unavailable`), so a failed one is tried again. */
export async function retrying<T>(run: () => Promise<T>, tries = 4, waitMs = 1000): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run()
    } catch (e) {
      if (i >= tries) throw e
      await new Promise((r) => setTimeout(r, waitMs))
    }
  }
}

// Orca can report 100+ chats within a second; one list call answers them all.
const listAgents = shared(() =>
  retrying(async (): Promise<ListedAgent[]> => {
    const list = await runCli(['agent', 'list'])
    if (!Array.isArray(list?.agents)) throw new Error('no agent list')
    return list.agents
  })
)

export const cliReader: Reader = async (q) => {
  let listed: ListedAgent | undefined
  let workspace: string | undefined
  try {
    const agents = await listAgents()
    listed =
      agents.find((a) => a.paneKey === q.paneKey) ??
      (q.sessionId ? agents.find((a) => a.orcaSessionId === q.sessionId) : undefined)
    workspace =
      listed?.workspace ?? (q.workspaceId ? agents.find((a) => a.worktreeId === q.workspaceId)?.workspace : undefined)
  } catch {
    // Fall through: `agent read` alone may still work when we know the session id.
  }
  const sessionId = q.sessionId ?? listed?.orcaSessionId
  const activeAt = listed?.kind === 'chat' && typeof listed.updatedAt === 'number' ? listed.updatedAt : undefined
  const idle = !!activeAt && q.activeSince !== undefined && activeAt < q.activeSince
  let text: string | null = null
  let earlier: string[] | undefined
  let state: string | undefined
  if (sessionId && !idle) {
    try {
      const read = await runCli(['agent', 'read', `orca_session_id:${sessionId}`, '--limit', '20'])
      const got = lastAssistant(Array.isArray(read?.entries) ? read.entries : [])
      text = got.text
      earlier = got.earlier.length ? got.earlier : undefined
      state = typeof read?.state === 'string' ? read.state : undefined
    } catch {
      // Use the list's shortened copy below.
    }
  }
  if (!text && listed?.lastAssistantMessage) text = listed.lastAssistantMessage
  return {
    sessionId,
    workspace,
    chat: listed?.title,
    worktreeId: listed?.worktreeId,
    activeAt,
    text,
    earlier,
    state
  }
}

// Kept on globalThis: the test kit may load the worker as its own module copy, so a module
// variable set by a test would not reach it.
const KEY = Symbol.for('activity-filter.reader')
const slot = globalThis as unknown as Record<symbol, Reader | undefined>

export function getReader(): Reader {
  return slot[KEY] ?? cliReader
}

/** Tests swap the CLI out. */
export function setReader(reader: Reader | null): void {
  slot[KEY] = reader ?? undefined
}
