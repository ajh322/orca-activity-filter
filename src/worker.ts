// Watches chats finish, reads the first line of each last answer, and keeps a short tagged feed.
// Storage holds only: tag, first-line preview (~100 chars), workspace and chat names, times, ids.
import { randomBytes } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { openAppWindow, PREFERRED_PORT, startBoard, type Board, type BoardState } from './board'
import { FEED_KEY, FILTER_KEY, filterSummary, normalizeFilter, TAG_LABEL, type Entry } from './protocol'
import { getReader } from './reader'
import { getRevealer } from './reveal'
import { cut, fingerprint, parseTag, sessionIdFromPaneKey } from './tags'

const FEED = FEED_KEY
const TOKEN_KEY = 'boardToken'
const STATUS_ID = 'summary'
export const MAX_ENTRIES = 200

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
const timing: { settleMs: number; retryMs: number; retries: number } = (G[TIMING] ??= {
  settleMs: 1500,
  retryMs: 2500,
  retries: 2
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

  async function load(): Promise<Entry[]> {
    const v = await orca.storage.get(FEED)
    return Array.isArray(v) ? (v as unknown[]).filter(isEntry) : []
  }

  async function save(entries: Entry[]): Promise<Entry[]> {
    // Plain JSON only: drop undefined fields, which storage refuses.
    const kept: Entry[] = JSON.parse(JSON.stringify(entries.slice(0, MAX_ENTRIES)))
    await orca.storage.set(FEED, kept as any)
    orca.panels.post('feed.changed', { entries: kept })
    refresh()
    return kept
  }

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
    const unread = s.entries.filter((e) => !e.read && f[e.tag])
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
        markRead: async (ids) => void (await markRead(ids)),
        remove: async (ids) => void (await remove(ids))
      },
      boardOptions.port
    )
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
    if (inFlight.has(key)) return
    inFlight.add(key)
    try {
      await sleep(timing.settleMs)
      const reader = getReader()
      const query = { paneKey: ev.paneKey, sessionId: sessionIdFromPaneKey(ev.paneKey), terminalId: ev.terminalId }
      let res = await reader(query).catch(() => ({ text: null }) as Awaited<ReturnType<typeof reader>>)
      for (let i = 0; i < timing.retries && (!res.text || res.state === 'working'); i++) {
        await sleep(timing.retryMs)
        res = await reader(query).catch(() => res)
      }
      const text = res.text ?? ''
      const { tag, rest } = parseTag(text)
      const fp = text ? fingerprint(text) : undefined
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
        fp,
        unreadable: text ? undefined : true
      }
      const added = await serial(async () => {
        const entries = await load()
        const same = (e: Entry) =>
          (sessionId ? e.sessionId === sessionId : e.chat === entry.chat && e.workspace === entry.workspace)
        // `done` can arrive more than once for one answer: keep the first.
        if (fp && entries.some((e) => same(e) && e.fp === fp)) return false
        await save([entry, ...entries])
        return true
      })
      if (added && tag === 'confirm') {
        const where = [entry.workspace, entry.chat].filter(Boolean).join(' · ')
        await orca.host
          .call('notifications.show', { title: `[확인요청] ${where || '채팅'}`, body: entry.preview })
          .catch((e: unknown) => orca.log(`notification failed: ${String(e)}`))
      }
    } catch (e) {
      orca.log(`read failed: ${String(e)}`)
    } finally {
      inFlight.delete(key)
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
}
