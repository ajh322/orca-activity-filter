import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { SAMPLE_FEED } from './sample'

test('draws from storage at once, hides AI by default, and marks hidden tags clearly', async () => {
  const opened: string[] = []
  const asked: string[] = []
  const ids: Record<string, string[]> = {}
  const host = mockHost({
    capabilities: ['storage:own'],
    storage: { feed: SAMPLE_FEED as any },
    requests: {
      'feed.open': ({ id }) => (opened.push(id), { opened: true }),
      'feed.markRead': (input: any) => (asked.push('read'), (ids.read = input.ids), { entries: [] }),
      'feed.remove': (input: any) => (asked.push('remove'), ids.remove = (ids.remove ?? []).concat(input.ids), { entries: [] }),
      'board.open': () => (asked.push('board'), { opened: true })
    }
  })
  const view = await mount(panel, { host })
  // No request was needed to draw the list.
  assert.ok(view.find({ text: /상세페이지 시안/ }))
  assert.equal(view.find({ text: /웹 개발 팀장께/ }), null)
  assert.ok(view.find({ role: 'button', text: /^AI 2$/ }))
  assert.ok(view.find({ text: /AI 2건 숨김/ }))

  await view.press({ role: 'button', text: /^AI/ })
  assert.ok(view.find({ text: /웹 개발 팀장께/ }))
  assert.equal((host.data().storage.filter as any).ai, true)
  assert.ok(view.find({ text: /모든 꼬리표 보는 중/ }))

  await view.press({ role: 'button', text: /^확인요청/ })
  assert.equal(view.find({ text: /상세페이지 시안/ }), null)
  assert.ok(view.find({ text: /확인요청 2건 숨김/ }))

  await view.press({ role: 'button', text: /^전체 보기/ })
  assert.ok(view.find({ text: /상세페이지 시안/ }))

  await view.press({ testId: 's1' })
  assert.deepEqual(opened, ['s1'])

  await view.press({ label: '큰 창으로 보기' })
  // Hide AI again: the buttons then touch only the four entries left in view.
  await view.press({ role: 'button', text: /^AI/ })
  await view.press({ label: '보이는 항목 읽음' })
  assert.deepEqual(ids.read, ['s1', 's3', 's5', 's6'])
  await view.press({ label: '보이는 항목 지우기' })
  assert.deepEqual(ids.remove, ['s1', 's3', 's5', 's6'])
  await view.press({ label: '이 항목 지우기' })
  assert.deepEqual(ids.remove.slice(4), ['s1'])
  assert.deepEqual(asked, ['board', 'read', 'remove', 'remove'])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('empty storage shows the empty state', async () => {
  const view = await mount(panel, { host: mockHost({ capabilities: ['storage:own'] }) })
  assert.match(JSON.stringify(view.tree()), /아직 끝난 채팅이 없습니다/)
  await view.unmount()
})

test('a scheduled run is counted under 예약, shows its own tag beside it, and hides with the 예약 chip', async () => {
  const at = Date.now() - 60_000
  const feed = [
    { id: 'r1', tag: 'confirm', scheduled: true, runId: 'run-1', automationId: 'a', runTitle: '월요일 공고 조회 run 1', preview: '다시 로그인해 주세요', workspace: '[Agent] 지원사업', chat: '월요일 공고 조회 run 1', at, read: false, terminalId: 'term_1' },
    { id: 'c1', tag: 'confirm', preview: '시안을 골라 주세요', workspace: '[Agent] 스토어', chat: '상세페이지', at: at - 1000, read: false, sessionId: 'a1' },
    { id: 'b1', tag: 'report', scheduled: true, runId: 'run-9', automationId: 'b', runTitle: '메일 확인 run 9', preview: '새 메일 없음', workspace: '글루티', chat: '', at: at - 2000, read: false, sessionId: 'b1' }
  ]
  const host = mockHost({ capabilities: ['storage:own'], storage: { feed: feed as any } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ role: 'button', text: /^예약 2$/ }))
  // A bot run without a tab name shows the run's name.
  assert.ok(view.find({ text: /글루티 · 메일 확인 run 9/ }))
  assert.ok(view.find({ role: 'button', text: /^확인요청 1$/ }))
  assert.ok(view.find({ text: /다시 로그인해 주세요/ }))
  await view.press({ role: 'button', text: /^예약/ })
  assert.equal(view.find({ text: /다시 로그인해 주세요/ }), null)
  assert.ok(view.find({ text: /시안을 골라 주세요/ }))
  assert.equal((host.data().storage.filter as any).scheduled, false)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
