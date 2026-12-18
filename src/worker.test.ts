// Runs src/worker.ts's activate(orca) over a mock host, with the CLI reader swapped out.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { setReader, type ReadResult } from './reader'
import { setRevealer } from './reveal'
import { MAX_ENTRIES } from './worker'

main.setTiming({ settleMs: 0, retryMs: 0, retries: 1 })
const launched: string[] = []
main.setBoardOptions({ port: 0, launch: (url) => void launched.push(url) })
setRevealer(async () => ({ ok: false, error: 'test' }))
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const SID = '1d3ec71d-7d01-4456-9b2b-c8cef0d5bead'
const pane = `structured-agent-session-${SID}:69abb8f0-ed71-45a9-aee6-0fd95dd38654`

function done(at = 1, paneKey = pane) {
  return { workspaceId: 'wt', workspaceListId: 'repo::C:/ws', paneKey, title: 'Chat', state: 'done' as const, receivedAt: at + 1 }
}

function reply(text: string | null): ReadResult {
  return { sessionId: SID, workspace: '[Agent] Shop', chat: '상세페이지', worktreeId: 'repo::C:/ws', text, state: 'done' }
}

test('tags a confirm answer, stores only a short preview, and notifies once', async () => {
  const long = '[확인요청] ' + '가'.repeat(300) + '\n\n둘째 줄 비밀값 sk-123'
  setReader(async () => reply(long))
  const host = mockHost({ capabilities: ['agent:read', 'notifications:show', 'storage:own', 'workspace:write'] })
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
  assert.equal(host.callsOf('notifications.show').length, 1)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
  setReader(null)
})

test('report, AI and untagged answers never notify', async () => {
  const texts = ['[보고] 끝났습니다', '[AI] 팀장께 회신했습니다', '그냥 답', null]
  let i = 0
  setReader(async () => reply(texts[i++] ?? null))
  const host = mockHost({ capabilities: ['agent:read', 'notifications:show', 'storage:own', 'workspace:write'] })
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

test('ignores working, keeps at most 200, opens the workspace and marks read', async () => {
  let n = 0
  setReader(async () => reply(`[보고] 답 ${n++}`))
  const host = mockHost({ results: { 'workspace.open': { opened: true } }, capabilities: ['agent:read', 'notifications:show', 'storage:own', 'workspace:write'] })
  const worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', { ...done(0), state: 'working' })
  await main.whenIdle()
  assert.equal(host.data().storage.feed, undefined)
  for (let k = 0; k < MAX_ENTRIES + 5; k++) {
    await worker.emit('agent.status.changed', done(k))
    await main.whenIdle()
  }
  const { entries } = await worker.request('feed.get')
  assert.equal(entries.length, MAX_ENTRIES)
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
  const host = mockHost({ capabilities: ['agent:read', 'notifications:show', 'storage:own', 'workspace:write'] })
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
  assert.deepEqual(host.data().storage.filter, { confirm: true, report: false, ai: true, none: true })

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
  const host = mockHost({ capabilities: ['agent:read', 'notifications:show', 'storage:own', 'workspace:write'] })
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
  const host = mockHost({ results: { 'workspace.open': { opened: true } }, capabilities: ['agent:read', 'notifications:show', 'storage:own', 'workspace:write'] })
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
