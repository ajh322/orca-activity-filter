// Reads a finished chat's last answer through Orca's own CLI (`orca agent list` / `orca agent read`).
// The host API gives agent status and titles but not what an agent said; the CLI reads the
// conversation itself (a chat's history or a terminal agent's transcript). Nothing read here is
// stored: the worker keeps only the tag, a short first line and names.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type ReadQuery = { paneKey: string; sessionId?: string; terminalId?: string }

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
}

let cliPath: string | undefined

function resolveCli(): string {
  if (cliPath) return cliPath
  const candidates: string[] = []
  const fromEnv = process.env.ORCA_CLI_PATH
  if (fromEnv) candidates.push(fromEnv)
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

function runCli(args: string[]): Promise<any> {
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

function lastAssistant(entries: any[]): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]
    if (e && e.kind === 'message' && e.role === 'assistant' && typeof e.text === 'string' && e.text.trim()) {
      return e.text
    }
  }
  return null
}

export const cliReader: Reader = async (q) => {
  let listed: ListedAgent | undefined
  try {
    const list = await runCli(['agent', 'list'])
    const agents: ListedAgent[] = Array.isArray(list?.agents) ? list.agents : []
    listed =
      agents.find((a) => a.paneKey === q.paneKey) ??
      (q.sessionId ? agents.find((a) => a.orcaSessionId === q.sessionId) : undefined)
  } catch {
    // Fall through: `agent read` alone may still work when we know the session id.
  }
  const sessionId = q.sessionId ?? listed?.orcaSessionId
  let text: string | null = null
  let state: string | undefined
  if (sessionId) {
    try {
      const read = await runCli(['agent', 'read', `orca_session_id:${sessionId}`, '--limit', '8'])
      text = lastAssistant(Array.isArray(read?.entries) ? read.entries : [])
      state = typeof read?.state === 'string' ? read.state : undefined
    } catch {
      // Use the list's shortened copy below.
    }
  }
  if (!text && listed?.lastAssistantMessage) text = listed.lastAssistantMessage
  return {
    sessionId,
    workspace: listed?.workspace,
    chat: listed?.title,
    worktreeId: listed?.worktreeId,
    text,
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
