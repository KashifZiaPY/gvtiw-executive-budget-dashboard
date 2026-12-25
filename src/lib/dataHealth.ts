// Truthful data-source status. Metadata only: no figures or personal data.
import { isGuestSession } from './appsScriptApi';
export type DataSourceState = 'live' | 'stale' | 'failed' | 'seed';
export interface DataSourceHealth {
  id: string; label: string; required: boolean; state: DataSourceState;
  lastSuccessAt: string | null; lastAttemptAt: string | null;
  rowCount: number | null; message: string;
  // Shadow proof lives apart from message: each sync rewrites
  // message to plain "Live" and must not erase the check. (Builds
  // B and C retired the core and TFC shadows.)
  // Counts/classes only, never figures. The health key keeps its
  // gvtiw_live_ prefix, so Lock still clears it with the other caches.
  shadowDetail: string | null; shadowCheckedAt: string | null;
  // Switched (private) sources show route + measured cycle time instead
  // of a shadow verdict. Counts and times only, never figures.
  routeDetail: string | null; routeCheckedAt: string | null;
  // This page session only, recomputed on every read: persisted health
  // from a previous session must not claim live before this session's
  // first success, and an optional source nobody opened yet must not
  // raise a banner for a stale state from yesterday.
  attemptedThisSession: boolean;
  // Transient presentation facts (sync UX, 2026-12-16), recomputed on
  // every read and never persisted: a failure recorded this session
  // (so it stays loud through its retry) and a background read in
  // flight right now. The recorded state above is unchanged by them.
  problemThisSession: boolean;
  refreshing: boolean;
}
const DEFS = [
  ['dashboard', 'Dashboard summary', true], ['head-openings', 'Head openings', true],
  ['ns-heads', 'NS head budgets', true], ['aaa-heads', 'AAA head budgets', true],
  ['vouchers', 'Vouchers', true], ['cashbook-NS', 'NS CashBook', true],
  ['cashbook-PF', 'PF CashBook', true], ['cashbook-FC', 'FC CashBook', true],
  ['cashbook-SEC', 'SEC CashBook', true], ['cashbook-SC', 'SC CashBook', true],
  ['cashbook-AA', 'AAA CashBook', true], ['ns-own', 'NS & OWN', false],
  ['tfc', 'TFC Fee Challans (TFC Cash Book tab)', false], ['payees', 'Payee list', false],
] as const;
const KEY = 'gvtiw_live_data_health_v1';
export const DATA_HEALTH_EVENT = 'gvtiw_data_health_updated';
type Saved = Record<string, Partial<DataSourceHealth>>;
const sessionSuccess = new Set<string>();
const sessionAttempt = new Set<string>();
// Sources whose background read is in flight right now (load fix: the
// private heads). This page session only, never persisted: while a
// source is here it cannot claim live, however good its last read was,
// because the figures on screen predate the read still landing.
const sessionRefreshing = new Set<string>();
const sessionProblems = new Set<string>();
// Dashboard cycles in flight, by token: Sync Now can preempt a silent
// cycle and Lock/relogin can overlap an old cycle's finally, so an old
// end must never clear the new session's sync. Token -> startedAt (ms).
const syncCycles = new Map<number, number>();
let syncCycleSeq = 0;
/** A required source whose last good read is older than this, with
 *  nothing fetching, is genuinely old (hidden tab / sleep / paused).
 *  Routine worst case is one 3-minute poll interval plus the cycle
 *  itself, and that window is in flight anyway; a whole missed or
 *  failed cycle crosses this line and warns, as it should. */
export const SYNC_OLD_MS = 5 * 60 * 1000;
/** A dashboard cycle still in flight after this is hung, not syncing
 *  (the private reads themselves time out at 120 s). */
export const SYNC_HUNG_MS = 45 * 1000;
export function beginDataSync(): number {
  const id = ++syncCycleSeq; syncCycles.set(id, Date.now()); healthEvent(); return id;
}
export function endDataSync(id: number): void { if (syncCycles.delete(id)) healthEvent(); }
/** Lock is a session boundary here too: the next login starts with no
 *  success or attempt claimed from the previous one, so an optional
 *  source nobody opened yet cannot raise a banner. */
export function resetDataHealthSession(): void { sessionSuccess.clear(); sessionAttempt.clear(); sessionRefreshing.clear(); sessionProblems.clear(); syncCycles.clear(); }
function saved(): Saved { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } }
function persist(all: DataSourceHealth[]) {
  // Transient session facts are recomputed on read, never persisted.
  try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(all.map((s) => { const { attemptedThisSession, problemThisSession, refreshing, ...kept } = s; return [s.id, kept]; })))); } catch {}
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(DATA_HEALTH_EVENT));
}
function healthBase(): DataSourceHealth[] {
  const old = saved();
  return DEFS.map(([id, label, required]) => {
    const source = {
      id, label, required, state: 'seed', lastSuccessAt: null, lastAttemptAt: null,
      rowCount: null, message: required ? 'Not checked yet' : 'Not opened yet',
      shadowDetail: null, shadowCheckedAt: null, routeDetail: null, routeCheckedAt: null, ...old[id],
    } as DataSourceHealth;
    source.attemptedThisSession = sessionAttempt.has(id);
    source.problemThisSession = sessionProblems.has(id);
    source.refreshing = sessionRefreshing.has(id);
    if (source.state === 'live' && !sessionSuccess.has(id)) {
      source.state = 'stale';
      source.message = 'Last good data — not refreshed yet this session';
    }
    source.label = label;
    if (id === 'tfc' && isGuestSession()) {
      // Build C guest deny: TFC is admin-only, so a guest session
      // sees no TFC counts, times or route detail and no alarm —
      // however the persisted record was left by an admin session.
      source.state = 'seed'; source.lastSuccessAt = null; source.lastAttemptAt = null;
      source.rowCount = null; source.shadowDetail = null; source.shadowCheckedAt = null;
      source.routeDetail = null; source.routeCheckedAt = null;
      source.attemptedThisSession = false; source.problemThisSession = false; source.refreshing = false;
      source.message = 'Admin only — not loaded for guest';
      return source;
    }
    // TFC is the BOP_TFC_RAW sheet tab, never portal-live; an unattempted
    // load is not seed data in use, and a good load is LOADED, not live.
    if (id === 'tfc' && !source.lastAttemptAt) source.message = 'BOP_TFC_RAW sheet tab — not portal-live; not loaded yet';
    if (id === 'tfc' && source.state === 'live') source.message = 'Loaded from BOP_TFC_RAW sheet tab (not portal-live)';
    return source;
  });
}
export function getDataHealth(): DataSourceHealth[] {
  return healthBase().map((s) => {
    if (!sessionRefreshing.has(s.id)) return s;
    // A read in flight is not live yet: last-good is demoted to stale
    // (a never-loaded source keeps its seed/failed state), with the
    // refreshing reason stated. Transient only — update() below
    // persists healthBase(), so this demotion can never be written
    // over the source's real recorded state by another source's sync.
    return { ...s, state: s.state === 'live' ? 'stale' as const : s.state,
      message: s.lastSuccessAt ? 'Refreshing — last good data shown until this read lands' : 'Refreshing — not loaded yet this session' };
  });
}
function healthEvent() { if (typeof window !== 'undefined') window.dispatchEvent(new Event(DATA_HEALTH_EVENT)); }
/** Mark sources whose background read just started (see above). */
export function markDataRefreshing(ids: string[]): void {
  ids.forEach((id) => { sessionRefreshing.add(id); sessionAttempt.add(id); }); healthEvent();
}
/** The read landed and was applied (or failed and recorded its own
 *  problem): the recorded state speaks for itself again. */
export function clearDataRefreshing(ids: string[]): void {
  let changed = false;
  ids.forEach((id) => { if (sessionRefreshing.delete(id)) changed = true; });
  if (changed) healthEvent();
}
function update(id: string, patch: Partial<DataSourceHealth>) {
  const all = healthBase().map((s) => s.id === id ? { ...s, ...patch } : s); persist(all);
}
export function recordDataSuccess(id: string, rowCount: number | null = null, readAtMs?: number) {
  sessionSuccess.add(id); sessionAttempt.add(id); sessionProblems.delete(id);
  const now = new Date().toISOString();
  // A memo hit records the actual private read time, never "now":
  // last-good time stays honest however often the memo is reused.
  const successAt = readAtMs ? new Date(readAtMs).toISOString() : now;
  update(id, { state: 'live', lastSuccessAt: successAt, lastAttemptAt: now, rowCount, message: id === 'tfc' ? 'Loaded from BOP_TFC_RAW sheet tab (not portal-live)' : 'Live' });
}
export function recordDataDetail(id: string, detail: string) {
  // Separate shadow field only: state/message/warnings are untouched, so a
  // shadow mismatch or failure can never raise a staff data warning, and a
  // later sync success or problem cannot erase the check.
  update(id, { shadowDetail: detail, shadowCheckedAt: new Date().toISOString() });
}
export function recordDataRoute(id: string, detail: string) {
  // Route field only, like the shadow field: state/message/warnings are
  // the caller's success/problem record. A switched source's shadow is
  // retired, so its old verdict never sits beside the live route.
  update(id, { routeDetail: detail, routeCheckedAt: new Date().toISOString(), shadowDetail: null, shadowCheckedAt: null });
}
export function recordDataProblem(id: string, opts: { hasCache?: boolean; seed?: boolean; rowCount?: number | null; error?: unknown } = {}) {
  sessionAttempt.add(id); sessionProblems.add(id);
  const prev = getDataHealth().find((s) => s.id === id);
  const state: DataSourceState = opts.hasCache ? 'stale' : opts.seed ? 'seed' : 'failed';
  const detail = opts.error instanceof Error ? opts.error.message : typeof opts.error === 'string' ? opts.error : '';
  const base = id === 'tfc'
    ? state === 'stale' ? 'Sheet refresh failed — last good tab data kept' : 'Built-in fallback — sheet tab not loaded'
    : state === 'stale' ? 'Refresh failed — last good data kept' : state === 'seed' ? 'Built-in fallback data' : 'Data could not be loaded';
  update(id, { state, lastAttemptAt: new Date().toISOString(), rowCount: opts.rowCount ?? prev?.rowCount ?? null,
    message: detail ? `${base} (${detail.slice(0, 90)})` : base });
}
export function markDataSeed(id: string, rowCount: number | null = null, message = 'Built-in fallback data') {
  update(id, { state: 'seed', rowCount, message });
}
export function overallDataHealth(all = getDataHealth()) {
  const required = all.filter((s) => s.required), bad = required.filter((s) => s.state !== 'live');
  const optionalBad = all.filter((s) => !s.required && s.state !== 'live' && s.attemptedThisSession);
  const successTimes = required.map((s) => s.lastSuccessAt).filter(Boolean) as string[];
  return {
    state: bad.some((s) => s.state === 'failed') ? 'failed' : bad.length ? 'stale' : 'live',
    bad, optionalBad,
    lastSuccessAt: successTimes.length ? successTimes.sort()[0] : null,
    label: bad.some((s) => s.state === 'failed') ? 'Data problem' : bad.length ? 'Some data is not live' : optionalBad.length ? 'Live • optional data not live' : 'Connected & Live',
  } as const;
}

// ---- Sync presentation (2026-12-16) ----------------------------------
// One derived classification for the banner, header chip and sidebar.
// The state machine above is untouched: states, demotions, backoff,
// payload status and entry balances keep their exact meaning. A sync
// in flight is a status, not an alarm. Alarm = it failed, it is
// seed/never live, it has hung, or the data is old with nothing
// fetching. Print/export keep the true state (dataHealthWarning).
export type SyncLevel = 'live' | 'syncing' | 'warning' | 'error';
export interface SyncItem { source: DataSourceHealth; level: SyncLevel; hung: boolean; old: boolean; }
function requiredOld(s: DataSourceHealth, now: number): boolean {
  return s.required && !!s.lastSuccessAt && now - new Date(s.lastSuccessAt).getTime() > SYNC_OLD_MS;
}
export function syncPresentation(all = getDataHealth(), ids?: string[], now = Date.now()) {
  const starts = [...syncCycles.values()];
  const inFlight = starts.length > 0;
  const hung = inFlight && now - Math.min(...starts) > SYNC_HUNG_MS;
  const eligible = all.filter((s) => (!ids || ids.includes(s.id)) && !(s.id === 'tfc' && !s.lastAttemptAt) && (s.required || s.attemptedThisSession || !!ids));
  const items: SyncItem[] = eligible.map((s) => {
    const old = requiredOld(s, now);
    // The dashboard cycle refreshes required sources only, so only a
    // required source can be "merely syncing" because of it.
    const cycling = s.required && inFlight;
    let level: SyncLevel;
    if (s.state === 'failed') level = 'error';
    else if (s.state === 'seed') level = 'warning'; // seed / no first live, even in flight
    else if (s.problemThisSession) level = 'warning'; // a failure stays loud through its retry
    else if (s.state === 'stale' && s.lastSuccessAt && cycling) level = hung ? 'warning' : 'syncing';
    else if (s.state === 'live' && old) level = cycling && !hung ? 'syncing' : 'warning';
    else if (s.state === 'stale') level = 'warning'; // stale with nothing fetching
    else level = 'live';
    return { source: s, level, hung: hung && cycling && level === 'warning' && !s.problemThisSession && s.state !== 'seed' && s.state !== 'failed', old };
  });
  const state: SyncLevel = items.some((i) => i.level === 'error') ? 'error'
    : items.some((i) => i.level === 'warning') ? 'warning'
    : items.some((i) => i.level === 'syncing') ? 'syncing' : 'live';
  return {
    state, items,
    alerts: items.filter((i) => i.level === 'warning' || i.level === 'error'),
    // Never "Connected & Live" unless truly live.
    label: state === 'error' ? 'Data problem' : state === 'warning' ? 'Some data is not live' : state === 'syncing' ? 'Syncing…' : 'Connected & Live',
  } as const;
}
export function dataHealthWarning(ids?: string[], now = Date.now()): string {
  // True state, plus one strengthening: a required source still
  // labelled live but older than SYNC_OLD_MS (hidden tab / sleep)
  // warns on paper too, in flight or not. Screen subtlety never
  // reaches a print or export.
  const all = getDataHealth().filter((s) => (!ids || ids.includes(s.id)) && (s.state !== 'live' || requiredOld(s, now)) && !(s.id === 'tfc' && !s.lastAttemptAt) && (s.required || s.attemptedThisSession || ids));
  if (!all.length) return '';
  return `DATA WARNING — NOT FULLY LIVE: ${all.map((s) => `${s.label}: ${s.state === 'live' ? 'OLD' : s.state.toUpperCase()}${s.lastSuccessAt ? `, last good ${new Date(s.lastSuccessAt).toLocaleString('en-GB')}` : ', no successful live load recorded'}`).join('; ')}`;
}
export function hasCache(...keys: string[]): boolean {
  try { return keys.some((k) => !!localStorage.getItem(k)); } catch { return false; }
}

export function withDataWarning(html: string, ids?: string[]): string {
  const warning = dataHealthWarning(ids); if (!warning) return html;
  const banner = `<div style="border:2px solid #b45309;background:#fffbeb;color:#451a03;padding:8px;margin:8px 0;font:800 12px Arial">${warning}</div>`;
  return /<body[^>]*>/i.test(html) ? html.replace(/<body[^>]*>/i, (m) => m + banner) : banner + html;
}
