// Runs src/worker.ts's activate(orca) over a mock host, with the CLI reader swapped out.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { retrying, setReader, shared, type ReadResult } from './reader'
import { setMessenger, type MessageQuery } from './message'
import { setRemoteOpening, setRevealer, setTerminalLocator, tabIdOf } from './reveal'
import { setReplier, type ReplyQuery } from './reply'
import { compareVersions, manifestUrlOf, setUpdater } from './update'
import { bytesOf, chunkEntries, CHUNK_BYTES, EXPIRE_MS, MAX_ENTRIES, MAX_FEED_BYTES, MAX_KEPT, trimEntries } from './worker'
import { FEED_KEYS } from './protocol'
import { cleanOutput, isRunGoing, lastAgentMessage, matchRun, parseRuns, setRuns, type Run } from './schedule'
import type { Entry } from './protocol'

// The answers here are dated a few seconds after 1970: retention measures their age from then.
main.setTiming({ settleMs: 0, retryMs: 0, retries: 1, now: () => 60 * 60_000 })
const launched: string[] = []
main.setBoardOptions({ port: 0, launch: (url) => void launched.push(url) })
setRevealer(async () => ({ ok: false, error: 'test' }))
// No test reads Orca's real automation history.
setRuns(async () => [])
// Nor looks for a newer version on GitHub, unless it says so.
setUpdater({ check: async () => null, run: async () => ({ ok: false, error: 'test' }) })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const SID = '1d3ec71d-7d01-4456-9b2b-c8cef0d5bead'
const pane = `structured-agent-session-${SID}:69abb8f0-ed71-45a9-aee6-0fd95dd38654`

function done(at = 1, paneKey = pane) {
  return { workspaceId: 'wt', workspaceListId: 'repo::C:/ws', paneKey, title: 'Chat', state: 'done' as const, receivedAt: at + 1 }
}

function reply(text: string | null): ReadResult {
  return { sessionId: SID, workspace: '[Agent] Shop', chat: '상세페이지', worktreeId: 'repo::C:/ws', text, state: 'done' }
}

test('tags a confirm answer, stores only a short preview, keeps it once, and shows no notification of its own', async () => {
  const long = '[확인요청] ' + '가'.repeat(300) + '\n\n둘째 줄 비밀값 sk-123'
  setReader(async () => reply(long))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', done(10))
  await main.whenIdle()
  await worker.emit('agent.status.changed', done(11))
  await main.whenIdle()
  const feed = host.data().storage.feed as any[]
  assert.equal(feed.length, 1)
  assert.equal(feed[0].tag, 'confirm')
  assert.equal(feed[0].workspace, '[Agent] Shop')
  assert.ok(Array.from(feed[0].preview as string).length <= 101)
  assert.ok(!JSON.stringify(host.data().storage).includes('sk-123'))
  assert.equal(host.callsOf('notifications.show').length, 0)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
  setReader(null)
})

test('report, AI and untagged answers are tagged in order', async () => {
  const texts = ['[보고] 끝났습니다', '[AI] 팀장께 회신했습니다', '그냥 답', null]
  let i = 0
  setReader(async () => reply(texts[i++] ?? null))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  for (let n = 0; n < 4; n++) {
    await worker.emit('agent.status.changed', done(n))
    await main.whenIdle()
  }
  const feed = host.data().storage.feed as any[]
  assert.deepEqual(feed.map((e) => e.tag), ['none', 'none', 'ai', 'report'])
  assert.equal(feed[0].unreadable, true)
  assert.equal(host.callsOf('notifications.show').length, 0)
  await worker.deactivate()
  setReader(null)
})

test('ignores working, keeps every answer of the last 7 days, opens the workspace and marks read', async () => {
  let n = 0
  setReader(async () => reply(`답 ${n++}`))
  const host = mockHost({ results: { 'workspace.open': { opened: true } }, capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', { ...done(0), state: 'working' })
  await main.whenIdle()
  assert.equal(host.data().storage.feed, undefined)
  for (let k = 0; k < MAX_ENTRIES + 5; k++) {
    await worker.emit('agent.status.changed', done(k))
    await main.whenIdle()
  }
  const { entries } = await worker.request('feed.get')
  assert.equal(entries.length, MAX_ENTRIES + 5)
  const r = await worker.request('feed.open', { id: entries[0].id })
  assert.equal(r.opened, true)
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'repo::C:/ws' }])
  const after = (await worker.request('feed.get')).entries
  assert.equal(after[0].read, true)
  assert.equal((await worker.request('feed.clear')).entries.length, 0)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
  setReader(null)
})

test('board window: token-guarded page and API, shared filter, status bar summary', async () => {
  setReader(async () => reply('[확인요청] 시안 골라 주세요'))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', done(1))
  await main.whenIdle()

  const url = (await main.boardUrl())!
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]{48}$/)
  const base = url.split('?')[0]
  const token = new URL(url).searchParams.get('t')!

  assert.equal((await fetch(base)).status, 403)
  assert.equal((await fetch(`${base}api/state?t=wrong`)).status, 403)
  const page = await fetch(url)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /활동 꼬리표/)

  const st = await (await fetch(`${base}api/state?t=${token}`)).json()
  assert.equal(st.entries.length, 1)
  assert.equal(st.filter.ai, false)

  await fetch(`${base}api/filter?t=${token}`, { method: 'POST', body: JSON.stringify({ filter: { ai: true, report: false } }) })
  assert.deepEqual(host.data().storage.filter, { confirm: true, scheduled: true, report: false, ai: true, none: true })

  await wait(120)
  const bars = host.callsOf('statusBar.update') as any[]
  const last = bars[bars.length - 1]
  assert.equal(last.id, 'summary')
  assert.match(last.text, /안 읽음 1/)
  assert.match(last.text, /보고 숨김/)
  assert.equal(last.tone, 'warning')

  const r = await worker.request('board.open')
  assert.equal(r.opened, true)
  assert.equal(launched[launched.length - 1], url)
  assert.equal(host.data().storage.boardPort, Number(new URL(url).port))
  assert.equal(host.data().storage.boardToken, token)
  assert.match(String(await worker.command('board.open')), /열었습니다/)

  const id = (host.data().storage.feed as any[])[0].id
  await fetch(`${base}api/read?t=${token}`, { method: 'POST', body: JSON.stringify({ ids: ['other'] }) })
  assert.equal((host.data().storage.feed as any[])[0].read, false)
  await fetch(`${base}api/read?t=${token}`, { method: 'POST', body: JSON.stringify({ ids: [id] }) })
  assert.equal((host.data().storage.feed as any[])[0].read, true)
  await fetch(`${base}api/remove?t=${token}`, { method: 'POST', body: JSON.stringify({ ids: [id] }) })
  assert.equal((host.data().storage.feed as any[]).length, 0)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
  await main.deactivate()
  setReader(null)
})

test('mark read and remove touch only the ids given', async () => {
  let n = 0
  setReader(async () => reply(`[보고] 답 ${n++}`))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  for (let k = 0; k < 3; k++) {
    await worker.emit('agent.status.changed', done(k))
    await main.whenIdle()
  }
  const [a, b, c] = (await worker.request('feed.get')).entries
  const read = (await worker.request('feed.markRead', { ids: [a.id, c.id] })).entries
  assert.deepEqual(read.map((e) => e.read), [true, false, true])
  const left = (await worker.request('feed.remove', { ids: [b.id] })).entries
  assert.deepEqual(left.map((e) => e.id), [a.id, c.id])
  await worker.deactivate()
  setReader(null)
})

test('opening a chat shows its workspace and reveals its own tab', async () => {
  setReader(async () => reply('[보고] 끝'))
  const revealed: string[] = []
  let works = true
  setRevealer(async (sid) => (revealed.push(sid), works ? { ok: true } : { ok: false, error: 'gone' }))
  const host = mockHost({ results: { 'workspace.open': { opened: true } }, capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', done(1))
  await main.whenIdle()
  const [e] = (await worker.request('feed.get')).entries
  assert.equal((await worker.request('feed.open', { id: e.id })).opened, true)
  assert.deepEqual(revealed, [SID])
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'repo::C:/ws' }])
  works = false
  assert.equal((await worker.request('feed.open', { id: e.id })).opened, true)
  assert.equal(host.callsOf('workspace.open').length, 2)
  await worker.deactivate()
  setRevealer(async () => ({ ok: false, error: 'test' }))
  setReader(null)
})

test('the board reads a full answer on request, from the chat, without storing it', async () => {
  const answer = '[보고] 끝냈습니다\n\n비밀 둘째 줄 sk-999'
  setReader(async () => reply(answer))
  const asked: MessageQuery[] = []
  setMessenger(async (q) => (asked.push(q), { ok: true, text: answer, prompt: '해 줘' }))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', done(5))
  await main.whenIdle()
  const [e] = (await worker.request('feed.get')).entries
  const url = (await main.boardUrl())!
  const base = url.split('?')[0]
  const token = new URL(url).searchParams.get('t')!
  assert.equal((await fetch(`${base}api/message?t=wrong&id=${e.id}`)).status, 403)
  const m = await (await fetch(`${base}api/message?t=${token}&id=${encodeURIComponent(e.id)}`)).json()
  assert.deepEqual(m, { ok: true, text: answer, prompt: '해 줘' })
  assert.deepEqual(asked, [{ sessionId: SID, preview: '끝냈습니다', at: e.at, fp: e.fp }])
  // Asked again: answered from memory.
  assert.equal((await worker.request('feed.message', { id: e.id })).ok, true)
  assert.equal(asked.length, 1)
  assert.ok(!JSON.stringify(host.data().storage).includes('sk-999'))
  assert.equal((await worker.request('feed.message', { id: 'nope' })).ok, false)
  await worker.deactivate()
  await main.deactivate()
  setMessenger(null)
  setReader(null)
})

test('the board sends a reply to an answer, quoted the way the Orca reply is', async () => {
  const answer = '[보고] 끝냈습니다\n\n둘째 줄'
  setReader(async () => reply(answer))
  setMessenger(async () => ({ ok: true, text: answer, prompt: '해 줘' }))
  const sent: ReplyQuery[] = []
  setReplier(async (q) => (sent.push(q), { ok: true }), async () => 'claude')
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', done(5))
  await main.whenIdle()
  const [e] = (await worker.request('feed.get')).entries
  assert.equal(e.read, false)
  const url = (await main.boardUrl())!
  const base = url.split('?')[0]
  const token = new URL(url).searchParams.get('t')!
  const post = (t: string, body: unknown) =>
    fetch(`${base}api/reply?t=${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await post('wrong', { id: e.id, text: '안녕' })).status, 403)
  assert.equal(sent.length, 0)
  assert.equal((await (await post(token, { id: e.id, text: '   ' })).json()).ok, false)
  assert.equal((await (await post(token, { id: 'nope', text: '안녕' })).json()).ok, false)
  assert.equal((await (await post(token, { id: e.id, text: '가'.repeat(10_001) })).json()).ok, false)
  assert.equal(sent.length, 0)
  assert.deepEqual(await (await post(token, { id: e.id, text: ' 고마워요 ' })).json(), { ok: true })
  assert.deepEqual(sent, [{ sessionId: SID, text: '> Replying to the earlier message from Claude:\n> [보고] 끝냈습니다\n>\n> 둘째 줄\n\n고마워요' }])
  assert.equal((await worker.request('feed.get')).entries[0].read, true)
  assert.ok(!JSON.stringify(host.data().storage).includes('고마워요'))
  // A failed send comes back as the reason, and the panel can send too.
  setReplier(async () => ({ ok: false, error: '보내지 못했습니다: busy' }), async () => 'claude')
  assert.deepEqual(await worker.request('feed.reply', { id: e.id, text: '다시' }), { ok: false, error: '보내지 못했습니다: busy' })
  await worker.deactivate()
  await main.deactivate()
  setReplier(null)
  setMessenger(null)
  setReader(null)
})

test('a deleted answer does not come back when Orca repeats done, also after a restart', async () => {
  setReader(async () => reply('[확인요청] 로그인해 주세요'))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  let worker = await mountWorker(main, { host })
  const list = async () => (await worker.request('feed.get')).entries
  const finish = async (at: number) => (await worker.emit('agent.status.changed', done(at)), await main.whenIdle())
  await finish(10)
  await worker.request('feed.remove', { ids: (await list()).map((e) => e.id) })
  await finish(20)
  assert.equal((await list()).length, 0)
  await worker.deactivate()
  await main.deactivate()
  worker = await mountWorker(main, { host })
  await finish(30)
  assert.equal((await list()).length, 0)
  // A different answer in the same chat still comes in.
  setReader(async () => reply('[확인요청] 이번에는 결제를 확인해 주세요'))
  await finish(40)
  assert.deepEqual((await list()).map((e) => e.preview), ['이번에는 결제를 확인해 주세요'])
  await worker.request('feed.clear')
  await finish(50)
  assert.equal((await list()).length, 0)
  await worker.deactivate()
  await main.deactivate()
  setReader(null)
})

test('a done long after the chat was last active is a repeat; a fresh or undated one is not', async () => {
  const min = 60_000
  const now = 100 * min
  let activeAt: number | undefined = now - 11 * min
  let text = '[확인요청] 옛 답'
  setReader(async () => ({ ...reply(text), activeAt }))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  const count = async () => (await worker.request('feed.get')).entries.length
  await worker.emit('agent.status.changed', done(now))
  await main.whenIdle()
  assert.equal(await count(), 0)
  activeAt = now
  text = '[확인요청] 새 답'
  await worker.emit('agent.status.changed', done(now))
  await main.whenIdle()
  assert.equal(await count(), 1)
  activeAt = undefined
  text = '[보고] 시간 모름'
  await worker.emit('agent.status.changed', done(now))
  await main.whenIdle()
  assert.equal(await count(), 2)
  await worker.deactivate()
  await main.deactivate()
  setReader(null)
})

test('calls made at the same moment share one run, and never one that already started', async () => {
  let runs = 0
  const list = shared(async () => {
    const n = ++runs
    await wait(20)
    return n
  })
  const first = list()
  await wait(5)
  const rest = Array.from({ length: 100 }, () => list())
  assert.equal(await first, 1)
  assert.deepEqual([...new Set(await Promise.all(rest))], [2])
  assert.equal(await list(), 3)
})

test('a call Orca refuses while busy is tried again, and one failed run does not block the next', async () => {
  let runs = 0
  assert.equal(
    await retrying(async () => {
      if (++runs < 3) throw new Error('runtime_unavailable')
      return 'ok'
    }, 4, 0),
    'ok'
  )
  let fail = true
  const list = shared(async () => {
    if (fail) throw new Error('down')
    return 'up'
  })
  assert.equal(await list().catch((e: Error) => e.message), 'down')
  fail = false
  assert.equal(await list(), 'up')
})

test('an entry kept without a name gets one at the next start', async () => {
  let workspace: string | undefined
  setReader(async () => ({ sessionId: SID, workspace, text: '끝' }))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', { ...done(1), title: '' })
  await main.whenIdle()
  assert.equal((await worker.request('feed.get')).entries[0].workspace, '')
  await worker.deactivate()
  await main.deactivate()
  workspace = '글루티'
  const again = await mountWorker(main, { host })
  await wait(50)
  const { entries } = await again.request('feed.get')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].workspace, '글루티')
  await again.deactivate()
  await main.deactivate()
  setReader(null)
})

const entry = (id: string, tag: Entry['tag'], at: number, more: Partial<Entry> = {}): Entry =>
  ({ id, tag, preview: id, workspace: 'w', chat: 'c', at, read: false, ...more })

test('one category never pushes out another: a flood of unread 보고 keeps read 확인요청, 예약, AI', () => {
  const now = 100 * 24 * 60 * 60_000
  // The reported case: 202 unread 보고 filled the list, so a 확인요청 vanished the moment it was read.
  const reports = Array.from({ length: 202 }, (_, i) => entry(`rep${i}`, 'report', now - i * 60_000))
  const others = [
    entry('ask', 'confirm', now - 30_000, { read: true }),
    entry('sched', 'report', now - 40_000, { read: true, scheduled: true, runId: 'r1' }),
    entry('plain', 'none', now - 50_000, { read: true })
  ]
  const ai = Array.from({ length: MAX_ENTRIES + 50 }, (_, i) => entry(`ai${i}`, 'ai', now - i * 1000, { read: true }))
  const all = [...ai, ...others, ...reports].sort((a, b) => b.at - a.at)
  const kept = trimEntries(all, now)
  // Under 7 days and under the size limit, nothing goes.
  assert.equal(kept.length, all.length)
  // The original order is kept.
  assert.deepEqual(kept.map((e) => e.id), all.map((e) => e.id))
})

test('AI, 보고 and untagged answers go after 7 days, read or not; 확인요청 and 예약 do not', () => {
  const now = 100 * 24 * 60 * 60_000
  const day = 86_400_000
  const list = [
    entry('rep-new', 'report', now - 6 * day),
    entry('rep-old', 'report', now - 8 * day),
    entry('ai-old', 'ai', now - 8 * day),
    entry('none-old', 'none', now - 8 * day, { read: true }),
    entry('ask-old', 'confirm', now - 30 * day, { read: true }),
    entry('sched-old', 'report', now - 30 * day, { read: true, scheduled: true, runId: 'r1' })
  ]
  const ids = trimEntries(list, now).map((e) => e.id)
  assert.deepEqual(ids, ['rep-new', 'ask-old', 'sched-old'])
  assert.equal(EXPIRE_MS, 7 * day)
})

test('in a full category, recent unread stay first and the newest others fill the rest', () => {
  const now = 100 * 24 * 60 * 60_000
  const old = [
    entry('ask', 'confirm', now - 5 * 86_400_000),
    entry('stale', 'confirm', now - 20 * 86_400_000),
    entry('run', 'none', now - 7 * 86_400_000, { scheduled: true, runId: 'r1' })
  ]
  const readAsks = Array.from({ length: MAX_ENTRIES }, (_, i) => entry(`c${i}`, 'confirm', now - i * 1000, { read: true }))
  const readRuns = Array.from({ length: MAX_ENTRIES }, (_, i) => entry(`s${i}`, 'report', now - i * 1000, { read: true, scheduled: true, runId: `x${i}` }))
  const kept = trimEntries([...readAsks, ...readRuns, ...old], now)
  const ids = new Set(kept.map((e) => e.id))
  assert.ok(ids.has('ask') && ids.has('run'))
  // Past 14 days an unread 확인요청 counts like a read one, and the newer read ones win.
  assert.ok(!ids.has('stale'))
  assert.equal(kept.filter((e) => e.tag === 'confirm').length, MAX_ENTRIES)
  assert.equal(kept.filter((e) => e.scheduled).length, MAX_ENTRIES)
  assert.ok(!ids.has(`c${MAX_ENTRIES - 1}`) && ids.has(`c${MAX_ENTRIES - 2}`))
  // A small list is left alone.
  assert.equal(trimEntries(old, now).length, 3)
})

const RUN_T: Run = { id: 'run-t', automationId: 'auto-1', title: '월요일 공고 조회 run 1', workspace: '[Agent] 지원사업', kind: 'terminal', startedAt: 1000, output: '조회 끝\n[확인요청] 다시 로그인해 주세요' }
const RUN_C: Run = { id: 'run-c', automationId: 'auto-2', title: '일일 보고 run 9', workspace: 'E.T', kind: 'chat', chatSessionId: SID, startedAt: 1000 }

test('an answer is matched to its automation run by tab name, workspace and time', () => {
  const t = { chat: RUN_T.title, workspace: '[Agent] 지원사업', terminalId: 'term_1', at: 5000 }
  assert.deepEqual(matchRun(t, [RUN_T], []), { runId: 'run-t', automationId: 'auto-1' })
  // The agent renamed its tab: the run in that workspace still owns it.
  assert.deepEqual(matchRun({ ...t, chat: '12/23 지표 보고' }, [RUN_T], []), { runId: 'run-t', automationId: 'auto-1' })
  assert.equal(matchRun({ ...t, chat: '12/23 지표 보고', workspace: '다른 곳' }, [RUN_T], []), undefined)
  // Too long after the run started.
  assert.equal(matchRun({ ...t, at: 1000 + 4 * 60 * 60_000 }, [RUN_T], []), undefined)
  // A chat run: only the first answer after it started; later ones in that chat are the owner's.
  const c = { chat: 'E.T', workspace: 'E.T', sessionId: SID, at: 5000 }
  assert.deepEqual(matchRun(c, [RUN_C], []), { runId: 'run-c', automationId: 'auto-2' })
  assert.equal(matchRun(c, [RUN_C], [entry('x', 'report', 4000, { runId: 'run-c' })]), undefined)
  assert.equal(matchRun({ ...c, sessionId: 'other' }, [RUN_C], []), undefined)
})

test('a scheduled run goes under 예약, keeps its tag, and shows the run output as its full text', async () => {
  setRuns(async () => [RUN_T])
  let text = '중간 보고'
  setReader(async () => ({ workspace: '[Agent] 지원사업', chat: RUN_T.title, text, state: 'done' }))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  const ev = { workspaceId: 'wt', paneKey: 'term-pane', terminalId: 'term_1', title: RUN_T.title, state: 'done' as const }
  await worker.emit('agent.status.changed', { ...ev, receivedAt: 2000 })
  await main.whenIdle()
  text = '[확인요청] 다시 로그인해 주세요'
  await worker.emit('agent.status.changed', { ...ev, receivedAt: 3000 })
  await main.whenIdle()
  const entries = (await worker.request('feed.get')).entries
  assert.equal(entries.length, 2)
  assert.deepEqual(entries.map((e) => [e.tag, e.scheduled, e.runId, e.runTitle]), [
    ['confirm', true, 'run-t', RUN_T.title],
    ['none', true, 'run-t', RUN_T.title]
  ])
  const m = await worker.request('feed.message', { id: entries[0].id })
  assert.equal(m.ok, true)
  assert.equal(m.ok && m.text, RUN_T.output)
  // A chat that is no run stays as it was.
  setReader(async () => reply('[보고] 끝'))
  await worker.emit('agent.status.changed', done(9000))
  await main.whenIdle()
  const plain = (await worker.request('feed.get')).entries[0]
  assert.equal(plain.scheduled, undefined)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
  await main.deactivate()
  setReader(null)
  setRuns(async () => [])
})

const SCREEN = [
  '▐▛███▛█   Claude Code v2.1.357',
  '❯ 매주 월요일 공고를 조회한다.',
  '● 조회는 거의 끝났습니다.',
  '  Read 1 file, ran 5 shell commands',
  '● Write(자료\\scan-2026-12-21.md)',
  '  ⎿  Wrote 49 lines to 자료\\scan-2026-12-21.md',
  '       1 # 정부지원사업 주간 조회',
  '  Ran 2 shell commands',
  '● [확인요청] 판판대로와 고용24 로그인이 풀려 있어서 다시 로그인해 주셔야 합니다.',
  '',
  '  사이트별 결과',
  '  - 고용24도 로그인이 풀렸습니다.',
  '✻ Cooked for 6m 59s · done 6:09 AM',
  '─────────',
  '❯',
  '─────────',
  '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
].join('\n')

test('the last message of a terminal run is read from its screen, skipping tool calls and the footer', () => {
  assert.equal(
    lastAgentMessage(SCREEN),
    '[확인요청] 판판대로와 고용24 로그인이 풀려 있어서 다시 로그인해 주셔야 합니다.\n\n사이트별 결과\n- 고용24도 로그인이 풀렸습니다.'
  )
  assert.equal(lastAgentMessage('● Write(a.md)\n  ⎿  Wrote 1 line\n✻ done'), null)
  assert.equal(lastAgentMessage(undefined), null)
  // The full text shown on the board drops the terminal frame but keeps every message.
  const clean = cleanOutput(SCREEN)
  assert.ok(clean.includes('사이트별 결과') && clean.includes('✻ Cooked'))
  assert.ok(!clean.includes('───') && !clean.includes('⏵⏵') && !/\n❯\s*(\n|$)/.test(clean))
  assert.equal(lastAgentMessage('no marks here'), null)
  // Orca's run history, as `orca automations runs --json` returns it.
  const runs = parseRuns({ runs: [{ id: 'r', automationId: 'a', title: 't run 1', workspaceDisplayName: 'w', sessionKind: 'terminal', chatSessionId: null, startedAt: 5, status: 'completed', outputSnapshot: { format: 'plain_text', content: SCREEN } }, { id: 'bad' }] })
  assert.equal(runs.length, 1)
  assert.deepEqual({ ...runs[0], output: runs[0].output?.length }, { id: 'r', automationId: 'a', title: 't run 1', workspace: 'w', kind: 'terminal', chatSessionId: undefined, startedAt: 5, status: 'completed', output: SCREEN.length })
  assert.equal(isRunGoing({ status: 'running' }) && isRunGoing({ status: 'dispatched' }) && !isRunGoing({ status: 'completed' }), true)
})

test('a terminal run answer takes its tag from the run once the run ends; in the middle of a run the summary stays', async () => {
  main.setTiming({ runWaitMs: 0, runTries: 3 })
  const run: Run = { ...RUN_T, status: 'running', output: SCREEN }
  let asked = 0
  setRuns(async (automationId) => {
    if (automationId) asked++
    // Ends on the second look, as Orca records the run a few seconds after the last answer.
    return [{ ...run, status: automationId && asked >= 2 ? 'completed' : 'running' }]
  })
  setReader(async () => ({ workspace: '[Agent] 지원사업', chat: RUN_T.title, text: '공고 조회를 마치고 로그인 요청함', state: 'done' }))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  const ev = { workspaceId: 'wt', paneKey: 'term-pane', terminalId: 'term_1', title: RUN_T.title, state: 'done' as const }
  await worker.emit('agent.status.changed', { ...ev, receivedAt: 2000 })
  await main.whenIdle()
  let [e] = (await worker.request('feed.get')).entries
  assert.equal(e.tag, 'confirm')
  assert.equal(e.preview, '판판대로와 고용24 로그인이 풀려 있어서 다시 로그인해 주셔야 합니다.')
  assert.equal(e.scheduled, true)
  // A run that is still going: an answer in the middle keeps Orca's summary and its own tag.
  setRuns(async () => [{ ...run, id: 'run-2', title: 'x run 2', status: 'running' }])
  setReader(async () => ({ workspace: '[Agent] 지원사업', chat: 'x run 2', text: '중간 진행 상황', state: 'done' }))
  await worker.emit('agent.status.changed', { ...ev, paneKey: 'other', terminalId: 'term_2', title: 'x run 2', receivedAt: 4000 })
  await main.whenIdle()
  ;[e] = (await worker.request('feed.get')).entries
  assert.deepEqual([e.tag, e.preview, e.scheduled, e.runId], ['none', '중간 진행 상황', true, 'run-2'])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
  await main.deactivate()
  setReader(null)
  setRuns(async () => [])
  main.setTiming({ runWaitMs: 2500, runTries: 8 })
})

test('a done that arrives while the same tab is still being read is handled afterwards, once', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  let calls = 0
  setReader(async () => {
    calls++
    if (calls === 1) await gate
    return reply(calls === 1 ? '[보고] 첫 답' : '[확인요청] 둘째 답')
  })
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', done(10))
  await worker.emit('agent.status.changed', done(20))
  await worker.emit('agent.status.changed', done(30))
  release()
  await main.whenIdle()
  const entries = (await worker.request('feed.get')).entries
  assert.deepEqual(entries.map((x) => x.tag), ['confirm', 'report'])
  assert.equal(calls, 2)
  await worker.deactivate()
  await main.deactivate()
  setReader(null)
})

test('kept answers stop at the hard ceiling of each category', () => {
  const now = 100 * 86_400_000
  const many = Array.from({ length: MAX_KEPT + 30 }, (_, i) => entry(`k${i}`, 'confirm', now - i * 1000))
  const runs = Array.from({ length: MAX_KEPT + 30 }, (_, i) => entry(`r${i}`, 'report', now - i * 1000, { scheduled: true, runId: `run${i}` }))
  const kept = trimEntries([...many, ...runs], now)
  assert.equal(kept.filter((e) => e.tag === 'confirm').length, MAX_KEPT)
  assert.equal(kept.filter((e) => e.scheduled).length, MAX_KEPT)
  assert.equal(kept[0].id, 'k0')
})

test('a scheduled run that ends quietly with NO_REPLY stays out; an unscheduled NO_REPLY is kept as before', async () => {
  setRuns(async () => [RUN_C])
  setReader(async () => reply('NO_REPLY'))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', done(5000))
  await main.whenIdle()
  assert.equal((await worker.request('feed.get')).entries.length, 0)
  // Long after the run: not the run's answer, so it is listed as before.
  await worker.emit('agent.status.changed', done(1000 + 4 * 60 * 60_000))
  await main.whenIdle()
  const entries = (await worker.request('feed.get')).entries
  assert.deepEqual(entries.map((e) => [e.preview, e.scheduled]), [['NO_REPLY', undefined]])
  // A terminal run whose last message is NO_REPLY stays out too.
  main.setTiming({ runWaitMs: 0, runTries: 2 })
  setRuns(async () => [{ ...RUN_T, status: 'completed', output: '● NO_REPLY\n✻ done' }])
  setReader(async () => ({ workspace: '[Agent] 지원사업', chat: RUN_T.title, text: '알릴 것 없음', state: 'done' }))
  await worker.emit('agent.status.changed', { workspaceId: 'wt', paneKey: 'tp', terminalId: 'term_9', title: RUN_T.title, state: 'done', receivedAt: 3000 })
  await main.whenIdle()
  assert.equal((await worker.request('feed.get')).entries.length, 1)
  await worker.deactivate()
  await main.deactivate()
  setReader(null)
  setRuns(async () => [])
  main.setTiming({ runWaitMs: 2500, runTries: 8 })
})

test('a 확인요청 right before another answer in the same stretch is kept too, once', async () => {
  // The case seen in 1.4.318: a background task ended a second turn with [보고] right after the [확인요청].
  const ask = '[확인요청] 정리가 끝났습니다. 사무실 접속 제외를 켤지 정해 주세요.'
  const later = '[보고] 앞서 돌리던 점검 명령 하나가 중간에 멈췄습니다.'
  setReader(async () => ({ ...reply(later), earlier: ['중간 설명입니다.', ask] }))
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', done(10))
  await main.whenIdle()
  let { entries } = await worker.request('feed.get')
  assert.deepEqual(entries.map((e: Entry) => e.tag), ['report', 'confirm'])
  assert.equal(entries[1].preview, '정리가 끝났습니다. 사무실 접속 제외를 켤지 정해 주세요.')
  assert.ok(entries[1].at < entries[0].at)
  // Another done for the same stretch adds nothing.
  await worker.emit('agent.status.changed', done(20))
  await main.whenIdle()
  assert.equal((await worker.request('feed.get')).entries.length, 2)
  // A deleted 확인요청 stays deleted even though it is still in the stretch.
  await worker.request('feed.remove', { ids: [entries[1].id] })
  setReader(async () => ({ ...reply('[보고] 새 소식'), earlier: [ask] }))
  await worker.emit('agent.status.changed', done(30))
  await main.whenIdle()
  entries = (await worker.request('feed.get')).entries
  assert.deepEqual(entries.map((e: Entry) => e.tag), ['report', 'report'])
  await worker.deactivate()
  await main.deactivate()
  setReader(null)
})

test('the last answer and the ones before it back to the user message are read from a chat', async () => {
  const { lastAssistant } = await import('./reader')
  const m = (role: string, text: string) => ({ kind: 'message', role, text })
  const got = lastAssistant([m('assistant', '이전 턴'), m('user', '해 줘'), m('assistant', '하는 중'), { kind: 'tool' }, m('assistant', '[확인요청] a'), m('assistant', '[보고] b'), m('user', '/compact')])
  assert.equal(got.text, '[보고] b')
  assert.deepEqual(got.earlier, ['하는 중', '[확인요청] a'])
  assert.deepEqual(lastAssistant([m('user', 'x')]), { text: null, earlier: [] })
})

test('the feed stays under its size budget, dropping AI and read answers first, and splits into storable pieces', () => {
  const now = 100 * 86_400_000
  const long = '가'.repeat(100) // about 300 bytes, like a real preview
  const mk = (id: string, tag: Entry['tag'], i: number, more: Partial<Entry> = {}) =>
    entry(id, tag, now - i * 1000, { preview: long, sessionId: SID, workspace: '[Agent] 워크스페이스', chat: '[Agent] 워크스페이스 - Home', ...more })
  const all = [
    ...Array.from({ length: 2400 }, (_, i) => mk(`rep${i}`, 'report', i)),
    ...Array.from({ length: 1400 }, (_, i) => mk(`ai${i}`, 'ai', i)),
    ...Array.from({ length: 60 }, (_, i) => mk(`seen${i}`, 'confirm', i, { read: true })),
    mk('ask', 'confirm', 5000),
    mk('sched', 'report', 5001, { scheduled: true, runId: 'r1' })
  ]
  const kept = trimEntries(all, now)
  assert.ok(bytesOf(all) > MAX_FEED_BYTES)
  assert.ok(bytesOf(kept) <= MAX_FEED_BYTES)
  assert.equal(bytesOf(kept), new TextEncoder().encode(JSON.stringify(kept)).length)
  const ids = new Set(kept.map((e) => e.id))
  // Only the oldest AI answers went; everything else stayed.
  const ai = kept.filter((e) => e.tag === 'ai')
  assert.ok(ai.length > 0 && ai.length < 1400)
  assert.ok(ids.has('ai0') && !ids.has('ai1399'))
  assert.equal(kept.length - ai.length, all.length - 1400)
  // With more, read ones go next, then the oldest unread 보고; unread 확인요청 and 예약 stay to the end.
  const more = [...all, ...Array.from({ length: 1500 }, (_, i) => mk(`x${i}`, 'report', i + 2400))]
  const kept2 = trimEntries(more, now)
  const ids2 = new Set(kept2.map((e) => e.id))
  assert.ok(bytesOf(kept2) <= MAX_FEED_BYTES)
  assert.equal(kept2.filter((e) => e.tag === 'ai' || e.read).length, 0)
  assert.ok(ids2.has('ask') && ids2.has('sched') && ids2.has('rep0') && !ids2.has('x1499'))
  // Each piece fits Orca's 256 KiB per key, all pieces fit the keys, and nothing is lost or reordered.
  const pieces = chunkEntries(kept2)
  assert.ok(pieces.length <= FEED_KEYS.length)
  for (const p of pieces) assert.ok(bytesOf(p) <= CHUNK_BYTES && CHUNK_BYTES < 262144)
  assert.deepEqual(pieces.flat().map((e) => e.id), kept2.map((e) => e.id))
  // The whole store is written as indented JSON (about 1.2x) and must stay under 5 MiB.
  assert.ok(MAX_FEED_BYTES * 1.3 < 5 * 1024 * 1024 - 300_000)
})

test('the board answers to loopback and tailnet names only', async () => {
  const { allowedHost } = await import('./board')
  for (const h of ['127.0.0.1:47815', 'localhost:47815', '100.107.217.75:47816', 'desktop-qtpsho0.tail5cc1f8.ts.net:47816', 'DESKTOP-QTPSHO0:47816'])
    assert.ok(allowedHost(h, 'DESKTOP-QTPSHO0'), h)
  for (const h of ['evil.com', '192.168.0.5:47815', '100.200.1.1', '100.63.0.1', 'ts.net.evil.com', 'other-pc:47816', ''])
    assert.ok(!allowedHost(h, 'DESKTOP-QTPSHO0'), h)
})

test('the board address setting is read with its token, and event streams are split into states', async () => {
  const { parseRemote, parseEvents } = await import('./remote')
  const r = parseRemote(' http://desktop-qtpsho0.tail5cc1f8.ts.net:47816/?t=0123456789abcdef0123 ')
  assert.deepEqual(r, {
    origin: 'http://desktop-qtpsho0.tail5cc1f8.ts.net:47816',
    token: '0123456789abcdef0123',
    url: 'http://desktop-qtpsho0.tail5cc1f8.ts.net:47816/?t=0123456789abcdef0123'
  })
  for (const bad of ['', '   ', 'desktop-qtpsho0:47816', 'http://pc:47816/', 'http://pc:47816/?t=short', 'file:///c:/x?t=0123456789abcdef0123', 42, null])
    assert.equal(parseRemote(bad), null, String(bad))
  const s1 = { entries: [{ id: 'a' }], filter: {} }
  const { states, rest } = parseEvents(`: ping\n\nevent: state\ndata: ${JSON.stringify(s1)}\n\nevent: state\r\ndata: {"entr`)
  assert.equal(states.length, 1)
  assert.equal(states[0].entries[0].id, 'a')
  assert.equal(rest, 'event: state\ndata: {"entr')
})

test('with the board address set, the list, filter and actions follow the other computer, and local chats are not collected', async () => {
  const { startBoard } = await import('./board')
  const now = 60 * 60_000
  const mk = (id: string, tag: Entry['tag'], read = false): Entry => ({ id, tag, preview: id, workspace: '[Agent] Shop', chat: 'C', at: now - 1000, read, sessionId: SID })
  let office = { entries: [mk('o1', 'confirm'), mk('o2', 'report')], filter: { confirm: true, scheduled: true, report: true, ai: false, none: true } }
  const calls: string[] = []
  const officeBoard = await startBoard(
    'officetoken0123456789',
    {
      state: async () => office,
      setFilter: async (f: any) => {
        calls.push(`filter ${f.report}`)
        office = { ...office, filter: f }
        officeBoard.push(office)
      },
      open: async (id) => (calls.push(`open ${id}`), { opened: true }),
      message: async (id) => ({ ok: true, text: `전문 ${id}` }),
      reply: async (id, text) => (calls.push(`reply ${id} ${text}`), { ok: true }),
      markRead: async (ids) => {
        calls.push(`read ${ids.join(',')}`)
        office = { ...office, entries: office.entries.map((e) => (ids.includes(e.id) ? { ...e, read: true } : e)) }
        officeBoard.push(office)
      },
      remove: async (ids) => {
        calls.push(`remove ${ids.join(',')}`)
        office = { ...office, entries: office.entries.filter((e) => !ids.includes(e.id)) }
        officeBoard.push(office)
      },
      where: async (id) =>
        id === 't1'
          ? { ok: true, terminalId: 'term_1', worktreeId: 'repo2::C:/run', tabId: 'tab-t', leafId: 'leaf-1' }
          : { ok: true, sessionId: SID, worktreeId: 'repo1::C:/ws', tabId: `structured-agent-session-${SID}` }
    },
    0
  )
  const shownHere: unknown[] = []
  setRemoteOpening(null, async (place) => (shownHere.push(place), { ok: true }))
  const url = officeBoard.url
  setReader(async () => reply('[확인요청] 이 컴퓨터의 채팅'))
  const host = mockHost({
    settings: { remoteBoard: url },
    capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own']
  })
  const worker = await mountWorker(main, { host })
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await wait(20)
    assert.ok(ok())
  }
  const feed = () => (host.data().storage.feed as any[] | undefined) ?? []
  await until(() => feed().length === 2)
  assert.deepEqual(feed().map((e) => e.id), ['o1', 'o2'])

  // A chat that finishes on this computer is not collected meanwhile.
  await worker.emit('agent.status.changed', done(10))
  await main.whenIdle()
  assert.deepEqual(feed().map((e) => e.id), ['o1', 'o2'])

  // Read, delete, full answer and reply go to the other computer.
  const read: any = await worker.request('feed.markRead', { ids: ['o1'] })
  assert.equal(read.entries.find((e: Entry) => e.id === 'o1').read, true)
  const m: any = await worker.request('feed.message', { id: 'o2' })
  assert.equal(m.text, '전문 o2')
  const rp: any = await worker.request('feed.reply', { id: 'o2', text: '네' })
  assert.equal(rp.ok, true)
  // Opening shows the chat in this computer's window, at the place the other computer gives,
  // and leaves the other computer's screen alone.
  const op: any = await worker.request('feed.open', { id: 'o2' })
  assert.equal(op.opened, true)
  assert.deepEqual(shownHere, [{ worktreeId: 'repo1::C:/ws', tabId: `structured-agent-session-${SID}` }])
  await worker.request('feed.remove', { ids: ['o2'] })
  await until(() => feed().length === 1)
  // A scheduled run's terminal tab opens the same way, at its pane.
  office = { ...office, entries: [...office.entries, { ...mk('t1', 'scheduled'), sessionId: undefined, terminalId: 'term_1', scheduled: true }] }
  officeBoard.push(office)
  await until(() => feed().length === 2)
  const ot: any = await worker.request('feed.open', { id: 't1' })
  assert.equal(ot.opened, true)
  assert.deepEqual(shownHere[1], { worktreeId: 'repo2::C:/run', tabId: 'tab-t', leafId: 'leaf-1' })

  // The filter goes both ways without bouncing.
  // (as the panel or this computer's own big window would change it)
  const local = new URL((await main.boardUrl())!)
  await fetch(`${local.origin}/api/filter?t=${local.searchParams.get('t')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ filter: { confirm: true, scheduled: true, report: false, ai: false, none: true } })
  })
  await until(() => calls.includes('filter false'))
  office = { ...office, filter: { ...office.filter, ai: true } }
  officeBoard.push(office)
  await until(() => (host.data().storage.filter as any)?.ai === true)
  assert.deepEqual(calls.filter((c) => c.startsWith('filter')), ['filter false'])
  assert.deepEqual(calls.filter((c) => !c.startsWith('filter')), ['read o1', 'reply o2 네', 'read o2', 'remove o2', 'read t1'])

  // The big window is this computer's own, showing the copied list.
  launched.length = 0
  await worker.request('board.open')
  assert.deepEqual(launched, [await main.boardUrl()])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
  await officeBoard.close()
  setRemoteOpening(null, null)
  setReader(null)
})

test('a chat tab is named by the pane key before its last colon, and the board tells where a chat is', async () => {
  assert.equal(tabIdOf(`structured-agent-session-${SID}:0c127944`), `structured-agent-session-${SID}`)
  assert.equal(tabIdOf(undefined), undefined)
  setReader(async () => reply('[보고] 끝'))
  setRemoteOpening(async (sid) => (sid === SID ? { worktreeId: 'repo1::C:/ws', tabId: 'tab-9' } : null), null)
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', done(10))
  await main.whenIdle()
  const id = (host.data().storage.feed as any[])[0].id
  const local = new URL((await main.boardUrl())!)
  const where = await (await fetch(`${local.origin}/api/where?t=${local.searchParams.get('t')}&id=${id}`)).json()
  assert.deepEqual(where, { ok: true, sessionId: SID, worktreeId: 'repo1::C:/ws', tabId: 'tab-9' })
  // A terminal (a scheduled run's tab) is found by its handle, down to its pane.
  setTerminalLocator(async (t) => (t === 'term_7' ? { worktreeId: 'repo1::C:/ws', tabId: 'tab-t', leafId: 'leaf-7' } : null))
  setReader(async () => ({ workspace: '[Agent] 지원사업', chat: '터미널', text: '[보고] 터미널 끝', state: 'done' }))
  await worker.emit('agent.status.changed', { workspaceId: 'wt', paneKey: 'term-pane-7', terminalId: 'term_7', title: '터미널', state: 'done', receivedAt: 5000 })
  await main.whenIdle()
  const tid = (host.data().storage.feed as any[]).find((e) => e.terminalId === 'term_7').id
  const tw = await (await fetch(`${local.origin}/api/where?t=${local.searchParams.get('t')}&id=${tid}`)).json()
  assert.deepEqual(tw, { ok: true, terminalId: 'term_7', worktreeId: 'repo1::C:/ws', tabId: 'tab-t', leafId: 'leaf-7' })
  await worker.deactivate()
  setTerminalLocator(null)
  setRemoteOpening(null, null)
  setReader(null)
})

test('versions compare by number, and the raw manifest of a GitHub install is found', () => {
  assert.equal(compareVersions('0.2.10', '0.2.9'), 1)
  assert.equal(compareVersions('0.2.2', '0.2.2'), 0)
  assert.equal(compareVersions('0.2', '0.2.1'), -1)
  assert.equal(manifestUrlOf('https://github.com/ajh322/orca-activity-filter'), 'https://raw.githubusercontent.com/ajh322/orca-activity-filter/HEAD/orca-plugin.json')
  assert.equal(manifestUrlOf('https://github.com/ajh322/orca-activity-filter.git'), 'https://raw.githubusercontent.com/ajh322/orca-activity-filter/HEAD/orca-plugin.json')
  assert.equal(manifestUrlOf('https://gitlab.com/a/b'), null)
})

test('a newer version is offered in the panel; one that asks for new access waits for the approve press', async () => {
  const runs: (string | undefined)[] = []
  setUpdater({
    check: async () => ({ key: 'ajh322.activity-filter', current: '0.2.1', latest: '0.2.2' }),
    run: async (_key, approve) => {
      runs.push(approve)
      return approve ? { ok: true } : { ok: false, error: '승인 필요', approval: { fingerprint: 'ap1-xyz', message: 'Read and change the plugin\'s own settings' } }
    }
  })
  main.setTiming({ updateFirstMs: 0 })
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  for (let i = 0; i < 50 && !host.data().storage.update; i++) await wait(10)
  assert.equal((host.data().storage.update as any).latest, '0.2.2')
  // The automatic try finds that it asks for new access, and leaves it for the approve press.
  for (let i = 0; i < 50 && !(host.data().storage.update as any)?.approval; i++) await wait(10)
  assert.equal((host.data().storage.update as any).approval.fingerprint, 'ap1-xyz')
  assert.deepEqual(runs, [undefined])
  const second: any = await worker.request('update.run', { approve: true })
  assert.equal(second.ok, true)
  assert.deepEqual(runs, [undefined, 'ap1-xyz'])
  assert.equal(host.data().storage.update, undefined)
  await worker.deactivate()
  main.setTiming({ updateFirstMs: 60 * 60_000 })
  setUpdater({ check: async () => null, run: async () => ({ ok: false, error: 'test' }) })
})

test('opening the panel or the big window installs a newer version that needs no new access, at most once a minute', async () => {
  let latest: string | null = '0.2.5'
  const runs: string[] = []
  setUpdater({
    check: async () => (latest ? { key: 'ajh322.activity-filter', current: '0.2.4', latest } : null),
    run: async (key) => (runs.push(key), (latest = null), { ok: true })
  })
  const host = mockHost({ capabilities: ['agent:read', 'storage:own', 'workspace:write', 'settings:own'] })
  const worker = await mountWorker(main, { host })
  assert.deepEqual(await worker.request('update.auto'), { ok: true })
  assert.deepEqual(runs, ['ajh322.activity-filter'])
  assert.equal(host.data().storage.update, undefined)
  // A second opening right after does not ask GitHub again.
  latest = '0.2.6'
  await worker.request('update.auto')
  await worker.request('board.open')
  assert.deepEqual(runs, ['ajh322.activity-filter'])
  await worker.deactivate()
  setUpdater({ check: async () => null, run: async () => ({ ok: false, error: 'test' }) })
})
