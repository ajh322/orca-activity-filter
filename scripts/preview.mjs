// Draws an approximate picture of the panel with src/sample.ts, for review before the plugin is
// turned on. Orca's own drawing (`orca plugin shot . --scenario sample`) needs Orca's window
// hidden or minimized; this one only needs Node 22.6+ and Edge or Chrome.
// Usage: node scripts/preview.mjs [out.png]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { SAMPLE_FEED } = await import(pathToFileURL(join(root, 'src', 'sample.ts')).href)
const { DEFAULT_FILTER, TAG_LABEL, TAGS } = await import(pathToFileURL(join(root, 'src', 'protocol.ts')).href)

const out = resolve(process.argv[2] ?? join(root, 'docs', 'panel-preview.png'))
const filter = DEFAULT_FILTER
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const ago = (at) => {
  const m = Math.round((Date.now() - at) / 60000)
  return m < 1 ? '방금' : m < 60 ? `${m}분 전` : `${Math.round(m / 60)}시간 전`
}
const tone = { confirm: 'warning', report: 'accent', ai: 'neutral', none: 'neutral' }
const icon = { confirm: '🔔', report: '📄', ai: '🤖', none: 'ⓘ' }
const counts = Object.fromEntries(TAGS.map((t) => [t, SAMPLE_FEED.filter((e) => e.tag === t).length]))
const unread = SAMPLE_FEED.filter((e) => !e.read).length
const shown = SAMPLE_FEED.filter((e) => filter[e.tag])

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{--bg:#18181b;--fg:#e4e4e7;--muted:#a1a1aa;--border:#3f3f46;--card:#27272a;--accent:#3b82f6;--warning:#f59e0b}
body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.45 "Segoe UI","Malgun Gothic",sans-serif;width:340px}
.head{display:flex;align-items:center;gap:6px;padding:8px 12px;border-bottom:1px solid var(--border);font-weight:600;font-size:12px;color:var(--muted)}
.wrap{padding:12px;display:flex;flex-direction:column;gap:12px}
.row{display:flex;justify-content:space-between;align-items:center}
.icons span{display:inline-block;width:22px;text-align:center;color:var(--muted)}
.chips{display:flex;flex-wrap:wrap;gap:4px}
.chip{border-radius:6px;padding:2px 8px;font-size:11px;border:1px solid var(--border);color:var(--muted)}
.chip.on.warning{background:var(--warning);color:#1c1917;border-color:var(--warning)}
.chip.on.accent{background:var(--accent);color:#fff;border-color:var(--accent)}
.chip.on.neutral{background:#52525b;color:#fff;border-color:#52525b}
.chip.ghost{border-color:transparent}
.item{display:flex;gap:8px;padding:8px;border-radius:6px}
.item.cur{background:var(--card)}
.ic{width:18px;color:var(--muted)}
.body{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.badge{font-size:10px;border-radius:4px;padding:0 6px}
.badge.warning{background:#78350f;color:#fde68a}.badge.accent{background:#1e3a8a;color:#bfdbfe}.badge.neutral{background:#3f3f46;color:#d4d4d8}
.t{font-size:11px;color:var(--muted)}
.name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.name.b{font-weight:600}
.pv{font-size:11px}.pv.m{color:var(--muted)}
</style></head><body>
<div class="head">▽ 활동 꼬리표</div>
<div class="wrap">
<div class="row"><span style="font-weight:600">끝난 채팅 · 안 읽음 ${unread}</span><span class="icons"><span>✓</span><span>🗑</span></span></div>
<div class="chips">${TAGS.map((t) => `<span class="chip ${filter[t] ? 'on ' + tone[t] : ''}">${TAG_LABEL[t]} ${counts[t]}</span>`).join('')}<span class="chip ghost">전체 ${SAMPLE_FEED.length}</span></div>
<div>${shown
  .map(
    (e) => `<div class="item ${e.read ? '' : 'cur'}"><div class="ic">${icon[e.tag]}</div><div class="body">
<div class="row"><span class="badge ${tone[e.tag]}">${TAG_LABEL[e.tag]}</span><span class="t">${ago(e.at)}</span></div>
<div class="name ${e.read ? '' : 'b'}">${esc([e.workspace, e.chat].filter(Boolean).join(' · '))}</div>
<div class="pv ${e.read ? 'm' : ''}">${esc(e.preview)}</div></div></div>`
  )
  .join('')}</div>
<div class="t">필터로 숨긴 항목 ${SAMPLE_FEED.length - shown.length}건</div>
</div></body></html>`

mkdirSync(dirname(out), { recursive: true })
const htmlPath = out.replace(/\.png$/i, '.html')
writeFileSync(htmlPath, html)
const browsers = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
]
const browser = browsers.find((b) => existsSync(b))
if (!browser) throw new Error('Edge or Chrome not found; open ' + htmlPath + ' instead')
execFileSync(browser, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--force-device-scale-factor=2',
  `--screenshot=${out}`,
  '--window-size=340,620',
  pathToFileURL(htmlPath).href
])
console.log(out)
