/**
 * Another computer's board (an office PC that runs the chats), reached through Tailscale Serve.
 * When the 「사무실 보드 주소」 setting holds its address, this computer shows that board's list
 * instead of collecting its own: a plugin hears only the agents that run on its own Orca host.
 */
import type { BoardState } from './board'

export type Remote = {
  /** `http://host:port`, no path. */
  origin: string
  token: string
  /** The board page itself, for the big window. */
  url: string
}

/** The setting's value as typed or pasted: the board's address with its `?t=` token. */
export function parseRemote(v: unknown): Remote | null {
  if (typeof v !== 'string' || !v.trim()) return null
  let u: URL
  try {
    u = new URL(v.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  const token = u.searchParams.get('t') ?? ''
  if (token.length < 16) return null
  return { origin: u.origin, token, url: `${u.origin}/?t=${token}` }
}

type Fetch = (url: string, init?: Record<string, unknown>) => Promise<any>

/** One request to the remote board's API. Throws when it does not answer with 2xx. */
export async function remoteCall(r: Remote, path: string, body?: unknown, fetchFn: Fetch = fetch as unknown as Fetch): Promise<any> {
  const url = `${r.origin}${path}${path.includes('?') ? '&' : '?'}t=${encodeURIComponent(r.token)}`
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 60_000)
  try {
    const res = await fetchFn(
      url,
      body === undefined
        ? { signal: ctl.signal }
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal }
    )
    if (!res.ok) throw new Error(`사무실 보드가 ${res.status}로 답했습니다`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

/** Splits an event stream: the complete `state` events in `buf`, and what is left for later. */
export function parseEvents(buf: string): { states: BoardState[]; rest: string } {
  const states: BoardState[] = []
  const parts = buf.replace(/\r\n/g, '\n').split('\n\n')
  const rest = parts.pop() ?? ''
  for (const block of parts) {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    if (event !== 'state' || !data.length) continue
    try {
      const s = JSON.parse(data.join('\n'))
      if (s && Array.isArray(s.entries)) states.push(s)
    } catch {
      // a broken event is skipped; the next one carries the whole state again
    }
  }
  return { states, rest }
}

export type LinkOptions = {
  onState(s: BoardState): void
  onConnected(connected: boolean, error?: string): void
  fetchFn?: Fetch
  /** No byte (the server pings every 25 s) for this long drops the stream and connects again. */
  idleMs?: number
  minRetryMs?: number
  maxRetryMs?: number
}

/** Follows the remote board's event stream, reconnecting with a growing wait while it is away. */
export function followRemote(r: Remote, o: LinkOptions): { close(): void } {
  const fetchFn = o.fetchFn ?? (fetch as unknown as Fetch)
  const idleMs = o.idleMs ?? 70_000
  const minRetry = o.minRetryMs ?? 2_000
  const maxRetry = o.maxRetryMs ?? 60_000
  let closed = false
  let ctl: AbortController | undefined
  let wait = minRetry
  let connected: boolean | undefined

  const say = (c: boolean, error?: string) => {
    if (connected === c && c) return
    connected = c
    o.onConnected(c, error)
  }

  async function once(): Promise<void> {
    ctl = new AbortController()
    let idle: ReturnType<typeof setTimeout> | undefined
    const kick = () => {
      if (idle) clearTimeout(idle)
      idle = setTimeout(() => ctl?.abort(), idleMs)
    }
    kick()
    try {
      const res = await fetchFn(`${r.origin}/api/events?t=${encodeURIComponent(r.token)}`, {
        signal: ctl.signal,
        headers: { accept: 'text/event-stream' }
      })
      if (!res.ok) throw new Error(`사무실 보드가 ${res.status}로 답했습니다`)
      if (!res.body?.getReader) throw new Error('사무실 보드의 답을 읽을 수 없습니다')
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        kick()
        buf += dec.decode(value, { stream: true })
        const { states, rest } = parseEvents(buf)
        buf = rest
        for (const s of states) {
          wait = minRetry
          say(true)
          o.onState(s)
        }
      }
      throw new Error('사무실 보드와의 연결이 끊겼습니다')
    } finally {
      if (idle) clearTimeout(idle)
    }
  }

  void (async () => {
    while (!closed) {
      try {
        await once()
      } catch (e) {
        if (closed) break
        say(false, String((e as Error)?.message ?? e))
      }
      if (closed) break
      await new Promise((res) => setTimeout(res, wait))
      wait = Math.min(wait * 2, maxRetry)
    }
  })()

  return {
    close() {
      closed = true
      ctl?.abort()
    }
  }
}
