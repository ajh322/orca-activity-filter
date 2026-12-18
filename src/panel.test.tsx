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
