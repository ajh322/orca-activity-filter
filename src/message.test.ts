// readMessage over a fake runtime: finds the answer by its preview, checks the fingerprint, and
// returns the question before it.
import { assert, test } from 'orca/testing'
import { needles, readMessage, type Rpc } from './message'
import { fingerprint } from './tags'

const SID = '1d3ec71d-7d01-4456-9b2b-c8cef0d5bead'
type Fake = { itemId: string; sequence: number; observedAt: number; body: any }
const msg = (seq: number, role: string, text: string, at: number, extra: any = {}): Fake => ({
  itemId: `i${seq}`,
  sequence: seq,
  observedAt: at,
  body: { kind: 'message', role, blocks: [{ type: 'text', text }], ...extra }
})

function fakeRpc(items: Fake[]): { rpc: Rpc; calls: string[] } {
  const calls: string[] = []
  const rpc: Rpc = async (method, p: any) => {
    calls.push(method)
    if (method === 'agentSession.find') {
      const hits = items.filter((i) => i.body.blocks?.some((b: any) => String(b.text ?? '').includes(p.query)))
      const index = p.index ?? 0
      const h = hits[index]
      return { totalMatches: hits.length, match: h ? { itemId: h.itemId, sequence: h.sequence, index } : undefined }
    }
    if (method === 'agentSession.item') return { item: items.find((i) => i.itemId === p.itemId) ?? null }
    if (method === 'agentSession.history') {
      if (p.direction === 'tail') return { page: { epoch: 'e1', items: items.slice(-p.limit) } }
      return { page: { epoch: 'e1', items: items.filter((i) => i.sequence < p.cursor.sequence).slice(-p.limit) } }
    }
    throw new Error(`unexpected ${method}`)
  }
  return { rpc, calls }
}

test('needles drop the cut mark and never run across code, bold, a link or a web address', () => {
  assert.deepEqual(needles('가'.repeat(100) + '…'), ['가'.repeat(40)])
  assert.deepEqual(needles('짧은 답'), ['짧은 답'])
  assert.deepEqual(
    needles('요청하신 수정을 마치고 `owner/app-ios-v1`에 로컬 커밋만 했습니다. 최종 커밋은 `886ca3c`이고 push는 하지 않…'),
    ['요청하신 수정을 마치고', '에 로컬 커밋만 했습니다. 최종 커밋은', 'owner/app-ios-v1']
  )
  assert.deepEqual(needles('Orca 저장소에 이슈를 올렸습니다: https://github.com/o/r/issues/1'), ['Orca 저장소에 이슈를 올렸습니다:'])
  // The link target is dropped; pieces shorter than 6 characters are not searched.
  assert.deepEqual(needles('새 **긴급** [안내 문서 묶음](https://example.com/x)를 올렸습니다'), ['안내 문서 묶음', '를 올렸습니다'])
})

test('finds the answer, prefers the fingerprint over time, and returns the question before it', async () => {
  const answer = '[보고] 배포를 끝냈습니다\n\n둘째 줄'
  const items = [
    msg(1, 'user', '배포해 줘', 1000),
    msg(2, 'assistant', '[보고] 배포를 끝냈습니다 (예전 답)', 2000),
    msg(3, 'user', '/compact', 2500, { command: { name: 'compact' } }),
    msg(4, 'user', '다시 배포해 줘', 3000),
    { itemId: 'i5', sequence: 5, observedAt: 3500, body: { kind: 'tool-call', name: 'Bash' } },
    msg(6, 'assistant', answer, 4000),
    msg(7, 'assistant', '[보고] 배포를 끝냈습니다 (나중 답)', 9000)
  ]
  const { rpc } = fakeRpc(items)
  // Time alone would pick item 7 (closer to 8000); the fingerprint picks item 6.
  const r = await readMessage(rpc, { sessionId: SID, preview: '배포를 끝냈습니다', at: 8000, fp: fingerprint(answer) })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.equal(r.text, answer)
  assert.equal(r.prompt, '다시 배포해 줘')
  assert.equal(r.at, 4000)
})

test('without a fingerprint takes the answer closest in time; reports when nothing matches', async () => {
  const items = [msg(1, 'user', '질문', 0), msg(2, 'assistant', '답 A 입니다', 1000), msg(3, 'assistant', '답 A 입니다', 900_000)]
  const { rpc } = fakeRpc(items)
  const r = await readMessage(rpc, { sessionId: SID, preview: '답 A', at: 1500 })
  assert.equal(r.ok && r.at, 1000)
  const none = await readMessage(rpc, { sessionId: SID, preview: '없는 말', at: 0 })
  assert.equal(none.ok, false)
})
