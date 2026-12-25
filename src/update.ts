/**
 * Updating this plugin from its panel. Orca installs it from GitHub (`orca plugin install
 * ajh322/orca-activity-filter`); a newer version there is offered in the panel once a day, and the
 * button runs `orca plugin update` on this computer. An update that asks for new access needs the
 * person's approval: the panel shows what Orca says it grants, and a second press approves it.
 */
import { execFile } from 'node:child_process'
import { resolveCli } from './reader'

export type UpdateInfo = { key: string; current: string; latest: string }
export type UpdateRun =
  | { ok: true; version?: string }
  | { ok: false; error: string; approval?: { fingerprint: string; message: string } }

export type Updater = {
  /** A newer version of this install, or null (up to date, a development folder, not from GitHub). */
  check(): Promise<UpdateInfo | null>
  run(key: string, approve?: string): Promise<UpdateRun>
}

/** -1, 0 or 1, comparing dotted numbers (0.2.10 is after 0.2.9). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0)
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d > 0 ? 1 : -1
  }
  return 0
}

/** The raw manifest of a GitHub repository's default branch, or null for other sources. */
export function manifestUrlOf(repo: string): string | null {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(repo.trim())
  return m ? `https://raw.githubusercontent.com/${m[1]}/${m[2]}/HEAD/orca-plugin.json` : null
}

/** The CLI's whole JSON answer, failures included (they carry the approval fingerprint). */
function cli(args: string[], timeout: number): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(resolveCli(), [...args, '--json'], { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
      try {
        resolve(JSON.parse(stdout))
      } catch (e) {
        reject(err ?? e)
      }
    })
  })
}

const REPO_NAME = 'orca-activity-filter'

export const cliUpdater: Updater = {
  async check() {
    const list = await cli(['plugin', 'list'], 20_000)
    const plugins: any[] = list?.result?.plugins ?? []
    const mine = plugins.find(
      (p) => !p?.isDev && p?.source?.kind === 'git' && String(p?.source?.url ?? '').includes(REPO_NAME)
    )
    if (!mine) return null
    const url = manifestUrlOf(String(mine.source.url))
    if (!url) return null
    const res = await fetch(`${url}?_=${Date.now()}`, { headers: { 'cache-control': 'no-cache' } })
    if (!res.ok) throw new Error(`GitHub가 ${res.status}로 답했습니다`)
    const latest = String((await res.json())?.version ?? '')
    const current = String(mine.version ?? '')
    return latest && compareVersions(latest, current) > 0 ? { key: String(mine.pluginKey), current, latest } : null
  },
  async run(key, approve) {
    const r = await cli(['plugin', 'update', key, ...(approve ? ['--approve', approve] : [])], 180_000).catch(
      (e: unknown) => ({ ok: false, error: { message: String((e as Error)?.message ?? e) } })
    )
    if (r?.ok) return { ok: true, version: r.result?.version ?? r.result?.plugin?.version }
    const fp = r?.error?.data?.approvalFingerprint
    if (typeof fp === 'string' && /^(approval_required|approval_stale)$/.test(String(r?.error?.code))) {
      return { ok: false, error: '새 권한이 필요해 승인을 받아야 합니다', approval: { fingerprint: fp, message: String(r.error.message ?? '') } }
    }
    return { ok: false, error: String(r?.error?.message ?? '업데이트하지 못했습니다') }
  }
}

// On globalThis like the reader: tests swap it out.
const KEY = Symbol.for('activity-filter.updater')
const slot = globalThis as unknown as Record<symbol, Updater | undefined>

export function getUpdater(): Updater {
  return slot[KEY] ?? cliUpdater
}

export function setUpdater(u: Updater | null): void {
  slot[KEY] = u ?? undefined
}
