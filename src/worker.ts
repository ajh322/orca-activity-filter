// Watches chats finish, reads the first line of each last answer, and keeps a short tagged feed.
// Storage holds only: tag, first-line preview (~100 chars), workspace and chat names, times, ids.
// A full answer is read from the chat's history only when the board asks for it, and not stored.
import { randomBytes } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { openAppWindow, PREFERRED_PORT, startBoard, type Board, type BoardState } from './board'
import { categoryOf, FEED_KEYS, FILTER_KEY, filterSummary, normalizeFilter, TAG_LABEL, type Entry } from './protocol'
import { getMessenger, type MessageResult } from './message'
import { getReader, type Reader } from './reader'
import { agentLabelOf, getAgentOf, getReplier, replyMessage, type ReplyResult } from './reply'
import { followRemote, parseRemote, remoteCall, type Remote } from './remote'
import { chatTabId, getLocator, getRemoteOpener, getRevealer, getTerminalLocator } from './reveal'
import { getUpdater, type UpdateInfo } from './update'
import { cleanOutput, getRuns, isRunGoing, lastAgentMessage, matchRun, type Run } from './schedule'
import { cut, fingerprint, parseTag, sessionIdFromPaneKey } from './tags'

const PORT_KEY = 'boardPort'
const TOKEN_KEY = 'boardToken'
/** The last answer's fingerprint per chat. Outlives the entry, so a deleted answer stays deleted. */
const SEEN_KEY = 'seen'
const MAX_SEEN = 2000
/** Orca repeats `done` for long-idle chats (every 35 minutes, seen in 1.4.315): one this much later
 *  than the chat's last activity is a repeat, not a new answer. */
const REPLAY_MS = 10 * 60_000
const STATUS_ID = 'summary'
/** The setting that points this computer at another computer's board (remote.ts). */
export const REMOTE_SETTING = 'remoteBoard'
/** A newer version on GitHub, for the panel's 업데이트 button (update.ts); absent when up to date. */
export const UPDATE_KEY = 'update'
const UPDATE_FIRST_MS = 30_000
const UPDATE_EVERY_MS = 12 * 60 * 60_000
const UPDATE_GAP_MS = 60_000
type StoredUpdate = UpdateInfo & { approval?: { fingerprint: string; message: string } }
/** Newest answers kept in each category (categoryOf), read or not. */
export const MAX_ENTRIES = 200
/** Unread 확인요청 and 보고, and each scheduled run's latest answer, stay this long even past MAX_ENTRIES. */
export const KEEP_UNREAD_MS = 14 * 24 * 60 * 60_000
/** Hard ceiling per category, kept ones included. */
export const MAX_KEPT = 300
/** AI, 보고 and untagged answers go after this; 확인요청 and 예약 stay by the counts above. */
export const EXPIRE_MS = 7 * 24 * 60 * 60_000
/** Orca refuses a stored value over 256 KiB (262144 bytes), so the feed is split over FEED_KEYS in
 *  pieces of at most CHUNK_BYTES; the whole store must stay under 5 MiB as indented JSON. */
export const CHUNK_BYTES = 230_000
export const MAX_FEED_BYTES = 1_600_000

/**
 * Which entries to keep, in their original order. AI, 보고 and untagged answers stay EXPIRE_MS.
 * 확인요청 and 예약 each have their own room, so one never pushes out another: unread 확인요청 and
 * each scheduled run's latest unread answer stay for KEEP_UNREAD_MS (up to MAX_KEPT), and the newest
 * others fill up to MAX_ENTRIES. Past MAX_FEED_BYTES the least needed go first (see fitBytes).
 */
export function trimEntries(entries: readonly Entry[], now = Date.now()): Entry[] {
  const runLatest = new Set<string>()
  const seenRuns = new Set<string>()
  for (const e of entries) {
    if (e.runId && !seenRuns.has(e.runId)) {
      seenRuns.add(e.runId)
      runLatest.add(e.id)
    }
  }
  const asks = (e: Entry) => e.tag === 'confirm' || e.tag === 'report'
  const guarded = (e: Entry) => !e.read && now - e.at < KEEP_UNREAD_MS && (asks(e) || runLatest.has(e.id))
  const byCategory = new Map<string, Entry[]>()
  for (const e of entries) {
    const c = categoryOf(e)
    const list = byCategory.get(c)
    if (list) list.push(e)
    else byCategory.set(c, [e])
  }
  const kept = new Set<string>()
  for (const [c, list] of byCategory) {
    if (c === 'report' || c === 'ai' || c === 'none') {
      for (const e of list) if (now - e.at <= EXPIRE_MS) kept.add(e.id)
      continue
    }
    if (list.length <= MAX_ENTRIES) {
      for (const e of list) kept.add(e.id)
      continue
    }
    const newest = [...list].sort((a, b) => b.at - a.at)
    let n = 0
    for (const e of newest) {
      if (n >= MAX_KEPT) break
      if (guarded(e)) {
        kept.add(e.id)
        n++
      }
    }
    for (const e of newest) {
      if (n >= MAX_ENTRIES) break
      if (!kept.has(e.id)) {
        kept.add(e.id)
        n++
      }
    }
  }
  return fitBytes(entries.filter((e) => kept.has(e.id)))
}

/** UTF-8 size of a value as JSON, the way storage measures it. */
export function bytesOf(v: unknown): number {
  const s = JSON.stringify(v) ?? ''
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c < 0xdc00) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

/** Over MAX_FEED_BYTES, the least needed go first: AI and untagged, then read 보고, other read ones,
 *  unread 보고, and unread 확인요청 and scheduled answers last; the oldest first within each. */
function fitBytes(entries: Entry[]): Entry[] {
  let bytes = bytesOf(entries)
  if (bytes <= MAX_FEED_BYTES) return entries
  const worth = (e: Entry) => {
    const c = categoryOf(e)
    if (c === 'ai' || c === 'none') return 0
    if (e.read) return c === 'report' ? 1 : 2
    return c === 'report' ? 3 : 4
  }
  const drop = new Set<string>()
  for (const e of [...entries].sort((a, b) => worth(a) - worth(b) || a.at - b.at)) {
    if (bytes <= MAX_FEED_BYTES) break
    drop.add(e.id)
    bytes -= bytesOf(e) + 1
  }
  return entries.filter((e) => !drop.has(e.id))
}

/** Splits the feed, newest first, into pieces of at most CHUNK_BYTES, one per FEED_KEYS key. */
export function chunkEntries(entries: readonly Entry[]): Entry[][] {
  const pieces: Entry[][] = [[]]
  let bytes = 2
  for (const e of entries) {
    const b = bytesOf(e) + 1
    if (bytes + b > CHUNK_BYTES && pieces[pieces.length - 1].length) {
      if (pieces.length >= FEED_KEYS.length) break
      pieces.push([])
      bytes = 2
    }
    pieces[pieces.length - 1].push(e)
    bytes += b
  }
  return pieces
}

type StatusEvent = {
  workspaceId: string | null
  workspaceListId?: string
  paneKey: string
  terminalId?: string
  title?: string
  state: 'working' | 'blocked' | 'waiting' | 'done'
  receivedAt: number
  mainAgent?: { state: string; outcome?: string; stateStartedAt: number }
  sessionId?: string
}

/** How long to wait after `done` before reading, so the transcript has the last answer. */
// Shared through globalThis for the same reason as the reader in src/reader.ts.
const G = globalThis as unknown as Record<symbol, any>
const TIMING = Symbol.for('activity-filter.timing')
const RUNNING = Symbol.for('activity-filter.running')
const timing: {
  settleMs: number
  retryMs: number
  retries: number
  runWaitMs: number
  updateFirstMs?: number
  runTries: number
  /** The clock retention measures age by; tests fix it. */
  now?: () => number
} = (G[TIMING] ??= {
  settleMs: 1500,
  retryMs: 2500,
  retries: 2,
  // A terminal run's text reaches Orca's run history about 3 s after its last answer (measured).
  runWaitMs: 2500,
  runTries: 8,
  /** The first look for a newer version, after the worker starts. */
  updateFirstMs: UPDATE_FIRST_MS
})

/** Tests set these to 0, and fix the clock. */
export function setTiming(t: Partial<typeof timing>): void {
  Object.assign(timing, t)
}

const running: Set<Promise<void>> = (G[RUNNING] ??= new Set<Promise<void>>())

/** Where the board window listens and how it opens; tests use port 0 and a stub launcher. */
const BOARD_OPTS = Symbol.for('activity-filter.boardOptions')
const BOARD_LIVE = Symbol.for('activity-filter.board')
const boardOptions: { port: number; launch: (url: string) => void; enabled: boolean } = (G[BOARD_OPTS] ??= {
  port: PREFERRED_PORT,
  launch: openAppWindow,
  enabled: true
})

export function setBoardOptions(o: Partial<typeof boardOptions>): void {
  Object.assign(boardOptions, o)
}

/** The running board server, for tests: its URL with the token. */
export async function boardUrl(): Promise<string | undefined> {
  const b: Promise<Board | null> | undefined = G[BOARD_LIVE]
  return (await b)?.url
}

/** The stream from another computer's board, closed when the worker stops or restarts. */
const REMOTE_LIVE = Symbol.for('activity-filter.remoteLink')
const UPDATE_TIMER = Symbol.for('activity-filter.updateTimer')

export async function deactivate(): Promise<void> {
  clearTimeout(G[UPDATE_TIMER])
  ;(G[REMOTE_LIVE] as { close(): void } | undefined)?.close()
  G[REMOTE_LIVE] = undefined
  const b: Promise<Board | null> | undefined = G[BOARD_LIVE]
  G[BOARD_LIVE] = undefined
  await (await b?.catch(() => null))?.close()
}

/** Tests await this after an event: resolves once every read started so far has finished. */
export async function whenIdle(): Promise<void> {
  while (running.size) await Promise.all([...running])
}

const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve())

function isEntry(v: unknown): v is Entry {
  return !!v && typeof v === 'object' && typeof (v as Entry).id === 'string'
}

export default function activate(orca: OrcaWorkerApi): void {
  // Storage writes run one at a time so two chats finishing together never drop one.
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn)
    queue = next.catch(() => undefined)
    return next
  }
  const inFlight = new Set<string>()
  // A done that arrives while the same tab is still being read is handled once afterwards.
  const again = new Map<string, StatusEvent>()

  async function load(): Promise<Entry[]> {
    const ids = new Set<string>()
    const out: Entry[] = []
    for (const k of FEED_KEYS) {
      const v = await orca.storage.get(k)
      if (!Array.isArray(v)) continue
      for (const e of v as unknown[]) {
        if (!isEntry(e) || ids.has(e.id)) continue
        ids.add(e.id)
        out.push(e)
      }
    }
    return out
  }

  /** What each feed key holds now, so a save writes only the pieces that changed. */
  const written = new Map<string, string>()

  async function save(entries: Entry[]): Promise<Entry[]> {
    // Plain JSON only: drop undefined fields, which storage refuses.
    return writeFeed(JSON.parse(JSON.stringify(trimEntries(entries, timing.now ? timing.now() : Date.now()))))
  }

  async function writeFeed(kept: Entry[]): Promise<Entry[]> {
    const pieces = chunkEntries(kept)
    for (let i = 0; i < FEED_KEYS.length; i++) {
      const k = FEED_KEYS[i]
      const piece = pieces[i] ?? []
      const text = JSON.stringify(piece)
      if (written.get(k) === text) continue
      if (!written.has(k) && !piece.length && (await orca.storage.get(k)) === null) {
        written.set(k, text)
        continue
      }
      await orca.storage.set(k, piece as any)
      written.set(k, text)
    }
    orca.panels.post('feed.changed', { entries: kept })
    refresh()
    return kept
  }

  // ── Another computer's board (the 「사무실 보드 주소」 setting) ──────────────────────────────
  // Its list is copied into this plugin's storage as it changes, so the panel, the status bar and
  // the big window work as usual; what is done here (read, delete, reply, filter) is sent there.
  let remote: Remote | null = null
  let link: { close(): void } | undefined
  let linkUp = false
  let linkError: string | undefined
  /** The filter both sides last agreed on, as JSON: a change that matches it is not sent back. */
  let agreedFilter: string | undefined

  async function readRemoteSetting(): Promise<Remote | null> {
    try {
      return parseRemote(await orca.settings.get(REMOTE_SETTING))
    } catch {
      return null
    }
  }

  function mirror(s: BoardState): Promise<Entry[]> {
    return serial(async () => {
      const kept: Entry[] = JSON.parse(JSON.stringify((s.entries as unknown[]).filter(isEntry)))
      const f = normalizeFilter(s.filter)
      agreedFilter = JSON.stringify(f)
      if (JSON.stringify(normalizeFilter(await orca.storage.get(FILTER_KEY))) !== agreedFilter) await orca.storage.set(FILTER_KEY, f as any)
      return writeFeed(kept)
    })
  }

  /** The remote list now, copied here; for answers that the panel waits on. */
  async function pull(r: Remote): Promise<Entry[]> {
    return mirror(await remoteCall(r, '/api/state'))
  }

  function connect(r: Remote | null): void {
    link?.close()
    ;(G[REMOTE_LIVE] as { close(): void } | undefined)?.close()
    link = G[REMOTE_LIVE] = undefined
    linkUp = false
    linkError = undefined
    agreedFilter = undefined
    remote = r
    if (!r) return refresh()
    orca.log(`following the board at ${r.origin}`)
    link = G[REMOTE_LIVE] = followRemote(r, {
      onState: (s) => void mirror(s).catch((e: unknown) => orca.log(`copying the remote list failed: ${String(e)}`)),
      onConnected: (up, error) => {
        if (remote !== r) return
        if (up !== linkUp) orca.log(up ? `connected to ${r.origin}` : `lost ${r.origin}: ${error}`)
        linkUp = up
        linkError = up ? undefined : error
        refresh()
      }
    })
  }

  async function forward(path: string, body: unknown): Promise<Entry[]> {
    const r = remote!
    await remoteCall(r, path, body)
    return pull(r)
  }

  const ready: Promise<void> = readRemoteSetting().then(connect)
  try {
    orca.settings.onDidChange(({ key }) => {
      if (key !== REMOTE_SETTING) return
      void readRemoteSetting().then((r) => {
        if (r?.url !== remote?.url) connect(r)
      })
    })
  } catch {
    // no settings:own: this computer keeps its own list
  }

  const seenKey = (e: Pick<Entry, 'sessionId' | 'workspace' | 'chat'>) => e.sessionId ?? `${e.workspace}|${e.chat}`

  async function loadSeen(): Promise<Map<string, string>> {
    const v = await orca.storage.get(SEEN_KEY)
    const pairs = Array.isArray(v) ? (v as unknown[]) : []
    return new Map(pairs.filter((p): p is [string, string] => Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string'))
  }

  async function saveSeen(seen: Map<string, string>): Promise<void> {
    await orca.storage.set(SEEN_KEY, [...seen].slice(-MAX_SEEN) as any)
  }

  // Entries kept before `seen` existed count as seen too (newest first: the first per chat wins).
  void serial(async () => {
    await ready
    if (remote) return
    const seen = await loadSeen()
    const before = seen.size
    for (const e of await load()) if (e.fp && !seen.has(seenKey(e))) seen.set(seenKey(e), e.fp)
    if (seen.size !== before) await saveSeen(seen)
  }).catch((e: unknown) => orca.log(`seen list failed: ${String(e)}`))

  // Names an entry kept without one, now that its workspace can be looked up.
  void (async () => {
    await ready
    if (remote) return
    const names = new Map<string, Awaited<ReturnType<Reader>>>()
    for (const e of await load()) {
      if (e.workspace || e.chat || !e.sessionId) continue
      const query = { paneKey: '', sessionId: e.sessionId, workspaceId: e.workspaceId, activeSince: Infinity }
      names.set(e.id, await getReader()(query))
    }
    if (!names.size) return
    await serial(async () =>
      save(
        (await load()).map((e) => {
          const r = names.get(e.id)
          return r ? { ...e, workspace: r.workspace ?? '', chat: r.chat ?? '' } : e
        })
      )
    )
  })().catch((e: unknown) => orca.log(`naming old entries failed: ${String(e)}`))

  async function state(): Promise<BoardState> {
    return { entries: await load(), filter: normalizeFilter(await orca.storage.get(FILTER_KEY)) }
  }

  /** `ids` undefined marks every entry. */
  function markRead(ids?: readonly string[]): Promise<Entry[]> {
    if (remote) return forward('/api/read', ids ? { ids } : {})
    const only = ids ? new Set(ids) : null
    return serial(async () => save((await load()).map((e) => (!only || only.has(e.id) ? { ...e, read: true } : e))))
  }

  function remove(ids: readonly string[]): Promise<Entry[]> {
    if (remote) return forward('/api/remove', { ids })
    const drop = new Set(ids)
    return serial(async () => save((await load()).filter((e) => !drop.has(e.id))))
  }

  // Full answers are read on request and kept only in memory, for the last few opened.
  const messages = new Map<string, MessageResult>()
  async function messageOf(id: string): Promise<MessageResult> {
    const hit = messages.get(id)
    if (hit) return hit
    if (remote) {
      const r: MessageResult = await remoteCall(remote, `/api/message?id=${encodeURIComponent(id)}`).catch(
        (e: unknown): MessageResult => ({ ok: false, error: String((e as Error)?.message ?? e) })
      )
      if (r.ok) messages.set(id, r)
      return r
    }
    const entry = (await load()).find((e) => e.id === id)
    if (!entry) return { ok: false, error: '항목이 없습니다' }
    if (entry.terminalId && entry.runId && entry.automationId) {
      const r = await runOutput(entry)
      if (r.ok) messages.set(id, r)
      return r
    }
    if (!entry.sessionId || entry.terminalId) return { ok: false, error: '터미널 에이전트의 답은 전문을 가져올 수 없습니다' }
    const started = Date.now()
    const r = await getMessenger()({ sessionId: entry.sessionId, preview: entry.preview, at: entry.at, fp: entry.fp }).catch(
      (e: unknown): MessageResult => ({ ok: false, error: String((e as Error)?.message ?? e) })
    )
    orca.log(`full answer ${entry.id}: ${r.ok ? `found (${r.text.length} chars${r.prompt ? ', with question' : ''})` : `not found (${r.error})`}, ${Date.now() - started} ms`)
    if (r.ok) {
      messages.set(id, r)
      if (messages.size > 30) messages.delete(messages.keys().next().value!)
    }
    return r
  }

  /**
   * The agent's last message once its run has ended, or null while the run goes on (an answer in the
   * middle of a run) or when the output cannot be read.
   */
  async function finalRunText(runId: string, automationId: string): Promise<string | null> {
    for (let i = 0; i < timing.runTries; i++) {
      if (i) await sleep(timing.runWaitMs)
      const runs = await getRuns()(automationId).catch(() => [] as Run[])
      const r = runs.find((x) => x.id === runId)
      if (!r) return null
      if (isRunGoing(r)) continue
      return lastAgentMessage(r.output)
    }
    return null
  }

  /** A scheduled terminal run's output, as Orca's run history kept it (its last screen or so). */
  async function runOutput(entry: Entry): Promise<MessageResult> {
    const runs = await getRuns()(entry.automationId).catch(() => [] as Run[])
    const run = runs.find((r) => r.id === entry.runId)
    if (!run) return { ok: false, error: '예약 작업의 실행 기록을 찾지 못했습니다' }
    if (!run.output?.trim()) return { ok: false, error: '예약 작업의 실행 기록에 남은 내용이 없습니다' }
    return { ok: true, text: cleanOutput(run.output), prompt: `예약 작업 「${run.title}」의 실행 기록 끝부분입니다`, at: run.startedAt }
  }

  /** Sends `body` to the entry's chat as an Orca reply to its answer. Neither is stored. */
  async function replyTo(id: string, body: string): Promise<ReplyResult> {
    const text = typeof body === 'string' ? body.trim() : ''
    if (!text) return { ok: false, error: '보낼 말을 적어 주세요' }
    if (text.length > 10_000) return { ok: false, error: '너무 깁니다 (1만 자까지)' }
    if (remote) {
      const r = remote
      const res: ReplyResult = await remoteCall(r, '/api/reply', { id, text }).catch(
        (e: unknown): ReplyResult => ({ ok: false, error: String((e as Error)?.message ?? e) })
      )
      if (res.ok) await pull(r).catch(() => undefined)
      return res
    }
    const entry = (await load()).find((e) => e.id === id)
    if (!entry) return { ok: false, error: '항목이 없습니다' }
    if (!entry.sessionId || entry.terminalId) return { ok: false, error: '터미널 에이전트에는 여기서 답장할 수 없습니다' }
    // Quote the full answer when it can be read, else the first line the feed kept.
    const m = await messageOf(id)
    const answer = m.ok ? m.text : entry.preview
    const agent = await getAgentOf()(entry.sessionId).catch(() => undefined)
    const r = await getReplier()({ sessionId: entry.sessionId, text: replyMessage(answer, agentLabelOf(agent), text) }).catch(
      (e: unknown): ReplyResult => ({ ok: false, error: String((e as Error)?.message ?? e) })
    )
    orca.log(`reply to ${entry.id}: ${r.ok ? 'sent' : `not sent (${r.error})`}`)
    if (r.ok) await markRead([id])
    return r
  }

  async function openEntry(id: string): Promise<{ opened: boolean; error?: string }> {
    const entry = (await load()).find((e) => e.id === id)
    if (!entry) return { opened: false, error: '항목이 없습니다' }
    if (remote) return openRemote(remote, entry)
    await markRead([id])
    // A chat: show its workspace (documented), then make its own tab the active one there.
    if (entry.sessionId && !entry.terminalId) {
      let shown = false
      if (entry.workspaceId) {
        shown = await orca.host
          .call('workspace.open', { workspaceId: entry.workspaceId })
          .then(() => true)
          .catch((e: unknown) => (orca.log(`workspace.open failed: ${String(e)}`), false))
      }
      const r = await getRevealer()(entry.sessionId).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
      orca.log(`open chat ${entry.sessionId}: workspace ${shown ? 'shown' : 'not shown'}, tab ${r.ok ? 'revealed' : `not revealed (${r.error})`}`)
      if (r.ok || shown) return { opened: true }
    }
    try {
      if (entry.terminalId) {
        const r = await orca.host.call('terminal.focus', { terminalId: entry.terminalId })
        if (r.focused) return { opened: true }
      }
      if (entry.workspaceId) {
        await orca.host.call('workspace.open', { workspaceId: entry.workspaceId })
        return { opened: true }
      }
      return { opened: false, error: '워크스페이스를 알 수 없습니다' }
    } catch (e) {
      return { opened: false, error: String((e as Error)?.message ?? e) }
    }
  }

  /**
   * A chat of the other computer, opened in this computer's Orca window (paired to that one): the
   * other computer says where its tab is, and this runtime shows it (reveal.ts). The other
   * computer's own screen is left alone.
   */
  async function openRemote(r: Remote, entry: Entry): Promise<{ opened: boolean; error?: string }> {
    await markRead([entry.id]).catch(() => undefined)
    const what = entry.terminalId ? `terminal ${entry.terminalId}` : `chat ${entry.sessionId}`
    if (!entry.sessionId && !entry.terminalId) return { opened: false, error: '어느 채팅인지 알 수 없습니다' }
    const where = await remoteCall(r, `/api/where?id=${encodeURIComponent(entry.id)}`).catch((e: unknown) => ({
      ok: false,
      error: String((e as Error)?.message ?? e)
    }))
    if (!where?.ok || typeof where.worktreeId !== 'string') {
      return { opened: false, error: where?.error ?? '사무실 보드가 위치를 알려 주지 않았습니다 (사무실 플러그인을 업데이트해 주세요)' }
    }
    // A chat's tab is named the way Orca reveals chats (chatTabId), whatever an older board said.
    const tabId = entry.terminalId ? (typeof where.tabId === 'string' ? where.tabId : undefined) : chatTabId(entry.sessionId!)
    if (!tabId) return { opened: false, error: '사무실 보드가 탭을 알려 주지 않았습니다' }
    const place = { worktreeId: where.worktreeId, tabId, ...(typeof where.leafId === 'string' ? { leafId: where.leafId } : {}) }
    const res = await getRemoteOpener()(place).catch((e: unknown) => ({
      ok: false as const,
      error: String((e as Error)?.message ?? e)
    }))
    orca.log(`open remote ${what}: ${res.ok ? 'shown' : `not shown (${res.error})`}`)
    return res.ok ? { opened: true } : { opened: false, error: res.error }
  }

  /**
   * Where an entry's tab is on this computer, for a paired computer's board (openRemote): a chat by
   * its session, a terminal (a scheduled run's tab) by its handle.
   */
  async function whereOf(
    id: string
  ): Promise<{ ok: boolean; sessionId?: string; terminalId?: string; worktreeId?: string; tabId?: string; leafId?: string; error?: string }> {
    const entry = (await load()).find((e) => e.id === id)
    if (!entry) return { ok: false, error: '항목이 없습니다' }
    if (entry.terminalId) {
      const place = await getTerminalLocator()(entry.terminalId).catch(() => null)
      if (!place) return { ok: false, error: '그 터미널을 찾지 못했습니다 (탭이 닫혔을 수 있습니다)' }
      return { ok: true, terminalId: entry.terminalId, ...place }
    }
    if (!entry.sessionId) return { ok: false, error: '어느 채팅인지 알 수 없습니다' }
    const place = await getLocator()(entry.sessionId).catch(() => null)
    if (!place) return { ok: false, error: '그 채팅을 찾지 못했습니다 (닫혔거나 지워졌을 수 있습니다)' }
    return { ok: true, sessionId: entry.sessionId, ...place }
  }

  // The status bar says at a glance what is unread and which tags the filter hides; open board
  // windows get the same state. Changes within 50 ms are sent once.
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  function refresh(): void {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void state()
        .then(async (s) => {
          ;(await board)?.push(s)
          await updateStatus(s)
        })
        .catch((e: unknown) => orca.log(`refresh failed: ${String(e)}`))
    }, 50)
  }

  async function updateStatus(s: BoardState): Promise<void> {
    if (!orca.host.has('statusBar.update')) return
    const f = s.filter
    const sum = filterSummary(f)
    const unread = s.entries.filter((e) => !e.read && f[categoryOf(e)])
    const confirm = unread.filter((e) => e.tag === 'confirm').length
    const parts = [unread.length ? `안 읽음 ${unread.length}` : '꼬리표']
    if (sum.hidden.length) parts.push(`${sum.hidden.map((t) => TAG_LABEL[t]).join('·')} 숨김`)
    const away = !!remote && !linkUp
    if (away) parts.push('사무실 연결 끊김')
    const upd = (await orca.storage.get(UPDATE_KEY).catch(() => null)) as StoredUpdate | null
    if (upd?.latest) parts.push('새 버전')
    await orca.host
      .call('statusBar.update', {
        id: STATUS_ID,
        text: parts.join(' · '),
        icon: away ? 'warning' : confirm ? 'bell' : 'filter',
        tone: confirm || away ? 'warning' : 'neutral',
        tooltip:
          `활동 꼬리표 — ${sum.text}` +
          (confirm ? ` · 확인요청 ${confirm}건 안 읽음` : '') +
          (upd?.latest ? `\n새 버전 ${upd.latest}이 있습니다. 패널의 「업데이트」를 누르세요` : '') +
          (remote ? `\n사무실 보드(${remote.origin}) ${linkUp ? '연결됨' : `연결 안 됨${linkError ? `: ${linkError}` : ''}`}` : '') +
          '\n누르면 큰 창으로 엽니다'
      })
      .catch((e: unknown) => orca.log(`status bar update failed: ${String(e)}`))
  }

  async function boardToken(): Promise<string> {
    const t = await orca.storage.get(TOKEN_KEY)
    if (typeof t === 'string' && t.length >= 32) return t
    const fresh = randomBytes(24).toString('hex')
    await orca.storage.set(TOKEN_KEY, fresh)
    return fresh
  }

  // A worker restart (reload, Orca update) closes the old server before this one takes the port.
  const previous: Promise<Board | null> | undefined = G[BOARD_LIVE]
  const board: Promise<Board | null> = (G[BOARD_LIVE] = (async () => {
    if (!boardOptions.enabled) return null
    await (await previous?.catch(() => null))?.close()
    return startBoard(
      await boardToken(),
      {
        state,
        setFilter: async (f) => {
          await orca.storage.set(FILTER_KEY, normalizeFilter(f) as any)
          refresh()
        },
        open: openEntry,
        message: messageOf,
        reply: replyTo,
        markRead: async (ids) => void (await markRead(ids)),
        remove: async (ids) => void (await remove(ids)),
        where: whereOf
      },
      boardOptions.port
    ).then(async (b) => {
      // Other programs on this computer (the second-brain server) find the board here, with boardToken.
      await orca.storage.set(PORT_KEY, Number(new URL(b.url).port))
      return b
    })
  })().catch((e: unknown) => {
    orca.log(`board server failed: ${String(e)}`)
    return null
  }))

  async function openBoard(): Promise<{ opened: boolean; url?: string; error?: string }> {
    // With the board address set this computer's own window still opens: it shows the copied list,
    // and opening a chat there shows it here, not on the other computer's screen.
    void autoUpdate('board opened')
    const b = await board
    if (!b) return { opened: false, error: '큰 창용 서버를 시작하지 못했습니다' }
    try {
      boardOptions.launch(b.url)
      return { opened: true, url: b.url }
    } catch (e) {
      return { opened: false, url: b.url, error: String((e as Error)?.message ?? e) }
    }
  }

  orca.storage.onDidChange(({ key }) => {
    if (FEED_KEYS.includes(key) || key === FILTER_KEY || key === UPDATE_KEY) refresh()
    if (key === FILTER_KEY && remote && agreedFilter !== undefined) {
      const r = remote
      void orca.storage.get(FILTER_KEY).then(async (v) => {
        const f = normalizeFilter(v)
        if (JSON.stringify(f) === agreedFilter || remote !== r) return
        agreedFilter = JSON.stringify(f)
        await remoteCall(r, '/api/filter', { filter: f })
      }).catch((e: unknown) => orca.log(`sending the filter failed: ${String(e)}`))
    }
  })
  orca.commands.register('board.open', async () => {
    const r = await openBoard()
    return r.opened ? '활동 꼬리표 창을 열었습니다' : (r.error ?? '열지 못했습니다')
  })
  orca.panels.handle('board.open', () => openBoard())
  refresh()

  // ── Updating from the panel (update.ts) ─────────────────────────────────────────────────────
  async function checkUpdate(): Promise<void> {
    const info = await getUpdater().check()
    const was = (await orca.storage.get(UPDATE_KEY)) as StoredUpdate | null
    if (!info) {
      if (was) await orca.storage.delete(UPDATE_KEY)
      return
    }
    // A pending approval stays while the same version is on offer.
    const next: StoredUpdate = was?.latest === info.latest && was.approval ? { ...info, approval: was.approval } : info
    if (JSON.stringify(next) !== JSON.stringify(was)) await orca.storage.set(UPDATE_KEY, next as any)
  }

  /**
   * Checks GitHub and installs a newer version straight away, unless it asks for new access: that
   * one waits in the panel for the person's approval. Runs after start, every 12 hours, and each
   * time the panel or the big window opens; checks closer than a minute apart are skipped.
   */
  let autoRun: Promise<void> | undefined
  let autoAt = -Infinity
  function autoUpdate(why: string): Promise<void> {
    if (autoRun) return autoRun
    if (Date.now() - autoAt < UPDATE_GAP_MS) return Promise.resolve()
    autoAt = Date.now()
    autoRun = (async () => {
      await checkUpdate()
      const info = (await orca.storage.get(UPDATE_KEY)) as StoredUpdate | null
      if (!info || info.approval) return
      const r = await getUpdater().run(info.key)
      orca.log(`update ${info.current} to ${info.latest} (${why}): ${r.ok ? 'done' : r.error}`)
      if (r.ok) await orca.storage.delete(UPDATE_KEY)
      else if (r.approval) await orca.storage.set(UPDATE_KEY, { ...info, approval: r.approval } as any)
    })()
      .catch((e: unknown) => orca.log(`update check failed: ${String(e)}`))
      .finally(() => (autoRun = undefined))
    return autoRun
  }

  function scheduleUpdateCheck(ms: number): void {
    clearTimeout(G[UPDATE_TIMER])
    const t = (G[UPDATE_TIMER] = setTimeout(() => {
      void autoUpdate('timer').finally(() => scheduleUpdateCheck(UPDATE_EVERY_MS))
    }, ms))
    ;(t as unknown as { unref?: () => void }).unref?.()
  }
  scheduleUpdateCheck(timing.updateFirstMs ?? UPDATE_FIRST_MS)
  orca.panels.handle('update.auto', async () => {
    await autoUpdate('panel opened')
    return { ok: true }
  })

  /** `approve`: the person pressed the button that approves the access Orca listed. */
  orca.panels.handle('update.run', async (input) => {
    const approve = !!(input as { approve?: boolean } | undefined)?.approve
    await checkUpdate().catch((e: unknown) => orca.log(`update check failed: ${String(e)}`))
    const info = (await orca.storage.get(UPDATE_KEY)) as StoredUpdate | null
    if (!info) return { ok: true, upToDate: true }
    if (approve && !info.approval) return { ok: false, error: '승인할 내용이 없습니다. 「업데이트」를 다시 눌러 주세요' }
    const r = await getUpdater().run(info.key, approve ? info.approval!.fingerprint : undefined)
    orca.log(`update ${info.current} to ${info.latest}${approve ? ' (approved)' : ''}: ${r.ok ? 'done' : r.error}`)
    if (r.ok) {
      await orca.storage.delete(UPDATE_KEY)
      return { ok: true, version: info.latest }
    }
    if (r.approval) await orca.storage.set(UPDATE_KEY, { ...info, approval: r.approval } as any)
    return { ok: false, error: r.error, needsApproval: !!r.approval }
  })

  async function onDone(ev: StatusEvent): Promise<void> {
    await ready
    // This computer shows the other one's list: its own chats are not collected meanwhile.
    if (remote) return
    const key = ev.paneKey
    if (inFlight.has(key)) {
      again.set(key, ev)
      return
    }
    inFlight.add(key)
    try {
      await sleep(timing.settleMs)
      const reader = getReader()
      const activeSince = ev.receivedAt - REPLAY_MS
      const query = {
        paneKey: ev.paneKey,
        sessionId: sessionIdFromPaneKey(ev.paneKey),
        terminalId: ev.terminalId,
        workspaceId: ev.workspaceListId ?? ev.workspaceId ?? undefined,
        activeSince
      }
      const isRepeat = (r: { activeAt?: number }) => !!r.activeAt && r.activeAt < activeSince
      let res = await reader(query).catch(() => ({ text: null }) as Awaited<ReturnType<typeof reader>>)
      for (let i = 0; i < timing.retries && !isRepeat(res) && (!res.text || res.state === 'working'); i++) {
        await sleep(timing.retryMs)
        res = await reader(query).catch(() => res)
      }
      if (res.activeAt && isRepeat(res)) {
        orca.log(`skipped a repeated done: ${res.chat ?? ev.title ?? key}, last active ${new Date(res.activeAt).toISOString()}`)
        return
      }
      const text = res.text ?? ''
      const { tag, rest } = parseTag(text)
      const textFp = text ? fingerprint(text) : undefined
      const sessionId = res.sessionId ?? query.sessionId
      const entry: Entry = {
        id: `${ev.receivedAt}-${Math.random().toString(36).slice(2, 8)}`,
        tag,
        preview: text ? cut(rest) : '(마지막 답을 읽지 못했습니다)',
        workspace: res.workspace ?? '',
        chat: res.chat ?? ev.title ?? '',
        at: ev.receivedAt || Date.now(),
        read: false,
        sessionId,
        workspaceId: ev.workspaceListId ?? res.worktreeId ?? ev.workspaceId ?? undefined,
        terminalId: ev.terminalId,
        fp: textFp,
        unreadable: text ? undefined : true
      }
      // Answers from an Orca automation run go under 예약 and keep their own tag.
      const runs = await getRuns()().catch((e: unknown) => {
        orca.log(`automation runs unavailable: ${String(e)}`)
        return [] as Run[]
      })
      const known = await load()
      const run = runs.length ? matchRun(entry, runs, known) : undefined
      if (run) {
        entry.scheduled = true
        entry.runId = run.runId
        entry.automationId = run.automationId
        entry.runTitle = runs.find((r) => r.id === run.runId)?.title ?? known.find((x) => x.runId === run.runId)?.runTitle
        // Orca keeps only a summary of a terminal agent's answer: take the real one from the run.
        let answer = text
        if (entry.terminalId) {
          const final = await finalRunText(run.runId, run.automationId)
          if (final) {
            answer = final
            const t = parseTag(final)
            entry.tag = t.tag
            entry.preview = cut(t.rest)
            entry.fp = fingerprint(final)
            delete entry.unreadable
          }
        }
        // A scheduled run with nothing to tell ends with NO_REPLY by the bots' rule: keep it out.
        if (/^\s*NO_REPLY\s*$/i.test(answer)) {
          orca.log(`scheduled run ended quietly (NO_REPLY): ${entry.runTitle ?? entry.chat}`)
          return
        }
      }
      // A 확인요청 or 보고 that another turn followed at once (a background task finishing starts one
      // with no user message between) is not the last answer: keep it too.
      const earlier = entry.scheduled ? [] : (res.earlier ?? [])
      const extras: Entry[] = []
      earlier.forEach((t, i) => {
        const p = parseTag(t)
        if (p.tag !== 'confirm' && p.tag !== 'report') return
        const back = earlier.length - i
        const { unreadable: _u, ...base } = entry
        extras.unshift({ ...base, id: `${entry.id}-${back}`, tag: p.tag, preview: cut(p.rest), at: entry.at - back, fp: fingerprint(t) })
      })
      await serial(async () => {
        const entries = await load()
        const seen = await loadSeen()
        const k = seenKey(entry)
        const same = (e: Entry) =>
          (sessionId ? e.sessionId === sessionId : e.chat === entry.chat && e.workspace === entry.workspace)
        // `done` can arrive more than once for one answer: keep the first. Nor bring back one that was
        // deleted or pushed out of the list (`seen` holds each chat's last answer and each answer kept).
        const fresh = (fp: string | undefined, last: boolean) =>
          !fp ||
          (!entries.some((e) => same(e) && e.fp === fp) &&
            seen.get(`${k}#${fp}`) !== fp &&
            !(last && seen.get(k) === fp))
        const add = [entry, ...extras].filter((x) => fresh(x.fp, x === entry))
        if (!add.length) return false
        const mark = (key: string, fp: string) => {
          seen.delete(key) // re-added last, so the oldest chats are dropped first
          seen.set(key, fp)
        }
        if (entry.fp) mark(k, entry.fp)
        for (const x of add) if (x.fp) mark(`${k}#${x.fp}`, x.fp)
        if (entry.fp || add.some((x) => x.fp)) await saveSeen(seen)
        await save([...add, ...entries])
        return true
      })
    } catch (e) {
      orca.log(`read failed: ${String(e)}`)
    } finally {
      inFlight.delete(key)
      const next = again.get(key)
      if (next) {
        again.delete(key)
        await onDone(next)
      }
    }
  }

  orca.events.on('agent.status.changed', (ev) => {
    const done = ev.state === 'done' || ev.mainAgent?.state === 'done'
    if (!done) return
    // Do not hold Orca's event delivery while we wait and read.
    const p = onDone(ev as StatusEvent)
    running.add(p)
    void p.finally(() => running.delete(p))
  })

  orca.panels.handle('feed.get', async () => ({ entries: await load() }))

  orca.panels.handle('feed.markRead', async ({ id, ids }) => ({
    entries: await markRead(Array.isArray(ids) ? ids : id !== undefined ? [id] : undefined)
  }))

  orca.panels.handle('feed.remove', async ({ ids }) => ({ entries: await remove(Array.isArray(ids) ? ids : []) }))

  orca.panels.handle('feed.clear', async () =>
    remote ? { entries: await remove((await load()).map((e) => e.id)) } : serial(async () => ({ entries: await save([]) }))
  )

  orca.panels.handle('feed.open', async ({ id }) => openEntry(id))

  orca.panels.handle('feed.message', async ({ id }) => messageOf(id))

  orca.panels.handle('feed.reply', async ({ id, text }) => replyTo(id, text))
}
