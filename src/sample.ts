// Example data for checks, tests and screenshots only. Orca never loads it at runtime.
import type { Entry } from './protocol'

const now = Date.now()
const min = 60_000

export const SAMPLE_FEED: Entry[] = [
  { id: 's1', tag: 'confirm', preview: '상세페이지 시안 두 가지를 만들었습니다. 어느 쪽으로 갈지 골라 주세요.', workspace: '[Agent] 스토어', chat: '상세페이지 개편', at: now - 2 * min, read: false, sessionId: 'a1', workspaceId: 'w1' },
  { id: 's2', tag: 'ai', preview: '웹 개발 팀장께 회신했습니다. 스크립트 경로 설명만 고쳤습니다.', workspace: '[Agent] 스토어', chat: '[Agent] 스토어 - Home', at: now - 5 * min, read: false, sessionId: 'a2', workspaceId: 'w1' },
  { id: 's3', tag: 'report', preview: '11월 매출 정리를 끝내고 시트에 올렸습니다.', workspace: '[Agent] 정산', chat: '11월 정산', at: now - 18 * min, read: false, sessionId: 'a3', workspaceId: 'w2' },
  { id: 's4', tag: 'ai', preview: '새 지침을 다 읽었습니다. 검수 상태는 CLAUDE.md에 적었습니다.', workspace: '[Agent] 위키', chat: '[Agent] 위키 - Home', at: now - 40 * min, read: true, sessionId: 'a4', workspaceId: 'w3' },
  { id: 's5', tag: 'none', preview: '제출함', workspace: '[Agent] 스토어', chat: '라이브 사이트 점검', at: now - 65 * min, read: true, sessionId: 'a5', workspaceId: 'w1' },
  { id: 's6', tag: 'confirm', preview: '검색어 20개 후보를 뽑았습니다. 빼야 할 단어가 있는지 봐 주세요.', workspace: '[Agent] 상품 등록', chat: '신제품 등록', at: now - 3 * 60 * min, read: true, sessionId: 'a6', workspaceId: 'w4' }
]
