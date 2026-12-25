// The board window's page. Plain HTML and script with no libraries; it talks only to src/board.ts.
// It keeps the last list in localStorage, so the window draws at once and then catches up.
import { DEFAULT_FILTER, TAG_LABEL, TAGS } from './protocol'

export function boardPage(token: string): string {
  const config = JSON.stringify({ token, tags: TAGS, labels: TAG_LABEL, defaults: DEFAULT_FILTER })
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>활동 꼬리표</title>
<style>
:root{color-scheme:light dark;--bg:#f7f7f8;--fg:#18181b;--muted:#6b6b74;--line:#e2e2e6;--card:#fff;--hover:#f0f0f3;
--confirm:#b45309;--confirm-bg:#fef3c7;--report:#1d4ed8;--report-bg:#dbeafe;--sched:#6d28d9;--sched-bg:#ede9fe;--ai:#52525b;--ai-bg:#e4e4e7;--none:#52525b;--none-bg:#e4e4e7;--ok:#15803d;--bad:#b91c1c}
@media (prefers-color-scheme:dark){:root{--bg:#18181b;--fg:#e4e4e7;--muted:#a1a1aa;--line:#33333a;--card:#202024;--hover:#2a2a30;
--confirm:#fbbf24;--confirm-bg:#3b2a07;--report:#93c5fd;--report-bg:#172554;--sched:#c4b5fd;--sched-bg:#2e1065;--ai:#d4d4d8;--ai-bg:#3f3f46;--none:#d4d4d8;--none-bg:#3f3f46;--ok:#4ade80;--bad:#f87171}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 "Segoe UI","Malgun Gothic","Apple SD Gothic Neo",sans-serif}
header{position:sticky;top:0;z-index:1;background:var(--bg);border-bottom:1px solid var(--line);padding:10px 12px 8px}
.top{display:flex;align-items:center;gap:6px}
.conn{width:8px;height:8px;border-radius:50%;background:var(--muted);flex:none;margin:0 4px}
.conn.on{background:var(--ok)}.conn.off{background:var(--bad)}
button{font:inherit;cursor:pointer}
.icon{flex:none;width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:6px;padding:0}
.icon svg{width:17px;height:17px}
.icon:hover:not(:disabled){background:var(--hover)}.icon:disabled{opacity:.4;cursor:default}
.icon.warn{background:var(--bad);border-color:var(--bad);color:#fff}
input[type=search]{flex:1;min-width:0;height:32px;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:6px;padding:0 10px;font:inherit;font-size:13px}
.chips{display:flex;flex-wrap:nowrap;gap:6px;margin-top:10px}
.chip{flex:1 1 auto;display:flex;align-items:center;justify-content:center;gap:6px;min-width:0;height:32px;border-radius:999px;padding:0 10px 0 7px;font-size:13px;font-weight:600;border:1.5px solid transparent;white-space:nowrap;font-variant-numeric:tabular-nums}
.chip .name{white-space:nowrap}
.chip .mark{flex:none;width:18px;height:18px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px;border:1.5px solid currentColor}
.chip.on .mark{background:currentColor}.chip.on .mark::after{content:"✓";color:var(--card);font-weight:700}
.chip.off{background:transparent!important;border-style:dashed;border-color:var(--line);color:var(--muted)!important}
.chip.off .name{text-decoration:line-through}
.chip.all{flex:none;border-color:var(--line);background:var(--card);color:var(--fg);padding:0 10px}
.chip.all:disabled{opacity:.4;cursor:default}
.status{margin-top:6px;font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.status b{color:var(--fg);font-weight:600}
.status.warn,.status.warn b{color:var(--bad)}
@media (max-width:590px){.chip .mark{display:none}.chip{padding:0 8px;gap:4px}}
@media (max-width:470px){.chip{font-size:12px;padding:0 6px}}
.where{min-width:0}
main{padding:10px 16px 40px}
.err{background:var(--confirm-bg);color:var(--confirm);border-radius:6px;padding:8px 12px;margin-bottom:10px;font-size:13px}
ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
li{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--line);border-radius:8px;overflow:hidden}
/* Title strip: folds the full question and answer. Body: opens the chat. */
.head{display:flex;align-items:center;gap:8px;padding:7px 6px 7px 12px;background:var(--bg);border-bottom:1px solid var(--line);cursor:pointer}
.head:hover{background:var(--hover)}
.head .chev{flex:none;width:16px;height:16px;color:var(--muted)}
.head:hover .chev{color:var(--fg)}
.body{display:flex;gap:8px;padding:8px 10px 10px 12px;cursor:pointer}
.body .go{flex:none;width:14px;height:14px;margin-top:4px;color:var(--muted);opacity:0}
.body:hover .go{opacity:1}
li:not(.open) .body:hover{background:var(--hover)}
.body .main{flex:1;min-width:0}
li.unread{border-left-color:var(--report)}
li.unread.t-confirm{border-left-color:var(--confirm)}
li.unread.t-scheduled{border-left-color:var(--sched)}
.badge.sub{font-weight:500}
.del{flex:none;width:26px;height:24px;border:0;background:transparent;color:var(--muted);font-size:16px;line-height:1;padding:0;border-radius:5px}
.del:hover{background:var(--confirm-bg);color:var(--bad)}
.badge{font-size:11.5px;font-weight:600;border-radius:4px;padding:1px 7px}
.where{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}
li.unread .where{font-weight:600}
.time{font-size:12px;color:var(--muted);white-space:nowrap}
.preview{font-size:13.5px;white-space:pre-wrap;word-break:break-word}
li:not(.unread) .preview,.preview.dim{color:var(--muted)}
.empty{text-align:center;color:var(--muted);padding:48px 0}
.icon.on{border-color:var(--report);color:var(--report);background:var(--report-bg)}
.count{flex:none;font-size:11.5px;font-weight:600;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:0 7px;font-variant-numeric:tabular-nums}
li.unread .count{color:var(--fg)}
.more{display:flex;align-items:center;gap:6px;padding:5px 10px 6px 12px;border-top:1px dashed var(--line);font-size:12px;color:var(--muted);cursor:pointer}
.more:hover{background:var(--hover);color:var(--fg)}
.more svg{width:14px;height:14px}
li.sub{margin-left:18px}
li.open{border-color:var(--muted)}
.full{user-select:text}
.full textarea,.full .acts button{cursor:auto}
.full .acts button{cursor:pointer}
.full .label{font-size:11.5px;font-weight:600;color:var(--muted);margin:6px 0 3px}
.full .q{font-size:13px;white-space:pre-wrap;word-break:break-word;color:var(--muted);background:var(--bg);border-radius:6px;padding:6px 9px;max-height:9.5em;overflow:auto}
.full .a{font-size:13.5px;white-space:pre-wrap;word-break:break-word;line-height:1.6}
.full .note{font-size:12.5px;color:var(--muted);padding:4px 0}
.full .note.bad{color:var(--bad)}
.full .acts{display:flex;gap:6px;margin-top:10px}
.full .acts button{height:28px;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:6px;padding:0 10px;font-size:12.5px}
.full .acts button:hover{background:var(--hover)}
.full .reply{margin-top:12px}
.full .reply textarea{display:block;width:100%;box-sizing:border-box;min-height:64px;max-height:240px;resize:vertical;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);font:inherit;font-size:13px;padding:7px 9px}
.full .reply textarea:focus{outline:2px solid var(--report);outline-offset:-1px}
.full .reply .acts{align-items:center}
.full .reply .hint{font-size:11.5px;color:var(--muted)}
.full .reply .hint.ok{color:var(--ok)}
.full .reply .hint.bad{color:var(--bad)}
.t-confirm .badge,.chip.t-confirm{color:var(--confirm);background:var(--confirm-bg)}
.t-report .badge,.chip.t-report,.badge.t-report{color:var(--report);background:var(--report-bg)}
.t-scheduled .badge,.chip.t-scheduled{color:var(--sched);background:var(--sched-bg)}
.t-scheduled .badge.t-confirm{color:var(--confirm);background:var(--confirm-bg)}
.t-scheduled .badge.t-report{color:var(--report);background:var(--report-bg)}
.t-ai .badge,.chip.t-ai{color:var(--ai);background:var(--ai-bg)}
.t-none .badge,.chip.t-none{color:var(--none);background:var(--none-bg)}
.chip.on.t-confirm{border-color:var(--confirm)}.chip.on.t-scheduled{border-color:var(--sched)}.chip.on.t-report{border-color:var(--report)}
.chip.on.t-ai{border-color:var(--ai)}.chip.on.t-none{border-color:var(--none)}
</style>
</head>
<body>
<header>
  <div class="top">
    <input type="search" id="q" placeholder="찾기 (워크스페이스·채팅·내용)" aria-label="찾기">
    <span class="conn" id="conn" title="연결 중"></span>
    <button class="icon" id="group" aria-label="같은 채팅 묶기"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="7" rx="1.5"/><path d="M5 14h14M7 18h10"/></svg></button>
    <button class="icon" id="readAll" aria-label="보이는 항목 읽음"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 13l4 4L16 7"/><path d="M12 15l2 2L22 9"/></svg></button>
    <button class="icon" id="clear" aria-label="보이는 항목 지우기"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/><path d="M10 11v5M14 11v5"/></svg></button>
  </div>
  <div class="chips" id="chips" role="group" aria-label="꼬리표 필터"></div>
  <div class="status" id="summary"></div>
</header>
<main>
  <div class="err" id="err" hidden></div>
  <ul id="list"></ul>
  <div class="empty" id="empty" hidden></div>
</main>
<script>
const C = ${config.replace(/</g, '\\u003c')};
const CACHE = 'activity-filter.board.v1';
const $ = (id) => document.getElementById(id);
let state = null;
try { state = JSON.parse(localStorage.getItem(CACHE) || 'null'); } catch {}
let query = '';
let clearArmed = 0;
let visibleIds = [];
// Unfolded entries and the full answers read so far: memory only, never in localStorage.
const opened = new Set();
const full = new Map();
// Reply drafts and their last result, by entry id: memory only.
const drafts = new Map();
const replyState = new Map();
// Grouping by chat (kept between visits) and the groups whose older answers are unfolded (memory only).
const GROUP = 'activity-filter.board.group';
let grouping = true;
try { grouping = localStorage.getItem(GROUP) !== 'off'; } catch {}
const expanded = new Set();

function api(path, body) {
  return fetch(path + '?t=' + encodeURIComponent(C.token), body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  }).then((r) => r.json());
}
function filterOf(s) {
  const f = Object.assign({}, C.defaults);
  if (s && s.filter) for (const t of C.tags) if (typeof s.filter[t] === 'boolean') f[t] = s.filter[t];
  return f;
}
function ago(at) {
  const m = Math.round((Date.now() - at) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return m + '분 전';
  const h = Math.round(m / 60);
  if (h < 24) return h + '시간 전';
  const d = new Date(at);
  return (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
// "[Agent] 팀장 · [Agent] 팀장 - Home" reads as "[Agent] 팀장 - Home".
function whereOf(e) {
  // A bot's scheduled run often has no tab name: the run's name says what it was.
  const w = (e.workspace || '').trim(), c = (e.chat || '').trim() || (e.runTitle || '').trim();
  if (!w || !c) return w || c || '(이름 없음)';
  return c.startsWith(w) ? c : w + ' · ' + c;
}
// 예약 for answers from an Orca automation run, else the answer's own tag.
function cat(e) { return e.scheduled ? 'scheduled' : e.tag; }
// One chat, whatever its name: the session first, then the terminal, then the shown name.
function chatKey(e) {
  return e.sessionId ? 's:' + e.sessionId : e.terminalId ? 't:' + e.terminalId : 'n:' + whereOf(e);
}
function showError(msg) { const e = $('err'); e.textContent = msg || ''; e.hidden = !msg; }

function render() {
  const entries = (state && Array.isArray(state.entries)) ? state.entries : [];
  const f = filterOf(state);
  const counts = {}; for (const t of C.tags) counts[t] = 0;
  for (const e of entries) if (counts[cat(e)] !== undefined) counts[cat(e)]++;
  const unread = entries.filter((e) => !e.read && f[cat(e)]).length;
  document.title = (unread ? '(' + unread + ') ' : '') + '활동 꼬리표';

  const chips = $('chips'); chips.textContent = '';
  for (const t of C.tags) {
    const on = !!f[t];
    const b = el('button', 'chip t-' + t + (on ? ' on' : ' off'));
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', String(on));
    b.title = C.labels[t] + ' ' + counts[t] + '건 · ' + (on ? '보는 중, 누르면 숨깁니다' : '숨김, 누르면 다시 봅니다');
    b.append(el('span', 'mark'), el('span', 'name', C.labels[t]), el('span', '', String(counts[t])));
    b.onclick = () => setFilter(Object.assign({}, f, { [t]: !on }));
    chips.append(b);
  }
  const all = el('button', 'chip all', '전체');
  all.title = '모든 꼬리표 보기';
  all.disabled = C.tags.every((t) => f[t]);
  all.onclick = () => { const n = {}; for (const t of C.tags) n[t] = true; setFilter(n); };
  chips.append(all);

  const q = query.trim().toLowerCase();
  const byTag = entries.filter((e) => f[cat(e)]);
  const shown = q ? byTag.filter((e) => (e.workspace + ' ' + e.chat + ' ' + (e.runTitle || '') + ' ' + e.preview).toLowerCase().includes(q)) : byTag;
  visibleIds = shown.map((e) => e.id);
  // Newest first, so each group's first entry is its latest answer and groups keep that order.
  const groups = [], byKey = new Map();
  for (const e of shown) {
    const k = grouping ? chatKey(e) : e.id;
    let g = byKey.get(k);
    if (!g) { g = { key: k, items: [] }; byKey.set(k, g); groups.push(g); }
    g.items.push(e);
  }
  const gb = $('group');
  gb.classList.toggle('on', grouping);
  gb.setAttribute('aria-pressed', String(grouping));
  gb.title = grouping ? '같은 채팅끼리 묶는 중, 누르면 하나씩 봅니다' : '하나씩 보는 중, 누르면 같은 채팅끼리 묶습니다';
  $('readAll').disabled = !shown.some((e) => !e.read);
  $('readAll').title = '보이는 ' + shown.length + '건만 읽음으로';
  $('clear').disabled = shown.length === 0;
  $('clear').title = '보이는 ' + shown.length + '건만 지우기' + (shown.length < entries.length ? ' (나머지 ' + (entries.length - shown.length) + '건은 남음)' : '');
  const hiddenTags = C.tags.filter((t) => !f[t]);
  const hiddenCount = entries.length - byTag.length;
  const sum = $('summary'); sum.textContent = ''; sum.className = 'status';
  if (clearArmed) {
    sum.className = 'status warn';
    sum.append(el('b', '', '휴지통을 한 번 더 누르면 보이는 ' + shown.length + '건을 지웁니다'));
  } else {
  sum.append(el('b', '', '보는 중 ' + shown.length + '건' + (grouping && groups.length < shown.length ? ' (채팅 ' + groups.length + '개)' : '') + (unread ? ' · 안 읽음 ' + unread : '')));
  sum.append(document.createTextNode(hiddenTags.length
    ? ' · 숨김: ' + hiddenTags.map((t) => C.labels[t]).join(', ') + ' (' + hiddenCount + '건)'
    : ' · 숨긴 꼬리표 없음'));
  }

  // The list is rebuilt on every push: keep the reply box being typed in.
  const act = document.activeElement;
  const keep = act && act.dataset && act.dataset.reply ? { id: act.dataset.reply, a: act.selectionStart, b: act.selectionEnd, top: act.scrollTop } : null;
  const list = $('list'); list.textContent = '';
  const card = (e, opts) => {
    const c = cat(e);
    const li = el('li', 't-' + c + (opts.unread ? ' unread' : '') + (opts.sub ? ' sub' : ''));
    const isOpen = opened.has(e.id);
    const head = el('div', 'head');
    head.title = isOpen ? '누르면 접습니다' : '누르면 질문과 답 전문을 펼칩니다';
    head.setAttribute('role', 'button');
    head.setAttribute('aria-expanded', String(isOpen));
    head.append(el('span', 'badge', C.labels[c] || c));
    // A scheduled run's own 확인요청 or 보고 shows beside 예약.
    if (c === 'scheduled' && (e.tag === 'confirm' || e.tag === 'report')) head.append(el('span', 'badge sub t-' + e.tag, C.labels[e.tag]));
    if (c === 'scheduled') head.title = (e.runTitle ? '예약 작업 「' + e.runTitle + '」 · ' : '예약 작업 · ') + head.title;
    head.append(el('span', 'where', whereOf(e)));
    if (opts.count > 1) {
      const n = el('span', 'count', String(opts.count));
      n.title = '이 채팅에서 받은 답 ' + opts.count + '건 (안 읽음 ' + opts.unreadCount + ')';
      head.append(n);
    }
    head.append(el('span', 'time', ago(e.at)));
    head.insertAdjacentHTML('beforeend', isOpen
      ? '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>'
      : '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>');
    // A folded group is one card, so its × clears the whole chat; unfolded, each card clears itself.
    const whole = opts.count > 1 && !expanded.has(opts.key);
    const delLabel = whole ? '이 채팅의 ' + opts.count + '건 모두 지우기' : '이 항목 지우기';
    const del = el('button', 'del', '×');
    del.title = delLabel;
    del.setAttribute('aria-label', delLabel);
    del.onclick = (ev) => { ev.stopPropagation(); removeIds(whole ? opts.ids : [e.id]); };
    head.append(del);
    head.onclick = () => toggle(e.id);
    const body = el('div', 'body');
    body.title = '누르면 Orca에서 이 채팅으로 갑니다';
    const main = el('div', 'main');
    if (isOpen) {
      li.classList.add('open');
      main.append(fullView(e));
    } else {
      main.append(el('div', 'preview' + (e.unreadable ? ' dim' : ''), e.preview || '(첫 줄이 비어 있음)'));
    }
    body.append(main);
    body.insertAdjacentHTML('beforeend', '<svg class="go" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17L17 7"/><path d="M9 7h8v8"/></svg>');
    // Open the chat on a plain click; not while selecting text or using the reply box and buttons.
    body.onclick = (ev) => {
      if (ev.target.closest('button, textarea, a, input')) return;
      if (String(getSelection() || '')) return;
      openEntry(e.id, opts.ids);
    };
    li.append(head, body);
    if (opts.count > 1) {
      const isExp = expanded.has(opts.key);
      const more = el('div', 'more');
      more.setAttribute('role', 'button');
      more.setAttribute('aria-expanded', String(isExp));
      more.insertAdjacentHTML('beforeend', isExp
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>');
      more.append(el('span', '', isExp ? '이전 답 접기' : '같은 채팅의 이전 답 ' + (opts.count - 1) + '건 보기'));
      more.onclick = () => { if (expanded.has(opts.key)) expanded.delete(opts.key); else expanded.add(opts.key); render(); };
      li.append(more);
    }
    return li;
  };
  for (const g of groups) {
    const first = g.items[0], ids = g.items.map((x) => x.id);
    const unreadCount = g.items.filter((x) => !x.read).length;
    list.append(card(first, { key: g.key, count: g.items.length, unread: unreadCount > 0, unreadCount, ids }));
    if (g.items.length > 1 && expanded.has(g.key))
      for (const e of g.items.slice(1)) list.append(card(e, { sub: true, unread: !e.read, ids: [e.id] }));
  }
  if (keep) {
    const box = list.querySelector('textarea[data-reply="' + CSS.escape(keep.id) + '"]');
    if (box) { box.focus({ preventScroll: true }); box.setSelectionRange(keep.a, keep.b); box.scrollTop = keep.top; }
  }
  const empty = $('empty');
  empty.hidden = shown.length > 0 || state === null;
  empty.textContent = entries.length === 0 ? '아직 끝난 채팅이 없습니다. 채팅이 끝나면 여기에 쌓입니다.'
    : q ? '찾는 말이 들어간 채팅이 없습니다.' : '이 필터에 맞는 채팅이 없습니다. 위에서 숨긴 꼬리표를 켜 보세요.';
}

function fullView(e) {
  const box = el('div', 'full');
  const m = full.get(e.id);
  if (!m) box.append(el('div', 'note', '답 전문을 불러오는 중…'));
  else if (!m.ok) box.append(el('div', 'note bad', (m.error || '답 전문을 가져오지 못했습니다') + '. 첫 줄: ' + (e.preview || '')));
  else {
    // A scheduled terminal run has no question to show: its prompt line says where the text came from.
    const fromRun = e.scheduled && e.terminalId;
    if (m.prompt && fromRun) box.append(el('div', 'note', m.prompt));
    else if (m.prompt) box.append(el('div', 'label', '질문'), el('div', 'q', m.prompt));
    box.append(el('div', 'label', fromRun ? '실행 기록' : '답'), el('div', 'a', m.text));
  }
  if (m && m.ok) {
    const acts = el('div', 'acts');
    const copy = el('button', '', '답 복사');
    copy.onclick = () => navigator.clipboard.writeText(m.text).then(() => { copy.textContent = '복사했습니다'; setTimeout(() => { copy.textContent = '답 복사'; }, 1500); }, () => { copy.textContent = '복사하지 못했습니다'; });
    acts.append(copy);
    box.append(acts);
  }
  if (m && e.sessionId && !e.terminalId) box.append(replyView(e));
  return box;
}
// Sent into the chat as Orca's own reply: a quote of this answer, then the text.
function replyView(e) {
  const wrap = el('div', 'reply');
  const st = replyState.get(e.id) || {};
  const ta = el('textarea');
  ta.dataset.reply = e.id;
  ta.placeholder = '이 답에 답장 쓰기 (Ctrl+Enter로 보내기)';
  ta.value = drafts.get(e.id) || '';
  ta.disabled = !!st.sending;
  ta.oninput = () => { drafts.set(e.id, ta.value); if (replyState.has(e.id) && !st.sending) { replyState.delete(e.id); hint.textContent = HINT; hint.className = 'hint'; } };
  ta.onkeydown = (ev) => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); sendReply(e.id); } };
  const acts = el('div', 'acts');
  const send = el('button', '', st.sending ? '보내는 중…' : '답장 보내기');
  send.disabled = !!st.sending;
  send.onclick = () => sendReply(e.id);
  const HINT = '이 답을 인용한 답장으로 채팅에 들어갑니다';
  const hint = el('span', 'hint' + (st.ok ? ' ok' : st.error ? ' bad' : ''), st.ok ? '보냈습니다' : st.error ? st.error : HINT);
  acts.append(send, hint);
  wrap.append(ta, acts);
  return wrap;
}
function sendReply(id) {
  const text = (drafts.get(id) || '').trim();
  if (!text) { replyState.set(id, { error: '보낼 말을 적어 주세요' }); render(); return; }
  if ((replyState.get(id) || {}).sending) return;
  replyState.set(id, { sending: true });
  render();
  api('/api/reply', { id, text })
    .catch(() => ({ ok: false, error: 'Orca와 연결이 끊겼습니다' }))
    .then((r) => {
      if (r && r.ok) { drafts.delete(id); replyState.set(id, { ok: true }); }
      else replyState.set(id, { error: (r && r.error) || '보내지 못했습니다' });
      render();
    });
}
function toggle(id) {
  if (opened.has(id)) { opened.delete(id); render(); return; }
  opened.add(id);
  if (full.has(id) && !full.get(id).ok) full.delete(id);
  render();
  if (full.has(id)) return;
  fetch('/api/message?t=' + encodeURIComponent(C.token) + '&id=' + encodeURIComponent(id))
    .then((r) => r.json())
    .catch(() => ({ ok: false, error: 'Orca와 연결이 끊겼습니다' }))
    .then((m) => {
      full.set(id, m);
      if (full.size > 30) full.delete(full.keys().next().value);
      if (opened.has(id)) render();
    });
}
function apply(next) {
  state = next;
  try { localStorage.setItem(CACHE, JSON.stringify(next)); } catch {}
  render();
}
function setFilter(f) {
  apply(Object.assign({}, state || { entries: [] }, { filter: f }));
  api('/api/filter', { filter: f }).catch(() => showError('필터를 저장하지 못했습니다.'));
}
// Opening a chat reads every answer of it shown in the group.
function openEntry(id, ids) {
  const done = new Set(ids && ids.length ? ids : [id]);
  if (state) apply(Object.assign({}, state, { entries: state.entries.map((e) => done.has(e.id) ? Object.assign({}, e, { read: true }) : e) }));
  if (done.size > 1) api('/api/read', { ids: Array.from(done) }).catch(() => {});
  api('/api/open', { id }).then((r) => showError(r && r.opened ? '' : (r && r.error) || '열지 못했습니다.'))
    .catch(() => showError('Orca와 연결이 끊겼습니다.'));
}
function removeIds(ids) {
  const drop = new Set(ids);
  if (state) apply(Object.assign({}, state, { entries: state.entries.filter((e) => !drop.has(e.id)) }));
  api('/api/remove', { ids }).catch(() => showError('Orca와 연결이 끊겼습니다.'));
}
$('readAll').onclick = () => {
  const ids = visibleIds.slice(), only = new Set(ids);
  if (state) apply(Object.assign({}, state, { entries: state.entries.map((e) => only.has(e.id) ? Object.assign({}, e, { read: true }) : e) }));
  api('/api/read', { ids }).catch(() => showError('Orca와 연결이 끊겼습니다.'));
};
$('clear').onclick = () => {
  const b = $('clear');
  if (!clearArmed || Date.now() - clearArmed > 3000) {
    clearArmed = Date.now(); b.classList.add('warn'); render();
    setTimeout(() => { if (Date.now() - clearArmed >= 2900) { clearArmed = 0; b.classList.remove('warn'); render(); } }, 3000);
    return;
  }
  clearArmed = 0; b.classList.remove('warn');
  removeIds(visibleIds.slice());
};
$('group').onclick = () => {
  grouping = !grouping;
  try { localStorage.setItem(GROUP, grouping ? 'on' : 'off'); } catch {}
  render();
};
$('q').oninput = (ev) => { query = ev.target.value; render(); };

function setConn(on) {
  const c = $('conn'); c.className = 'conn ' + (on ? 'on' : 'off');
  c.title = on ? '실시간으로 받는 중' : '다시 연결 중';
}
function connect() {
  const es = new EventSource('/api/events?t=' + encodeURIComponent(C.token));
  es.addEventListener('state', (m) => { setConn(true); showError(''); apply(JSON.parse(m.data)); });
  es.onerror = () => setConn(false);
}
render();
connect();
// Refreshes "n분 전", but not while text in an unfolded answer is selected.
setInterval(() => { if (!String(getSelection() || '')) render(); }, 60000);
</script>
</body>
</html>`
}
