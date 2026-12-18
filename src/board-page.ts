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
--confirm:#b45309;--confirm-bg:#fef3c7;--report:#1d4ed8;--report-bg:#dbeafe;--ai:#52525b;--ai-bg:#e4e4e7;--none:#52525b;--none-bg:#e4e4e7;--ok:#15803d;--bad:#b91c1c}
@media (prefers-color-scheme:dark){:root{--bg:#18181b;--fg:#e4e4e7;--muted:#a1a1aa;--line:#33333a;--card:#202024;--hover:#2a2a30;
--confirm:#fbbf24;--confirm-bg:#3b2a07;--report:#93c5fd;--report-bg:#172554;--ai:#d4d4d8;--ai-bg:#3f3f46;--none:#d4d4d8;--none-bg:#3f3f46;--ok:#4ade80;--bad:#f87171}}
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
li{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--line);border-radius:8px;padding:10px 12px;cursor:pointer}
li:hover{background:var(--hover)}
li.unread{border-left-color:var(--report)}
li.unread.t-confirm{border-left-color:var(--confirm)}
.row{display:flex;align-items:center;gap:8px}
.del{border:0;background:transparent;color:var(--muted);font-size:16px;line-height:1;padding:2px 6px;border-radius:4px}
.del:hover{background:var(--confirm-bg);color:var(--bad)}
.badge{font-size:11.5px;font-weight:600;border-radius:4px;padding:1px 7px}
.where{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}
li.unread .where{font-weight:600}
.time{font-size:12px;color:var(--muted);white-space:nowrap}
.preview{margin-top:4px;font-size:13.5px;white-space:pre-wrap;word-break:break-word}
li:not(.unread) .preview,.preview.dim{color:var(--muted)}
.empty{text-align:center;color:var(--muted);padding:48px 0}
.t-confirm .badge,.chip.t-confirm{color:var(--confirm);background:var(--confirm-bg)}
.t-report .badge,.chip.t-report{color:var(--report);background:var(--report-bg)}
.t-ai .badge,.chip.t-ai{color:var(--ai);background:var(--ai-bg)}
.t-none .badge,.chip.t-none{color:var(--none);background:var(--none-bg)}
.chip.on.t-confirm{border-color:var(--confirm)}.chip.on.t-report{border-color:var(--report)}
.chip.on.t-ai{border-color:var(--ai)}.chip.on.t-none{border-color:var(--none)}
</style>
</head>
<body>
<header>
  <div class="top">
    <input type="search" id="q" placeholder="찾기 (워크스페이스·채팅·내용)" aria-label="찾기">
    <span class="conn" id="conn" title="연결 중"></span>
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
  const w = (e.workspace || '').trim(), c = (e.chat || '').trim();
  if (!w || !c) return w || c || '(이름 없음)';
  return c.startsWith(w) ? c : w + ' · ' + c;
}
function showError(msg) { const e = $('err'); e.textContent = msg || ''; e.hidden = !msg; }

function render() {
  const entries = (state && Array.isArray(state.entries)) ? state.entries : [];
  const f = filterOf(state);
  const counts = {}; for (const t of C.tags) counts[t] = 0;
  for (const e of entries) if (counts[e.tag] !== undefined) counts[e.tag]++;
  const unread = entries.filter((e) => !e.read && f[e.tag]).length;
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
  const byTag = entries.filter((e) => f[e.tag]);
  const shown = q ? byTag.filter((e) => (e.workspace + ' ' + e.chat + ' ' + e.preview).toLowerCase().includes(q)) : byTag;
  visibleIds = shown.map((e) => e.id);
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
  sum.append(el('b', '', '보는 중 ' + shown.length + '건' + (unread ? ' · 안 읽음 ' + unread : '')));
  sum.append(document.createTextNode(hiddenTags.length
    ? ' · 숨김: ' + hiddenTags.map((t) => C.labels[t]).join(', ') + ' (' + hiddenCount + '건)'
    : ' · 숨긴 꼬리표 없음'));
  }

  const list = $('list'); list.textContent = '';
  for (const e of shown) {
    const li = el('li', 't-' + e.tag + (e.read ? '' : ' unread'));
    const row = el('div', 'row');
    row.append(el('span', 'badge', C.labels[e.tag] || e.tag));
    row.append(el('span', 'where', whereOf(e)));
    row.append(el('span', 'time', ago(e.at)));
    const del = el('button', 'del', '×');
    del.title = '이 항목 지우기';
    del.setAttribute('aria-label', '이 항목 지우기');
    del.onclick = (ev) => { ev.stopPropagation(); removeIds([e.id]); };
    row.append(del);
    li.append(row, el('div', 'preview' + (e.unreadable ? ' dim' : ''), e.preview || '(첫 줄이 비어 있음)'));
    li.title = '누르면 Orca에서 이 채팅을 엽니다';
    li.onclick = () => openEntry(e.id);
    list.append(li);
  }
  const empty = $('empty');
  empty.hidden = shown.length > 0 || state === null;
  empty.textContent = entries.length === 0 ? '아직 끝난 채팅이 없습니다. 채팅이 끝나면 여기에 쌓입니다.'
    : q ? '찾는 말이 들어간 채팅이 없습니다.' : '이 필터에 맞는 채팅이 없습니다. 위에서 숨긴 꼬리표를 켜 보세요.';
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
function openEntry(id) {
  if (state) apply(Object.assign({}, state, { entries: state.entries.map((e) => e.id === id ? Object.assign({}, e, { read: true }) : e) }));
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
setInterval(render, 60000);
</script>
</body>
</html>`
}
