import { assert, test } from 'orca/testing'
import { cut, parseTag, sessionIdFromPaneKey } from './tags'

test('parses tags on the first non-empty line', () => {
  assert.deepEqual(parseTag('\n[확인요청] 골라 주세요\n다음'), { tag: 'confirm', rest: '골라 주세요' })
  assert.equal(parseTag('**[보고]** 끝').tag, 'report')
  assert.equal(parseTag('[AI] 회신').tag, 'ai')
  assert.equal(parseTag('본문 [확인요청]').tag, 'none')
  assert.equal(parseTag('').tag, 'none')
})

test('cuts long previews', () => {
  assert.equal(cut('a'.repeat(150)).length, 101)
  assert.equal(cut('짧음'), '짧음')
})

test('reads the session id from a chat pane key', () => {
  assert.equal(
    sessionIdFromPaneKey('structured-agent-session-1d3ec71d-7d01-4456-9b2b-c8cef0d5bead:69ab'),
    '1d3ec71d-7d01-4456-9b2b-c8cef0d5bead'
  )
  assert.equal(sessionIdFromPaneKey('tab-1:pane-1'), undefined)
})
