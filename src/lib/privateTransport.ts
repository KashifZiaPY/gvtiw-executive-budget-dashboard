import { appsScriptPost, getSessionPin } from './appsScriptApi';
import { recordDataRoute } from './dataHealth';

// =============================================================
// Phase 6 private transport (Builds A, B and C).
//
// SOURCE_ROUTE is the one switch table: each of the 13 backend
// sources is 'public' or 'private' in code. There is no
// localStorage or user toggle, so rollback is a redeploy, never a
// hidden state on one browser. Build A switched the three head
// sources and NS & OWN; Build B switches Dashboard, vouchers and
// the six CashBooks together (their shadows retire); Build C
// switches TFC, admin-only (guest deny enforced server-side by
// role + Script Property, never by this client). All 13 private.
//
// Transport only: no calculation, parser, write, print or export
// logic lives here. The adapters below are the shadow-proven
// transforms from privateShadow.ts, unchanged, so each real
// parser receives exactly the shape its public feed produced.
//
// Timing, plainly: the measured fresh heads read took about 7.5 s
// of Apps Script runtime and the serial core bundle 24-36 s, so a
// 20-second poll would run private reads almost continuously and
// burn quota. Build B's approved logic: background auto-sync
// every 3 minutes (parallel workbook-group POSTs, so wall time is
// the slowest group, not the sum), a fresh read immediately after
// a successful save, a fresh check on tab return / screen open
// when the data is older than 60 seconds, and Sync Now / manual
// screen sync always fresh. Between those, a private source is
// memoised for 3 minutes so duplicate and remount callers reuse
// the cycle instead of re-reading Sheets; the scheduled poll
// passes maxAgeMs so its 3-minute tick is a real re-read, never a
// memo hit that would silently stretch the interval to six. Every
// actual read records its wall cycle time, the backend's own
// per-source read time and whether the backend cache answered, in
// Data Health, so a shorter interval can be judged later from
// live measurements instead of promised now.
// =============================================================

export type PrivateSourceId =
  | 'dashboard' | 'head-openings' | 'ns-heads' | 'aaa-heads' | 'vouchers'
  | 'cashbook-NS' | 'cashbook-PF' | 'cashbook-FC' | 'cashbook-SEC'
  | 'cashbook-SC' | 'cashbook-AA' | 'ns-own' | 'tfc';

export const SOURCE_ROUTE: Record<PrivateSourceId, 'public' | 'private'> = {
  dashboard: 'private',
  'head-openings': 'private',
  'ns-heads': 'private',
  'aaa-heads': 'private',
  vouchers: 'private',
  'cashbook-NS': 'private',
  'cashbook-PF': 'private',
  'cashbook-FC': 'private',
  'cashbook-SEC': 'private',
  'cashbook-SC': 'private',
  'cashbook-AA': 'private',
  'ns-own': 'private',
  tfc: 'private',
};

/** The eight core sources Build B switched together. */
export const CORE_SOURCE_IDS: PrivateSourceId[] = [
  'dashboard', 'vouchers', 'cashbook-NS', 'cashbook-PF', 'cashbook-FC',
  'cashbook-SEC', 'cashbook-SC', 'cashbook-AA',
];

/** How long a private source may be reused by routine cycles. */
export const PRIVATE_MEMO_TTL_MS = 180000;
// A failed routine read is not retried by every remount and poll
// cycle: the next routine attempt waits this long (Sync Now, a manual
// sync and the post-save read always bypass it). The app's own poll
// backoff still applies on top.
export const PRIVATE_FAILURE_COOLDOWN_MS = 60000;

// Workbook groups: one readSources POST per group, because the backend
// opens a workbook (and fetches its row metadata) once per request,
// and the groups run in parallel, so a cycle's wall time is roughly
// its slowest group instead of the serial bundle the shadow measured.
// NS & OWN and TFC stay on-open, as today; each its own group.
const GROUPS: PrivateSourceId[][] = [
  ['head-openings', 'ns-heads', 'aaa-heads'],
  ['dashboard', 'vouchers'],
  ['cashbook-NS', 'cashbook-PF', 'cashbook-FC'],
  ['cashbook-SEC', 'cashbook-SC', 'cashbook-AA'],
  ['ns-own'],
  ['tfc'],
];
const groupOf = (id: PrivateSourceId): PrivateSourceId[] =>
  GROUPS.find((g) => g.includes(id)) || [id];
// Proven shadow timeouts: heads 120 s, NS & OWN 90 s (the backend's own
// budget is 100 s checked before each source).
const timeoutOf = (group: PrivateSourceId[]) => (group.includes('ns-own') || group.includes('tfc') ? 90000 : 120000);

export interface PrivateReadOptions {
  // Bypass the memo, the failure cooldown and the backend cache.
  fresh?: boolean;
  // Routine callers only: reuse the memo only while it is younger
  // than this (default the full memo TTL). The 3-minute scheduled
  // poll passes 60 s so its tick re-reads instead of memo-hitting.
  maxAgeMs?: number;
  // Identifies one fresh cycle, so the several callers inside that
  // cycle (openings is asked for twice) share its one fresh read
  // instead of each forcing another. Omit for a stand-alone fresh read.
  cycleId?: number;
}

export type PrivateReadResult =
  | { ok: true; source: any; cycleMs: number; readAt: number; fromMemo: boolean; discarded?: boolean }
  | { ok: false; error: string; cycleMs: number; discarded?: boolean };

interface MemoEntry { source: any; cycleMs: number; readAt: number; freshCycle?: number }
const memo = new Map<PrivateSourceId, MemoEntry>();
const failureUntil = new Map<PrivateSourceId, number>();
// A fresh cycle that already failed a source must not re-read it when a
// later caller in the same cycle asks again (openings is asked twice).
const failureCycle = new Map<PrivateSourceId, number>();
interface InFlight {
  promise: Promise<Map<PrivateSourceId, PrivateReadResult>>;
  fresh: boolean; cycleId?: number; ids: PrivateSourceId[];
}
const inFlight = new Map<string, InFlight>();
let cycleCounter = 0;

/** A new fresh-cycle id for the callers of one Sync Now / save refresh. */
export function newPrivateCycleId(): number { return ++cycleCounter; }

/** Lock leaves no private data in memory either. */
export function resetPrivateTransport(): void {
  memo.clear(); failureUntil.clear(); failureCycle.clear(); inFlight.clear();
}

/** The memoised source, if a routine cycle may still reuse it. */
export function peekPrivateMemo(id: PrivateSourceId): MemoEntry | null {
  const entry = memo.get(id);
  return entry && Date.now() - entry.readAt < PRIVATE_MEMO_TTL_MS ? entry : null;
}

/** A source whose real parser rejected it is never memoised as good. */
export function invalidatePrivateMemo(id: PrivateSourceId): void {
  // A fresh cycle whose read the parser rejected has still had its one
  // read: a later caller in that cycle must not force a second POST.
  const entry = memo.get(id);
  if (entry?.freshCycle !== undefined) failureCycle.set(id, entry.freshCycle);
  memo.delete(id);
  failureUntil.set(id, Date.now() + PRIVATE_FAILURE_COOLDOWN_MS);
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const metaLabel = (meta?: unknown) =>
  meta === 'bulk' ? 'meta bulk' : meta === 'fallback' ? 'meta fallback' : 'meta unknown';
// Backend error codes are fixed classes; anything not code-shaped is
// never stored or shown (the shadow rule, kept).
const errorClass = (source: any) =>
  typeof source?.error === 'string' && /^[A-Z][A-Z_]{0,40}$/.test(source.error)
    ? source.error : 'unavailable';

async function postGroup(
  ids: PrivateSourceId[], fresh: boolean, cycleId: number | undefined,
): Promise<Map<PrivateSourceId, PrivateReadResult>> {
  const results = new Map<PrivateSourceId, PrivateReadResult>();
  const pin = getSessionPin();
  if (!pin) {
    // No session PIN = no private call, ever.
    for (const id of ids) results.set(id, { ok: false, error: 'no session', cycleMs: 0, discarded: true });
    return results;
  }
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutOf(ids));
  try {
    const { json } = await appsScriptPost(
      'readSources', { sources: ids, fresh }, { pin, signal: controller.signal });
    const cycleMs = Date.now() - started;
    if (getSessionPin() !== pin) {
      // Locked or relogged mid-cycle: discard everything, so cleared
      // caches and health are never rewritten by the old session.
      for (const id of ids) results.set(id, { ok: false, error: 'locked', cycleMs, discarded: true });
      return results;
    }
    for (const id of ids) {
      const source = json?.sources?.[id];
      if (json?.success && source?.ok) {
        const readAt = Date.now();
        memo.set(id, { source, cycleMs, readAt, freshCycle: fresh ? cycleId : undefined });
        failureUntil.delete(id); failureCycle.delete(id);
        recordDataRoute(id,
          `private route · cycle ${secs(cycleMs)} (${ids.length} source${ids.length === 1 ? '' : 's'})`
          + (typeof source.durationMs === 'number' ? ` · read ${secs(source.durationMs)}` : '')
          + ` · ${metaLabel(source.meta)} · ${source.cached ? 'backend cache' : 'sheet read'}`
          + ` · ${fresh ? 'fresh' : 'routine'} · memo ${PRIVATE_MEMO_TTL_MS / 60000} min`);
        results.set(id, { ok: true, source, cycleMs, readAt, fromMemo: false });
      } else {
        // Per-source failure: this source alone fails, last-good stays
        // with the caller, and the other sources keep their reads.
        const error = json?.success ? errorClass(source) : 'unavailable';
        failureUntil.set(id, Date.now() + PRIVATE_FAILURE_COOLDOWN_MS);
        if (fresh && cycleId !== undefined) failureCycle.set(id, cycleId);
        recordDataRoute(id, `private route · cycle ${secs(cycleMs)} · ${error} · last good kept`);
        results.set(id, { ok: false, error, cycleMs });
      }
    }
  } catch {
    const cycleMs = Date.now() - started;
    if (getSessionPin() !== pin) {
      for (const id of ids) results.set(id, { ok: false, error: 'locked', cycleMs, discarded: true });
      return results;
    }
    // A whole-POST failure marks only this group's sources.
    const error = controller.signal.aborted ? 'timed out' : 'unavailable';
    for (const id of ids) {
      failureUntil.set(id, Date.now() + PRIVATE_FAILURE_COOLDOWN_MS);
      if (fresh && cycleId !== undefined) failureCycle.set(id, cycleId);
      recordDataRoute(id, `private route · cycle ${secs(cycleMs)} · ${error} · last good kept`);
      results.set(id, { ok: false, error, cycleMs });
    }
  } finally { clearTimeout(timer); }
  return results;
}

/**
 * One private source, de-duplicated: concurrent callers join the one
 * in-flight group POST, routine callers reuse the memo inside its
 * TTL, and a fresh caller that arrives during a routine read waits
 * for it and then reads fresh, so Sync Now and a post-save refresh
 * can never be answered by a read that started before them.
 */
export async function readPrivateSource(
  id: PrivateSourceId, options: PrivateReadOptions = {},
): Promise<PrivateReadResult> {
  const fresh = options.fresh === true;
  const maxAgeMs = Math.min(options.maxAgeMs ?? PRIVATE_MEMO_TTL_MS, PRIVATE_MEMO_TTL_MS);
  const group = groupOf(id);
  const key = group.join(',');
  for (;;) {
    const entry = memo.get(id);
    if (entry && (fresh
      ? options.cycleId !== undefined && entry.freshCycle === options.cycleId
      : Date.now() - entry.readAt < maxAgeMs)) {
      return { ok: true, source: entry.source, cycleMs: entry.cycleMs, readAt: entry.readAt, fromMemo: true };
    }
    if (fresh && options.cycleId !== undefined && failureCycle.get(id) === options.cycleId) {
      return { ok: false, error: 'unavailable', cycleMs: 0 };
    }
    if (!fresh && Date.now() < (failureUntil.get(id) || 0)) {
      return { ok: false, error: 'unavailable', cycleMs: 0 };
    }
    const running = inFlight.get(key);
    if (running) {
      const results = await running.promise;
      // The running read answers this caller only when it read this
      // source and was at least as fresh as asked for: a routine
      // caller joins anything, a fresh caller joins only its own
      // fresh cycle (or a stand-alone fresh read it started with).
      if (results.has(id) && (!fresh || (running.fresh && running.cycleId === options.cycleId))) {
        return results.get(id)!;
      }
      if (results.get(id)?.ok === false && (results.get(id) as any)?.discarded) return results.get(id)!;
      continue; // re-check memo/cooldown, then read what is still missing
    }
    // Read every group source this cycle still needs in one POST: a
    // fresh cycle re-reads the group, a routine cycle only the
    // sources whose memo expired and whose cooldown has passed.
    const ids = group.filter((g) => {
      if (fresh) return !(options.cycleId !== undefined
        && (memo.get(g)?.freshCycle === options.cycleId || failureCycle.get(g) === options.cycleId));
      const e = memo.get(g);
      return g === id || ((!e || Date.now() - e.readAt >= maxAgeMs)
        && Date.now() >= (failureUntil.get(g) || 0));
    });
    const flight: InFlight = { promise: postGroup(ids, fresh, options.cycleId), fresh, cycleId: options.cycleId, ids };
    inFlight.set(key, flight);
    try {
      const results = await flight.promise;
      return results.get(id) || { ok: false, error: 'unavailable', cycleMs: 0 };
    } finally {
      if (inFlight.get(key) === flight) inFlight.delete(key);
    }
  }
}

// -------------------------------------------------------------
// Shadow-proven adapters, unchanged from privateShadow.ts.
// A source without aligned row metadata is refused (null), never
// guessed at: positions must not shift silently.
// -------------------------------------------------------------

export interface PrivateRowMeta { row: number; hidden?: boolean; filtered?: boolean }

/** Head openings: drop hidden/filtered rows, as public gviz omits them. */
export function adaptHeadOpeningsRows(source: any): any[] | null {
  if (!Array.isArray(source?.rows) || !Array.isArray(source?.rowMeta)
    || source.rowMeta.length !== source.rows.length) return null;
  const meta: PrivateRowMeta[] = source.rowMeta;
  return source.rows.filter((_: unknown, i: number) => !meta[i].hidden && !meta[i].filtered);
}

/**
 * Head budgets: the public CSV parser's steps (every field trimmed,
 * all-empty rows dropped), then hidden/filtered dropped, so the
 * positional budget window cannot shift.
 */
export function adaptHeadBudgetGrid(source: any): string[][] | null {
  if (!Array.isArray(source?.grid) || !Array.isArray(source?.rowMeta)
    || source.rowMeta.length !== source.grid.length) return null;
  const all = source.grid.map((r: unknown, i: number) => ({
    row: Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : [],
    meta: source.rowMeta[i] as PrivateRowMeta,
  })).filter((e: any) => e.row.some((c: string) => c !== ''));
  return all.filter((e: any) => !e.meta.hidden && !e.meta.filtered).map((e: any) => e.row);
}

/**
 * NS & OWN: the v3 canonical grid (trimmed, trailing blanks popped,
 * all-empty rows dropped), then hidden/filtered dropped, because its
 * parser is positional.
 */
export function adaptNsOwnGrid(source: any): string[][] | null {
  if (!Array.isArray(source?.grid) || !Array.isArray(source?.rowMeta)
    || source.rowMeta.length !== source.grid.length) return null;
  const canonicalRow = (r: unknown): string[] => {
    const row = Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : [];
    while (row.length && row[row.length - 1] === '') row.pop();
    return row;
  };
  const all = source.grid.map((r: unknown, i: number) => ({
    row: canonicalRow(r), meta: source.rowMeta[i] as PrivateRowMeta,
  })).filter((e: any) => e.row.some((c: string) => c !== ''));
  return all.filter((e: any) => !e.meta.hidden && !e.meta.filtered).map((e: any) => e.row);
}

/** Age of the memoised read for a source, or null if none this session. */
export function privateMemoAgeMs(id: PrivateSourceId): number | null {
  const entry = memo.get(id);
  return entry ? Date.now() - entry.readAt : null;
}

/**
 * Dashboard / vouchers / CashBook receipts: drop hidden/filtered rows,
 * as public gviz omits them, and hand the real parser the same
 * gviz-shaped rows it always consumed. The parsers select by content
 * (valid head code, numeric Sr.#, dated receipt), so the header row
 * the private range includes is skipped exactly as gviz's header
 * inference skipped it. The one intended difference is cheque text
 * gviz dropped from numeric-inferred columns: preserved here, already
 * safeguarded by the AAA random-cheque predicate.
 */
export function adaptVisibleRows(source: any): any[] | null {
  if (!Array.isArray(source?.rows) || !Array.isArray(source?.rowMeta)
    || source.rowMeta.length !== source.rows.length) return null;
  const meta: PrivateRowMeta[] = source.rowMeta;
  return source.rows.filter((_: unknown, i: number) => !meta[i].hidden && !meta[i].filtered);
}

/** Visible data rows (sheet row > 1): the count comparable to the
 *  public gviz row count, whose header inference dropped row 1. */
export function privateVisibleDataRowCount(source: any): number | null {
  if (!Array.isArray(source?.rows) || !Array.isArray(source?.rowMeta)
    || source.rowMeta.length !== source.rows.length) return null;
  return (source.rowMeta as PrivateRowMeta[])
    .filter((m) => m.row > 1 && !m.hidden && !m.filtered).length;
}

// One K3 cell judged by the CashBook parser's own rules (number,
// numeric text, dash or zero; anything else is no opening, exactly as
// the app treated the public cell). Shadow-proven, unchanged.
function k3CellValue(cell: any): number | null {
  if (cell === null || cell === undefined) return null;
  const rawVal = cell.v;
  if (rawVal !== null && rawVal !== undefined && rawVal !== '' && rawVal !== '-') {
    const parsedNum = typeof rawVal === 'number' ? rawVal : parseFloat(String(rawVal).replace(/,/g, '').trim());
    return isNaN(parsedNum) ? null : parsedNum;
  }
  return rawVal === '-' || rawVal === 0 ? 0 : null;
}
function openingLabelSearch(rows: any[]): number | null {
  for (const r of rows) {
    const c = r?.c;
    if (!c || c.length <= 10) continue;
    const jVal = String(c[9]?.v || c[9]?.f || '').toLowerCase();
    if (jVal.includes('opening balance') && c[10]) {
      const v = c[10].v;
      if (typeof v === 'number') return v;
      const p = parseFloat(String(v || '').replace(/,/g, '').trim());
      if (!isNaN(p)) return p;
    }
  }
  return null;
}

/**
 * CashBook opening balance: K3 from the private row whose metadata
 * says sheet row 3, never a guessed gviz index, then the same label
 * search over the public window exactly — the first five visible rows
 * after the header row gviz drops. The AAA accounting-zero K3 (raw 0,
 * displayed as a dash) reads as 0 here, which is the sheet's truth;
 * public gviz showed a dash the old parser could not read.
 */
export function adaptCashbookOpening(source: any): number | null {
  if (!Array.isArray(source?.rows) || !Array.isArray(source?.rowMeta)
    || source.rowMeta.length !== source.rows.length) return null;
  const meta: PrivateRowMeta[] = source.rowMeta;
  const i = meta.findIndex((m) => m?.row === 3);
  const primary = i >= 0 && source.rows[i]?.c?.length > 10 ? k3CellValue(source.rows[i].c[10]) : null;
  if (primary !== null) return primary;
  return openingLabelSearch(source.rows.filter((_: unknown, j: number) =>
    meta[j]?.row > 1 && !meta[j]?.hidden && !meta[j]?.filtered).slice(0, 5));
}
