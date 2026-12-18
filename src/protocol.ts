// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

/** confirm = [확인요청], report = [보고], ai = [AI], none = no tag (or the answer could not be read). */
export type Tag = 'confirm' | 'report' | 'ai' | 'none'

export const TAGS: readonly Tag[] = ['confirm', 'report', 'ai', 'none']

export const TAG_LABEL: Record<Tag, string> = {
  confirm: '확인요청',
  report: '보고',
  ai: 'AI',
  none: '꼬리표 없음'
}

/** One finished chat. Only the tag, a short first line, names and times are kept. */
export type Entry = {
  id: string
  tag: Tag
  /** First line of the last answer without the tag, at most ~100 characters. */
  preview: string
  workspace: string
  chat: string
  at: number
  read: boolean
  /** Orca session id of the chat, when known. */
  sessionId?: string
  /** Id `workspace.open` takes, when known. */
  workspaceId?: string
  /** Terminal of a terminal agent, when Orca named it. */
  terminalId?: string
  /** Short hash of the answer's start, to drop repeated `done` events for the same answer. */
  fp?: string
  /** True when the answer text could not be read at all. */
  unreadable?: boolean
}

export type Filter = Record<Tag, boolean>

export const DEFAULT_FILTER: Filter = { confirm: true, report: true, ai: false, none: true }

/** Fills tags a stored filter leaves out with their defaults. */
export function normalizeFilter(f: unknown): Filter {
  const v = (f && typeof f === 'object' ? f : {}) as Partial<Record<Tag, unknown>>
  const out = { ...DEFAULT_FILTER }
  for (const t of TAGS) if (typeof v[t] === 'boolean') out[t] = v[t] as boolean
  return out
}

/** Storage keys shared by the worker, the panel (persisted atoms) and the board window. */
export const FEED_KEY = 'feed'
export const FILTER_KEY = 'filter'

/** One line saying what the filter shows and hides, for the panel, the board and the status bar. */
export function filterSummary(f: Filter): { shown: Tag[]; hidden: Tag[]; text: string } {
  const shown = TAGS.filter((t) => f[t])
  const hidden = TAGS.filter((t) => !f[t])
  const names = (ts: Tag[]) => ts.map((t) => TAG_LABEL[t]).join(', ')
  const text =
    hidden.length === 0
      ? '모든 꼬리표를 보는 중'
      : shown.length === 0
        ? '모든 꼬리표를 숨김'
        : `${names(hidden)} 숨김`
  return { shown, hidden, text }
}

declare module 'orca' {
  interface PluginRequests {
    'feed.get': { output: { entries: Entry[] } }
    'feed.open': { input: { id: string }; output: { opened: boolean; error?: string } }
    /** `ids`: only these (what the panel shows now); `id`: one; neither: every entry. */
    'feed.markRead': { input: { id?: string; ids?: string[] }; output: { entries: Entry[] } }
    'feed.clear': { output: { entries: Entry[] } }
    /** Removes the listed entries and keeps the rest. */
    'feed.remove': { input: { ids: string[] }; output: { entries: Entry[] } }
    /** Opens the feed in its own window (a local page in an Edge/Chrome app window). */
    'board.open': { output: { opened: boolean; url?: string; error?: string } }
  }
  interface PluginPanelEvents {
    'feed.changed': { entries: Entry[] }
  }
}
