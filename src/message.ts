// Finds the full answer behind a feed entry, and the question it answered, when the user asks.
// The feed keeps only a first-line preview, so this reads the chat's own history through the
// runtime (`agentSession.find`, `agentSession.item`, `agentSession.history`), which reads Orca's
// journal and leaves the chat's view alone. Nothing read here is stored.
import { runtimeCall } from './reveal'
import { fingerprint } from './tags'

export type MessageQuery = {
  sessionId: string
  /** The stored first-line preview (tag removed, maybe cut with "…"). */
  preview: string
  /** When the chat finished; the answer was written just before. */
  at: number
  /** Fingerprint of the answer's start, when it was read. */
  fp?: string
}

export type MessageResult =
  | { ok: true; text: string; prompt?: string; at?: number }
  | { ok: false; error: string }

export type Messenger = (q: MessageQuery) => Promise<MessageResult>

/** One runtime call: resolves with its result, rejects on error. Tests pass a fake. */
export type Rpc = (method: string, params: Record<string, unknown>) => Promise<any>

type Item = {
  itemId: string
  sequence: number
  observedAt?: number
  body?: { kind?: string; role?: string; command?: unknown; blocks?: { type?: string; text?: string }[] }
}

function textOf(item: Item): string {
  const blocks = Array.isArray(item.body?.blocks) ? item.body!.blocks! : []
  return blocks
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text!)
    .join('\n\n')
}

const isAnswer = (i: Item | null | undefined): i is Item =>
  !!i && i.body?.kind === 'message' && i.body.role === 'assistant' && !!textOf(i).trim()

const isPrompt = (i: Item | null | undefined): i is Item =>
  !!i && i.body?.kind === 'message' && i.body.role === 'user' && !i.body.command && !!textOf(i).trim()

const NEEDLE_MAX = 40
const NEEDLE_MIN = 6

/**
 * Search strings from the preview. Orca's find matches within one rendered piece of text, so a
 * search cannot run across `code`, **bold**, a link or a web address: the preview is split at those marks (link
 * targets dropped) and the pieces are tried in order, the first piece first, then the longest.
 */
export function needles(preview: string): string[] {
  // Link targets and bare web addresses render as their own pieces (or not at all).
  const p = preview
    .replace(/…$/, '')
    .replace(/\]\([^)]*\)?/g, '`')
    .replace(/https?:\/\/\S*/g, '`')
  const pieces = p
    .split(/`|\*\*|__|~~|[[\]*<>]/)
    .map((s) => Array.from(s.trim()).slice(0, NEEDLE_MAX).join('').trim())
    .filter((s) => Array.from(s).length >= NEEDLE_MIN)
  const [first, ...rest] = pieces
  const ordered = first ? [first, ...rest.sort((a, b) => b.length - a.length)] : []
  const out = [...new Set(ordered)].slice(0, 3)
  // A preview with no piece long enough: its start as it is.
  if (!out.length) {
    const s = Array.from(preview.replace(/…$/, '').trim()).slice(0, NEEDLE_MAX).join('').trim()
    if (s) out.push(s)
  }
  return out
}

/** How many matches of one search are checked, newest first. */
const MAX_CANDIDATES = 30
/** An answer this close to the entry's time is taken without looking further. */
const CLOSE_MS = 120_000

async function findAnswer(rpc: Rpc, q: MessageQuery): Promise<Item | null> {
  for (const query of needles(q.preview)) {
    const first = await rpc('agentSession.find', { sessionId: q.sessionId, query })
    const total = Number(first?.totalMatches) || 0
    if (!total) continue
    const seen = new Set<string>()
    let best: Item | null = null
    const distance = (i: Item) => Math.abs((i.observedAt ?? 0) - q.at)
    for (let index = total - 1, tried = 0; index >= 0 && tried < MAX_CANDIDATES; index--, tried++) {
      const r = index === (first?.match?.index ?? 0) ? first : await rpc('agentSession.find', { sessionId: q.sessionId, query, index })
      const itemId: string | undefined = r?.match?.itemId
      if (!itemId || seen.has(itemId)) continue
      seen.add(itemId)
      const item: Item | null = (await rpc('agentSession.item', { sessionId: q.sessionId, itemId }))?.item ?? null
      if (!isAnswer(item)) continue
      if (q.fp && fingerprint(textOf(item)) === q.fp) return item
      if (!best || distance(item) < distance(best)) best = item
      if (!q.fp && distance(item) < CLOSE_MS) break
    }
    if (best) return best
  }
  return null
}

/** The last real question (not a slash command) before the answer, from up to 200 earlier items. */
async function promptBefore(rpc: Rpc, sessionId: string, answer: Item): Promise<string | undefined> {
  const tail = await rpc('agentSession.history', { sessionId, direction: 'tail', limit: 1 })
  const epoch: string | undefined = tail?.page?.epoch
  if (!epoch) return undefined
  const page = await rpc('agentSession.history', {
    sessionId,
    direction: 'before',
    cursor: { epoch, sequence: answer.sequence },
    limit: 200
  })
  const items: Item[] = Array.isArray(page?.page?.items) ? page.page.items : []
  for (let i = items.length - 1; i >= 0; i--) if (isPrompt(items[i])) return textOf(items[i])
  return undefined
}

export async function readMessage(rpc: Rpc, q: MessageQuery): Promise<MessageResult> {
  const answer = await findAnswer(rpc, q)
  if (!answer) return { ok: false, error: '채팅 기록에서 이 답을 찾지 못했습니다' }
  const prompt = await promptBefore(rpc, q.sessionId, answer).catch(() => undefined)
  return { ok: true, text: textOf(answer), prompt, at: answer.observedAt }
}

export const pipeMessenger: Messenger = (q) =>
  readMessage((method, params) => runtimeCall(method, params, 10_000), q).catch((e: unknown) => ({
    ok: false as const,
    error: String((e as Error)?.message ?? e)
  }))

// On globalThis for the same reason as the reader: tests swap it out.
const KEY = Symbol.for('activity-filter.messenger')
const slot = globalThis as unknown as Record<symbol, Messenger | undefined>

export function getMessenger(): Messenger {
  return slot[KEY] ?? pipeMessenger
}

export function setMessenger(m: Messenger | null): void {
  slot[KEY] = m ?? undefined
}
