// Tells which answers came from an Orca automation (a scheduled run), from Orca's run history.
// A run opens its own tab: a chat that Orca names in the run, or a terminal named after the run.
import type { Entry } from './protocol'
import { retrying, runCli, shared } from './reader'

export type Run = {
  id: string
  automationId: string
  /** "<automation name> run <n>": also the name of the terminal tab the run opens. */
  title: string
  /** Workspace name as Orca shows it. */
  workspace: string
  kind: 'chat' | 'terminal'
  chatSessionId?: string
  startedAt: number
  /** Orca's run status: dispatched and running while the agent works, then completed (or failed). */
  status?: string
  /** The end of the run's output as Orca kept it (terminal runs). */
  output?: string
}

/** True while Orca still counts the run as going. */
export function isRunGoing(r: Pick<Run, 'status'>): boolean {
  return r.status === 'dispatched' || r.status === 'running' || r.status === 'pending' || r.status === 'queued'
}

const TOOL_CALL = /^[A-Za-z_][\w.-]*\(/
const FOOTER = /^(✻|─|❯|⏵)/

/**
 * The agent's last message in a terminal run's output. Orca keeps only a one-line summary of a
 * terminal agent's answer, so the tag ([확인요청], [보고]) is read from here. A Claude Code screen
 * marks each message with "● " and indents its next lines by two spaces; tool calls look like
 * "● Write(...)" and are skipped.
 */
export function lastAgentMessage(output: string | undefined): string | null {
  if (!output) return null
  const lines = output.replace(/\r/g, '').split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^● (.*)$/.exec(lines[i])
    if (!m || !m[1].trim() || TOOL_CALL.test(m[1])) continue
    const out = [m[1]]
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]
      if (FOOTER.test(l) || l.startsWith('●')) break
      if (l.trim() && !l.startsWith('  ')) break
      out.push(l.startsWith('  ') ? l.slice(2) : l)
    }
    return out.join('\n').trim() || null
  }
  return null
}

/** A run's output without the terminal's frame: rule lines, the empty prompt and the mode bar. */
export function cleanOutput(output: string): string {
  return output
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => !/^\s*─{3,}\s*$/.test(l) && !/^\s*❯\s*$/.test(l) && !/^\s*⏵⏵/.test(l))
    .join('\n')
    .trim()
}

/** An answer this long after its run started is no longer counted as the run's. */
export const RUN_WINDOW_MS = 3 * 60 * 60_000

export type RunMatch = { runId: string; automationId: string }

/**
 * The run an answer belongs to, if any. A terminal run's tab can answer several times, so every answer
 * in it counts; a chat run can reuse a chat the owner also talks in, so only its first answer counts.
 */
export function matchRun(
  e: Pick<Entry, 'chat' | 'workspace' | 'sessionId' | 'terminalId' | 'at'>,
  runs: readonly Run[],
  feed: readonly Entry[]
): RunMatch | undefined {
  const near = (r: Run) => e.at >= r.startedAt - 60_000 && e.at <= r.startedAt + RUN_WINDOW_MS
  const of = (r: Run | undefined): RunMatch | undefined => (r ? { runId: r.id, automationId: r.automationId } : undefined)
  if (e.terminalId) {
    const before = feed.find((x) => x.terminalId === e.terminalId && x.runId && x.automationId)
    if (before) return { runId: before.runId!, automationId: before.automationId! }
    const terminals = runs.filter((r) => r.kind === 'terminal' && near(r))
    const byTitle = terminals.find((r) => r.title === e.chat)
    if (byTitle) return of(byTitle)
    // The agent may rename its tab (e.g. "12/23(수) 지표 보고"): then the latest run in that workspace.
    return of(terminals.filter((r) => r.workspace && r.workspace === e.workspace).sort((a, b) => b.startedAt - a.startedAt)[0])
  }
  if (e.sessionId) {
    const r = runs.find((x) => x.kind === 'chat' && x.chatSessionId === e.sessionId && near(x))
    if (r && !feed.some((x) => x.runId === r.id)) return of(r)
  }
  return undefined
}

export function parseRuns(result: any): Run[] {
  const list: any[] = Array.isArray(result?.runs) ? result.runs : []
  return list
    .filter((r) => r && typeof r.id === 'string' && typeof r.startedAt === 'number')
    .map((r) => ({
      id: r.id,
      automationId: String(r.automationId ?? ''),
      title: String(r.title ?? ''),
      workspace: String(r.workspaceDisplayName ?? ''),
      kind: r.sessionKind === 'chat' ? 'chat' : 'terminal',
      chatSessionId: typeof r.chatSessionId === 'string' ? r.chatSessionId : undefined,
      startedAt: r.startedAt,
      status: typeof r.status === 'string' ? r.status : undefined,
      output: typeof r.outputSnapshot?.content === 'string' ? r.outputSnapshot.content : undefined
    }))
}

/** Recent runs, or one automation's runs. */
export type RunSource = (automationId?: string) => Promise<Run[]>

// Callers at the same moment share one call, but each gets a list made after it asked: a run that
// started a second ago must be in it (a cached list missed one in a live test).
const recent = shared(() => retrying(async () => parseRuns(await runCli(['automations', 'runs', '--limit', '30']))))

export const cliRuns: RunSource = async (automationId) => {
  if (automationId) return parseRuns(await retrying(() => runCli(['automations', 'runs', '--id', automationId, '--limit', '20'])))
  return recent()
}

let source: RunSource | null = null
export function getRuns(): RunSource {
  return source ?? cliRuns
}
/** Tests swap in their own run history; null restores the CLI. */
export function setRuns(next: RunSource | null): void {
  source = next
}
