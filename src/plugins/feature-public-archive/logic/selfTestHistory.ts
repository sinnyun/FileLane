import type { AssetAiSelfTestCase, AssetAiSelfTestReport } from '@shared/protocol';

export const SELF_TEST_HISTORY_KEY = 'filelane.asset-ai-self-test.v1';
const LIMIT = 8;
const CASE_LIMIT = 100;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const bounded = (v: unknown, length = 4000): string | null => typeof v === 'string' ? v.slice(0, length) : null;
const millis = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

// Retain only the versioned protocol fields. Never persist command requests, configuration,
// API keys, arbitrary extra fields or entries from the currently open library.
export function sanitizeSelfTestReport(v: unknown): AssetAiSelfTestReport | null {
  if (!record(v) || !['baseline', 'model'].includes(String(v.mode)) || !Array.isArray(v.cases) || !v.cases.length || v.cases.length > CASE_LIMIT) return null;
  const suiteVersion = bounded(v.suiteVersion, 100);
  const startedAt = bounded(v.startedAt, 100);
  const elapsedMs = millis(v.elapsedMs);
  if (!suiteVersion || !startedAt || isNaN(Date.parse(startedAt)) || elapsedMs == null) return null;
  const cases: AssetAiSelfTestCase[] = [];
  const ids = new Set<string>();
  for (const row of v.cases) {
    if (!record(row)) return null;
    const id = bounded(row.id, 100), group = bounded(row.group, 100), title = bounded(row.title, 200);
    const elapsed = millis(row.elapsedMs), expected = bounded(row.expected), actual = bounded(row.actual);
    if (!id || ids.has(id) || !group || !title || elapsed == null || expected == null || actual == null || !['pass','fail','skip'].includes(String(row.status))) return null;
    ids.add(id);
    cases.push({id, group, title, status: row.status as AssetAiSelfTestCase['status'], elapsedMs: elapsed, expected, actual, ...(typeof row.detail === 'string' ? {detail: row.detail.slice(0,4000)} : {})});
  }
  const fields: [string, number | string | null][] = [];
  if (record(v.metrics)) for (const [key, val] of Object.entries(v.metrics).slice(0,40)) {
    if (val === null || typeof val === 'number' && Number.isFinite(val)) fields.push([key.slice(0,100), val]);
    else if (typeof val === 'string') fields.push([key.slice(0,100), val.slice(0,400)]);
  }
  const metrics = fields.length ? Object.fromEntries(fields) : undefined;
  return {suiteVersion, mode: v.mode as AssetAiSelfTestReport['mode'], startedAt, elapsedMs, cases, ...(metrics ? {metrics} : {})};
}
export function loadSelfTestHistory(): AssetAiSelfTestReport[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SELF_TEST_HISTORY_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.slice(0, LIMIT).map(sanitizeSelfTestReport).filter((v): v is AssetAiSelfTestReport => !!v) : [];
  } catch { return []; }
}
export function saveSelfTestHistory(report: AssetAiSelfTestReport): AssetAiSelfTestReport[] {
  const clean = sanitizeSelfTestReport(report);
  const old = loadSelfTestHistory();
  if (!clean) return old;
  const next = [clean,...old.filter((r) => r.startedAt !== clean.startedAt || r.mode !== clean.mode || r.suiteVersion !== clean.suiteVersion)].slice(0,LIMIT);
  try { localStorage.setItem(SELF_TEST_HISTORY_KEY, JSON.stringify(next)); } catch { /* storage disabled: current report is still usable */ }
  return next;
}
