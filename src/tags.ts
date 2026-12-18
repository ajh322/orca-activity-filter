// Pure helpers: tag parsing, preview cutting, fingerprints. No Orca, no Node APIs.
import type { Tag } from './protocol'

export const PREVIEW_MAX = 100

const TAG_RE = /^\[(확인요청|보고|AI)\]\s*/i

/** The first line that has text, with Markdown emphasis/heading/quote marks stripped from its start. */
export function firstLine(text: string): string {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw
      .trim()
      .replace(/^(?:>\s*|#{1,6}\s+|[-*]\s+)+/, '')
      .replace(/^(\*\*|__)(\[[^\]]+\])\1/, '$2')
      .replace(/^(\*\*|__)/, '')
      .trim()
    if (line) return line
  }
  return ''
}

export function parseTag(text: string): { tag: Tag; rest: string } {
  const line = firstLine(text)
  const m = TAG_RE.exec(line)
  if (!m) return { tag: 'none', rest: line }
  const word = m[1]
  const tag: Tag = word === '확인요청' ? 'confirm' : word === '보고' ? 'report' : 'ai'
  return { tag, rest: line.slice(m[0].length).replace(/^(\*\*|__)\s*/, '').trim() }
}

export function cut(text: string, max = PREVIEW_MAX): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim())
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('') + '…'
}

/** FNV-1a over the first 300 characters: tells one answer from the next without keeping it. */
export function fingerprint(text: string): string {
  let h = 0x811c9dc5
  const s = text.slice(0, 300)
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16)
}

/** Orca chat panes are keyed `structured-agent-session-<orcaSessionId>:<pane>`. */
export function sessionIdFromPaneKey(paneKey: string): string | undefined {
  const m = /structured-agent-session-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(paneKey)
  return m ? m[1] : undefined
}
