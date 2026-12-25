// Sends a reply to one answer from the board, in the form Orca's own "Reply" uses.
// Orca keeps no reply field: its composer puts a quote header in front of the message text
// (`> Replying to the earlier message from <name>:` and up to 500 characters of the answer, each
// line quoted), and the chat draws any user message that starts that way as a reply. Built the
// same way here, the message shows in Orca as a reply to that answer. Sent with `orca agent send`.
import { runCli } from './reader'

const EXCERPT_MAX = 500

/**
 * Orca's excerpt of a message (native-chat-reply-quote.ts, as of PR #77632): code fence lines
 * dropped; outside a fence, leading Markdown marks removed; inside one, lines kept as they are,
 * indentation and #, >, -, *, + included; 500 characters.
 */
export function replyExcerpt(text: string): string {
  let inFence = false
  let firstInFence: boolean | undefined
  const lines: string[] = []
  for (const l of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(l)) {
      inFence = !inFence
      continue
    }
    const kept = inFence ? l : l.replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+)/, '')
    if (firstInFence === undefined && kept.trim()) firstInFence = inFence
    lines.push(kept)
  }
  let t = lines.join('\n').replace(/^(\s*\n)+/, '').trimEnd()
  if (!firstInFence) t = t.trimStart()
  const chars = Array.from(t)
  return chars.length <= EXCERPT_MAX ? t : `${chars.slice(0, EXCERPT_MAX - 1).join('').trimEnd()}…`
}

/** The message text Orca's composer would send when replying to `answer` with `body`. */
export function replyMessage(answer: string, agentLabel: string, body: string): string {
  const quoted = replyExcerpt(answer)
    .split(/\r?\n/)
    .map((l) => (l.trim() ? `> ${l}` : '>'))
    .join('\n')
  const head = `> Replying to the earlier message from ${agentLabel.replace(/[\r\n]+/g, ' ')}:`
  return body.trim() ? `${head}\n${quoted}\n\n${body}` : `${head}\n${quoted}`
}

const AGENT_LABEL: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  opencode2: 'OpenCode',
  copilot: 'Copilot',
  cursor: 'Cursor',
  muse: 'Muse Code'
}

export function agentLabelOf(agent: string | undefined): string {
  if (!agent) return 'Agent'
  return AGENT_LABEL[agent] ?? agent.charAt(0).toUpperCase() + agent.slice(1)
}

export type ReplyQuery = { sessionId: string; text: string }
export type ReplyResult = { ok: true } | { ok: false; error: string }
export type Replier = (q: ReplyQuery) => Promise<ReplyResult>

/** The chat's agent (claude, codex, ...) as `orca agent list` names it. */
export async function agentOf(sessionId: string): Promise<string | undefined> {
  const list = await runCli(['agent', 'list']).catch(() => null)
  const agents: any[] = Array.isArray(list?.agents) ? list.agents : []
  return agents.find((a) => a?.orcaSessionId === sessionId)?.agent
}

export const cliReplier: Replier = ({ sessionId, text }) =>
  runCli(['agent', 'send', `orca_session_id:${sessionId}`, text]).then(
    (): ReplyResult => ({ ok: true }),
    (e: unknown): ReplyResult => ({ ok: false, error: `보내지 못했습니다: ${String((e as Error)?.message ?? e)}` })
  )

// On globalThis for the same reason as the reader: tests swap it out.
const KEY = Symbol.for('activity-filter.replier')
const AGENT_KEY = Symbol.for('activity-filter.agentOf')
const slot = globalThis as unknown as Record<symbol, any>

export function getReplier(): Replier {
  return slot[KEY] ?? cliReplier
}

export function getAgentOf(): (sessionId: string) => Promise<string | undefined> {
  return slot[AGENT_KEY] ?? agentOf
}

export function setReplier(r: Replier | null, agent?: (sessionId: string) => Promise<string | undefined>): void {
  slot[KEY] = r ?? undefined
  slot[AGENT_KEY] = r ? agent : undefined
}
