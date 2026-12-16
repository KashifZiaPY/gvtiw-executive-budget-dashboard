import { appsScriptPost, getSessionPin } from './appsScriptApi';
import { recordDataRoute } from './dataHealth';

// =============================================================
// Phase 6 private transport (Build A).
//
// SOURCE_ROUTE is the one switch table: each of the 13 backend
// sources is 'public' or 'private' in code. There is no
// localStorage or user toggle, so rollback is a redeploy, never a
// hidden state on one browser. Build A switches only the three
// head sources and NS & OWN; Dashboard, vouchers, the six
// CashBooks and TFC stay on their public feeds (and their shadows
// keep running) until Builds B and C.
//
// Transport only: no calculation, parser, write, print or export
// logic lives here. The adapters below are the shadow-proven
// transforms from privateShadow.ts, unchanged, so each real
// parser receives exactly the shape its public feed produced.
//
// Timing, plainly: the measured fresh heads read took about 7.5 s
// of Apps Script runtime. On the 20-second public poll that would
// be roughly 22 minutes of script runtime every hour, for heads
// that move only when a voucher or the sheet itself changes. So
// the public core keeps polling every 20 s, while a private
// source is memoised for 3 minutes (about 2.5 minutes of runtime
// per hour at the measured cost) and re-read sooner only when it
// matters: Sync Now / a manual screen sync, and one background
// fresh read after a successful save. Every actual read records
// its wall cycle time, the backend's own per-source read time and
// whether the backend cache answered, in Data Health, so a
// shorter interval can be judged later from live measurements
// instead of promised now.
// =============================================================

export type PrivateSourceId =
  | 'dashboard' | 'head-openings' | 'ns-heads' | 'aaa-heads' | 'vouchers'
  | 'cashbook-NS' | 'cashbook-PF' | 'cashbook-FC' | 'cashbook-SEC'
  | 'cashbook-SC' | 'cashbook-AA' | 'ns-own' | 'tfc';

export const SOURCE_ROUTE: Record<PrivateSourceId, 'public' | 'private'> = {
  dashboard: 'public',
  'head-openings': 'private',
  'ns-heads': 'private',
  'aaa-heads': 'private',
  vouchers: 'public',
  'cashbook-NS': 'public',
  'cashbook-PF': 'public',
  'cashbook-FC': 'public',
  'cashbook-SEC': 'public',
  'cashbook-SC': 'public',
  'cashbook-AA': 'public',
  'ns-own': 'private',
  tfc: 'public',
};

/** How long a private source may be reused by routine cycles. */
export const PRIVATE_MEMO_TTL_MS = 180000;
// A failed routine read is not retried by every remount and 20-second
// cycle: the next routine attempt waits this long (Sync Now, a manual
// sync and the post-save read always bypass it). The app's own poll
// backoff still applies on top.
export const PRIVATE_FAILURE_COOLDOWN_MS = 60000;

// Workbook groups: one readSources POST per group, because the backend
// opens a workbook (and fetches its row metadata) once per request.
// The heads group runs in parallel with the public core fetches in the
// dashboard cycle; NS & OWN stays on-open, as today. Sources not yet
// switched form their own group when their build comes.
const GROUPS: PrivateSourceId[][] = [['head-openings', 'ns-heads', 'aaa-heads'], ['ns-own']];
const groupOf = (id: PrivateSourceId): PrivateSourceId[] =>
  GROUPS.find((g) => g.includes(id)) || [id];
// Proven shadow timeouts: heads 120 s, NS & OWN 90 s (the backend's own
// budget is 100 s checked before each source).
const timeoutOf = (group: PrivateSourceId[]) => (group.includes('ns-own') ? 90000 : 120000);

export interface PrivateReadOptions {
  // Bypass the memo, the failure cooldown and the backend cache.
  fresh?: boolean;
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
  const group = groupOf(id);
  const key = group.join(',');
  for (;;) {
    const entry = memo.get(id);
    if (entry && (fresh
      ? options.cycleId !== undefined && entry.freshCycle === options.cycleId
      : Date.now() - entry.readAt < PRIVATE_MEMO_TTL_MS)) {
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
      return g === id || ((!e || Date.now() - e.readAt >= PRIVATE_MEMO_TTL_MS)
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
