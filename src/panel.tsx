// Right-sidebar panel: finished chats, filtered by the tag on the first line of their last answer.
import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  IconButton,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Stack,
  Text,
  update
} from 'orca'
import {
  categoryOf,
  DEFAULT_FILTER,
  FEED_KEYS,
  FILTER_KEY,
  filterSummary,
  normalizeFilter,
  TAG_LABEL,
  TAGS,
  type Entry,
  type Filter,
  type Tag
} from './protocol'

/**
 * The feed straight from the plugin's storage, where the worker keeps it. It loads before the
 * first render and stays current when the worker writes, so opening the panel waits for nothing
 * and never has to start the worker. Only the worker writes it.
 */
const feed = FEED_KEYS.map((k) => atom<unknown>(k, [], { persist: 'storage' }))
/** Kept in the plugin's storage, so the choice survives closing the panel and restarting Orca. */
const filter = atom<Filter>(FILTER_KEY, DEFAULT_FILTER, { persist: 'storage' })
const error = atom<string | null>(null)
/** A newer version on GitHub, as the worker found it (worker.ts UPDATE_KEY). */
type UpdateOffer = { current: string; latest: string; approval?: { message: string } }
const updateOffer = atom<UpdateOffer | null>('update', null, { persist: 'storage' })
const updating = atom<string | null>(null)

const TONE: Record<Tag, 'warning' | 'accent' | 'neutral'> = {
  confirm: 'warning',
  scheduled: 'accent',
  report: 'accent',
  ai: 'neutral',
  none: 'neutral'
}

const ICON: Record<Tag, 'bell' | 'calendar' | 'file-text' | 'bot' | 'info'> = {
  confirm: 'bell',
  scheduled: 'calendar',
  report: 'file-text',
  ai: 'bot',
  none: 'info'
}

function entriesOf(v: unknown): Entry[] {
  return Array.isArray(v) ? v.filter((e): e is Entry => !!e && typeof e === 'object' && typeof e.id === 'string') : []
}

function toggle(tag: Tag): void {
  update(filter, (f) => {
    const n = normalizeFilter(f)
    return { ...n, [tag]: !n[tag] }
  })
}

function showAll(): void {
  set(filter, { confirm: true, scheduled: true, report: true, ai: true, none: true })
}

async function open(id: string): Promise<void> {
  const r = await plugin.request('feed.open', { id })
  set(error, r.opened ? null : (r.error ?? '열지 못했습니다'))
}

// The worker writes the result to storage, and `feed` follows it.
// Both act only on what the panel shows now; entries the filter hides stay as they are.
async function markRead(ids: string[]): Promise<void> {
  await plugin.request('feed.markRead', { ids }).catch(showError)
}

async function remove(ids: string[]): Promise<void> {
  await plugin.request('feed.remove', { ids }).catch(showError)
}

async function openBoard(): Promise<void> {
  const r = await plugin.request('board.open').catch((e: unknown) => ({ opened: false, error: String((e as Error)?.message ?? e) }))
  set(error, r.opened ? null : `큰 창을 열지 못했습니다: ${r.error ?? ''}`)
}

async function runUpdate(approve: boolean): Promise<void> {
  set(updating, approve ? '승인하고 업데이트하는 중…' : '업데이트하는 중…')
  set(error, null)
  try {
    const r = (await plugin.request('update.run', { approve })) as { ok: boolean; error?: string; needsApproval?: boolean; version?: string }
    if (r.ok) set(updating, r.version ? `${r.version}으로 업데이트했습니다. 곧 새 버전으로 다시 뜹니다` : '이미 최신입니다')
    else {
      set(updating, null)
      if (!r.needsApproval) set(error, `업데이트하지 못했습니다: ${r.error ?? ''}`)
    }
  } catch (e) {
    set(updating, null)
    showError(e)
  }
}

function renderUpdate(u: UpdateOffer | null, busy: string | null) {
  if (busy) return <Callout tone="accent" icon="download">{busy}</Callout>
  if (!u || !u.latest) return null
  return (
    <Stack gap="xs">
      <Callout tone={u.approval ? 'warning' : 'accent'} icon={u.approval ? 'warning' : 'download'}>
        {u.approval
          ? `새 버전 ${u.latest}은 권한이 늘어 승인이 필요합니다. Orca가 알려 준 내용입니다.\n\n${u.approval.message}`
          : `새 버전 ${u.latest}이 있습니다 (지금 ${u.current}).`}
      </Callout>
      <Row gap="xs">
        {u.approval ? (
          <Button size="xs" variant="solid" tone="warning" icon="check" onPress={() => runUpdate(true)}>
            권한 승인하고 업데이트
          </Button>
        ) : (
          <Button size="xs" variant="solid" icon="download" onPress={() => runUpdate(false)}>
            업데이트
          </Button>
        )}
      </Row>
    </Stack>
  )
}

function showError(e: unknown): void {
  set(error, String((e as Error)?.message ?? e))
}

function renderItem(e: Entry) {
  const w = e.workspace.trim()
  const c = e.chat.trim() || (e.runTitle ?? '').trim()
  // "[Agent] 팀장 · [Agent] 팀장 - Home" reads as "[Agent] 팀장 - Home".
  const where = !w || !c ? w || c || '(이름 없음)' : c.startsWith(w) ? c : `${w} · ${c}`
  const cat = categoryOf(e)
  return (
    <ListItem key={e.id} icon={ICON[cat]} current={!e.read} onPress={() => open(e.id)}>
      <Stack gap="xs">
        <Row gap="xs" justify="between">
          <Row gap="xs">
            <Badge tone={TONE[cat]}>{TAG_LABEL[cat]}</Badge>
            {cat === 'scheduled' && (e.tag === 'confirm' || e.tag === 'report') ? <Badge tone={TONE[e.tag]}>{TAG_LABEL[e.tag]}</Badge> : null}
          </Row>
          <Text size="xs" muted>
            <RelativeTime at={e.at} />
          </Text>
        </Row>
        <Text size="sm" weight={e.read ? 'regular' : 'semibold'} truncate>
          {where}
        </Text>
        <Text size="xs" muted={e.read || e.unreadable}>
          {e.preview || '(첫 줄이 비어 있음)'}
        </Text>
      </Stack>
    </ListItem>
  )
}

/** A clickable row cannot hold another control, so the delete button sits beside it. */
function renderRow(e: Entry) {
  return (
    <Row key={e.id} gap="xs" align="start">
      <List label={e.chat || '채팅'}>{renderItem(e)}</List>
      <IconButton icon="close" label="이 항목 지우기" tooltip="이 항목 지우기" size="sm" variant="ghost" onPress={() => remove([e.id])} />
    </Row>
  )
}

/** Each time the panel opens, the worker looks for a newer version and installs it (worker.ts autoUpdate). */
export function setup(): void {
  void plugin.request('update.auto').catch(() => undefined)
}

export default function Panel() {
  const ids = new Set<string>()
  const list = feed.flatMap((a) => entriesOf(read(a))).filter((e) => !ids.has(e.id) && !!ids.add(e.id))
  const f = normalizeFilter(read(filter))
  const err = read(error)
  const counts: Record<Tag, number> = { confirm: 0, scheduled: 0, report: 0, ai: 0, none: 0 }
  for (const e of list) counts[categoryOf(e)]++
  const shown = list.filter((e) => f[categoryOf(e)])
  const unread = shown.filter((e) => !e.read).length
  const sum = filterSummary(f)
  const hiddenCount = list.length - shown.length

  return (
    <Stack gap="md">
      <Row justify="between">
        <Text weight="semibold">끝난 채팅 {unread > 0 ? `· 안 읽음 ${unread}` : ''}</Text>
        <Row gap="xs">
          <IconButton icon="open-external" label="큰 창으로 보기" tooltip="큰 창으로 보기 (따로 띄운 창)" size="sm" variant="ghost" onPress={openBoard} />
          <IconButton icon="check" label="보이는 항목 읽음" tooltip={`보이는 ${shown.length}건만 읽음으로`} size="sm" variant="ghost" onPress={() => markRead(shown.map((e) => e.id))} disabled={!shown.some((e) => !e.read)} />
          <IconButton icon="delete" label="보이는 항목 지우기" tooltip={hiddenCount ? `보이는 ${shown.length}건만 지우기 (숨긴 ${hiddenCount}건은 남음)` : `보이는 ${shown.length}건 지우기`} size="sm" variant="ghost" onPress={() => remove(shown.map((e) => e.id))} disabled={shown.length === 0} />
        </Row>
      </Row>
      <Stack gap="xs">
        <Row gap="xs" wrap>
          {TAGS.map((t) => (
            <Button
              key={t}
              size="xs"
              icon={f[t] ? 'check' : 'close'}
              variant={f[t] ? 'solid' : 'ghost'}
              tone={f[t] ? TONE[t] : 'neutral'}
              tooltip={f[t] ? `보는 중 · 누르면 ${TAG_LABEL[t]} 숨김` : `숨김 · 누르면 ${TAG_LABEL[t]} 다시 보기`}
              onPress={() => toggle(t)}
            >
              {`${TAG_LABEL[t]} ${counts[t]}`}
            </Button>
          ))}
          {sum.hidden.length > 0 ? (
            <Button size="xs" variant="outline" onPress={showAll}>
              전체 보기
            </Button>
          ) : null}
        </Row>
        <Text size="xs" muted>
          {sum.hidden.length === 0
            ? `모든 꼬리표 보는 중 · ${shown.length}건`
            : `보는 중 ${shown.length}건 · ${sum.hidden.map((t) => TAG_LABEL[t]).join(', ')} ${hiddenCount}건 숨김`}
        </Text>
      </Stack>
      {renderUpdate(read(updateOffer), read(updating))}
      {err ? (
        <Callout tone="danger" icon="error">
          {err}
        </Callout>
      ) : null}
      {shown.length === 0 ? (
        <EmptyState
          icon="filter"
          title={list.length === 0 ? '아직 끝난 채팅이 없습니다' : '이 필터에 맞는 채팅이 없습니다'}
          description={list.length === 0 ? '채팅이 끝나면 여기에 꼬리표별로 쌓입니다.' : '위에서 숨긴 꼬리표를 눌러 다시 켜 보세요.'}
        />
      ) : (
        <Stack gap="xs">{shown.map(renderRow)}</Stack>
      )}
    </Stack>
  )
}
