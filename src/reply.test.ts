// The reply text must match what Orca's own composer sends, or the chat will not draw it as a reply.
import { assert, test } from 'orca/testing'
import { agentLabelOf, replyExcerpt, replyMessage } from './reply'

test('the excerpt drops code fences and leading Markdown marks, like Orca does', () => {
  const text = '## 결과\n\n- 첫째\n> 인용\n```ts\nconst a = 1\n```\n끝'
  assert.equal(replyExcerpt(text), '결과\n\n첫째\n인용\nconst a = 1\n끝')
})

test('the excerpt stops at 500 characters with a cut mark', () => {
  const ex = replyExcerpt('가'.repeat(600))
  assert.equal(Array.from(ex).length, 500)
  assert.ok(ex.endsWith('…'))
  assert.equal(replyExcerpt('가'.repeat(500)), '가'.repeat(500))
})

test('the message is a quote header, the quoted answer, a blank line, then the text', () => {
  assert.equal(
    replyMessage('[보고] 끝냈습니다\n\n둘째 줄', 'Claude', '고마워요\n하나 더'),
    '> Replying to the earlier message from Claude:\n> [보고] 끝냈습니다\n>\n> 둘째 줄\n\n고마워요\n하나 더'
  )
})

test('agent names read the way Orca labels them', () => {
  assert.equal(agentLabelOf('claude'), 'Claude')
  assert.equal(agentLabelOf('antigravity'), 'Antigravity')
  assert.equal(agentLabelOf('newbot'), 'Newbot')
  assert.equal(agentLabelOf(undefined), 'Agent')
})

test('inside a code fence the excerpt keeps lines as they are, as Orca does since PR #77632', () => {
  const text = '```\n  # 주석\n- 목록 아님\n> 인용 아님\n```\n## 제목\n- 항목'
  assert.equal(replyExcerpt(text), '  # 주석\n- 목록 아님\n> 인용 아님\n제목\n항목')
  assert.equal(replyExcerpt('\n\n  ## 바깥\n'), '바깥')
  assert.equal(agentLabelOf('muse'), 'Muse Code')
})
