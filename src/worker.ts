// Watches chats finish, reads the first line of each last answer, and keeps a short tagged feed.
// Storage holds only: tag, first-line preview (~100 chars), workspace and chat names, times, ids.
// A full answer is read from the chat's history only when the board asks for it, and not stored.
import { randomBytes } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { openAppWindow, PREFERRED_PORT, startBoard, type Board, type BoardState } from './board'
import { categoryOf, FEED_KEY, FILTER_KEY, filterSummary, normalizeFilter, TAG_LABEL, type Entry } from './protocol'
import { getMessenger, type MessageResult } from './message'
import { getReader, type Reader } from './reader'
import { agentLabelOf, getAgentOf, getReplier, replyMessage, type ReplyResult } from './reply'
import { getRevealer } from './reveal'
import { cleanOutput, getRuns, isRunGoing, lastAgentMessage, matchRun, type Run } from './schedule'
import { cut, fingerprint, parseTag, sessionIdFromPaneKey } from './tags'

const FEED = FEED_KEY
const PORT_KEY = 'boardPort'
const TOKEN_KEY = 'boardToken'
/** The last answer's fingerprint per chat. Outlives the entry, so a deleted answer stays deleted. */
const SEEN_KEY = 'seen'
const MAX_SEEN = 2000
/** Orca repeats `done` for long-idle chats (every 35 minutes, seen in 1.4.315): one this much later
 *  than the chat's last activity is a repeat, not a new answer. */
const REPLAY_MS = 10 * 60_000
const STATUS_ID = 'summary'
/** Newest answers kept in each category (categoryOf), read or not. */
export const MAX_ENTRIES = 200
/** Unread 확인요청 and 보고, and each scheduled run's latest answer, stay this long even past MAX_ENTRIES. */
export const KEEP_UNREAD_MS = 14 * 24 * 60 * 60_000
/** Hard ceiling per category, kept ones included. */
export const MAX_KEPT = 300

/**
 * Which entries to keep, in their original order. Each category (확인요청, 예약, 보고, AI, 꼬리표 없음)
 * has its own room, so one never pushes out another: a flood of unread 보고 cannot drop a 확인요청.
 * In a category, unread 확인요청/보고 and each scheduled run's latest unread answer stay for
 * KEEP_UNREAD_MS (up to MAX_KEPT); the newest others fill up to MAX_ENTRIES.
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
  for (const list of byCategory.values()) {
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
  return entries.filter((e) => kept.has(e.id))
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
const timing: { settleMs: number; retryMs: number; retries: number; runWaitMs: number; runTries: number } = (G[TIMING] ??= {
  settleMs: 1500,
  retryMs: 2500,
  retries: 2,
  // A terminal run's text reaches Orca's run history about 3 s after its last answer (measured).
  runWaitMs: 2500,
  runTries: 8
})

/** Tests set these to 0. */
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

export async function deactivate(): Promise<void> {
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
    const v = await orca.storage.get(FEED)
    return Array.isArray(v) ? (v as unknown[]).filter(isEntry) : []
  }

  async function save(entries: Entry[]): Promise<Entry[]> {
    // Plain JSON only: drop undefined fields, which storage refuses.
    const kept: Entry[] = JSON.parse(JSON.stringify(trimEntries(entries)))
    await orca.storage.set(FEED, kept as any)
    orca.panels.post('feed.changed', { entries: kept })
    refresh()
    return kept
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
    const seen = await loadSeen()
    const before = seen.size
    for (const e of await load()) if (e.fp && !seen.has(seenKey(e))) seen.set(seenKey(e), e.fp)
    if (seen.size !== before) await saveSeen(seen)
  }).catch((e: unknown) => orca.log(`seen list failed: ${String(e)}`))

  // Names an entry kept without one, now that its workspace can be looked up.
  void (async () => {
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
    const only = ids ? new Set(ids) : null
    return serial(async () => save((await load()).map((e) => (!only || only.has(e.id) ? { ...e, read: true } : e))))
  }

  function remove(ids: readonly string[]): Promise<Entry[]> {
    const drop = new Set(ids)
    return serial(async () => save((await load()).filter((e) => !drop.has(e.id))))
  }

  // Full answers are read on request and kept only in memory, for the last few opened.
  const messages = new Map<string, MessageResult>()
  async function messageOf(id: string): Promise<MessageResult> {
    const hit = messages.get(id)
    if (hit) return hit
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
    await orca.host
      .call('statusBar.update', {
        id: STATUS_ID,
        text: parts.join(' · '),
        icon: confirm ? 'bell' : 'filter',
        tone: confirm ? 'warning' : 'neutral',
        tooltip:
          `활동 꼬리표 — ${sum.text}` +
          (confirm ? ` · 확인요청 ${confirm}건 안 읽음` : '') +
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
        remove: async (ids) => void (await remove(ids))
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
    if (key === FEED || key === FILTER_KEY) refresh()
  })
  orca.commands.register('board.open', async () => {
    const r = await openBoard()
    return r.opened ? '활동 꼬리표 창을 열었습니다' : (r.error ?? '열지 못했습니다')
  })
  orca.panels.handle('board.open', () => openBoard())
  refresh()

  async function onDone(ev: StatusEvent): Promise<void> {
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

  orca.panels.handle('feed.clear', async () => serial(async () => ({ entries: await save([]) })))

  orca.panels.handle('feed.open', async ({ id }) => openEntry(id))

  orca.panels.handle('feed.message', async ({ id }) => messageOf(id))

  orca.panels.handle('feed.reply', async ({ id, text }) => replyTo(id, text))
}
