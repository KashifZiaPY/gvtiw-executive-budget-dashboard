import { appsScriptPost, getSessionPin, isGuestSession } from './appsScriptApi';
import { parseGoogleSheetRawToTfcChallans } from '../data/tfcChallanData';
import { recordDataDetail } from './dataHealth';
import { EXACT_BANK_TO_KEY, isRealCheque } from './exceptionsTieOut';

// Phase 6 shadow proof only: displayed data always remains the public feed.
// v3 exact consumed-grid test: metadata only in the result — row numbers,
// classes, counts and column letters. No cell figures are stored.
// v2 proved every extra private row is hidden in the sheet (gviz omits
// hidden rows), so v3 drops hidden/filtered rows and compares positionally,
// because the NS & OWN parser is positional (header idx<=3, category
// thresholds). Alignment was diagnostic; cutover needs position equality.
export interface ShadowRowMeta { row: number; hidden?: boolean; filtered?: boolean }
function canonicalRow(r: unknown): string[] {
  const row = Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : [];
  while (row.length && row[row.length - 1] === '') row.pop();
  return row;
}
export function canonicalGrid(grid: unknown): string[][] {
  if (!Array.isArray(grid)) return [];
  return grid.map(canonicalRow).filter((r) => r.some((c) => c !== ''));
}
const pad37 = (r: string[]) => { const p = [...r]; while (p.length < 37) p.push(''); return p; };
// Replicas of NsOwnWorkingReportView parseNumber/formatAmount (importing the
// component here would cycle). The shadow must judge cells exactly as the
// parser consumes them: parseFloat semantics, raw strings rendered as-is.
export function parserParseNumber(val: string | undefined): number {
  if (val === undefined || val === null) return 0;
  const str = String(val).trim();
  if (!str || str === '-' || str === '') return 0;
  const clean = str.replace(/,/g, '').trim();
  if (clean.startsWith('(') && clean.endsWith(')')) {
    const num = parseFloat(clean.slice(1, -1));
    return isNaN(num) ? 0 : -num;
  }
  const num = parseFloat(clean);
  return isNaN(num) ? 0 : num;
}
export function parserFormatAmount(val: string | undefined): string {
  if (val === undefined || val === null) return '-';
  const trimmed = String(val).trim();
  if (!trimmed || trimmed === '-') return '-';
  return trimmed;
}
const LABEL_COLS = [1, 2, 3];
// Columns NsOwnWorkingReportView actually consumes: labels B-D, original
// budget, receipt months+total (E-R), total budget, expenditure months,
// total expenditure and balance (W-AK).
const MONEY_COLS = [...Array(14).keys()].map((i) => i + 4).concat([...Array(15).keys()].map((i) => i + 22));
const RAW_COLS = [4, 5, 6, 7, 23, 24, 25]; // body cells rendered raw: E,F,G,H,X,Y,Z
const UNCONSUMED_COLS = [0, 18, 19, 20, 21]; // A, S-V
const colName = (c: number) => (c >= 26 ? String.fromCharCode(64 + Math.floor(c / 26)) : '') + String.fromCharCode(65 + (c % 26));
function cellClass(v: string): string {
  if (!v) return 'blank';
  if (/^[-–—]+$/.test(v)) return 'dash';
  if (!/^\(?-?[\d,]+(\.\d+)?\)?$/.test(v) || !/\d/.test(v)) return 'text';
  return parserParseNumber(v) === 0 ? 'zero' : 'number';
}
const metaLabel = (meta?: unknown) => meta === 'bulk' ? 'meta bulk' : meta === 'fallback' ? 'meta fallback' : 'meta unknown';
export function compareGrids(publicGrid: string[][], privateGrid: unknown, rowMeta?: ShadowRowMeta[], durationMs?: number, meta?: unknown): string {
  const pub = canonicalGrid(publicGrid);
  if (!Array.isArray(privateGrid) || !Array.isArray(rowMeta) || rowMeta.length !== privateGrid.length) return `private shadow v3 metadata unavailable${meta === undefined ? '' : ` · ${metaLabel(meta)}`}${durationMs === undefined ? '' : ` · ${(durationMs / 1000).toFixed(1)}s`}`;
  const all = privateGrid.map((r, i) => ({ row: canonicalRow(r), meta: rowMeta[i] })).filter((e) => e.row.some((c) => c !== ''));
  const hidden = all.filter((e) => e.meta.hidden).length;
  const filtered = all.filter((e) => !e.meta.hidden && e.meta.filtered).length;
  const kept = all.filter((e) => !e.meta.hidden && !e.meta.filtered);
  const width = (g: string[][]) => Math.max(0, ...g.map((r) => r.length));
  const wa = width(pub), wb = width(kept.map((e) => e.row));
  const a = pub.map(pad37), b = kept.map((e) => pad37(e.row));
  const n = Math.min(a.length, b.length);
  let first = 'none', headerText = 0, bodyText = 0, unconsumed = 0;
  const note = (i: number, c: number) => { if (first === 'none') first = `sheet R${kept[i].meta.row} ${colName(c)} ${cellClass(a[i][c] || '')}/${cellClass(b[i][c] || '')}`; };
  const labelDiff = new Set<number>(), moneyDiff = new Set<number>(), rawDiff = new Set<number>();
  for (let i = 0; i < n; i++) {
    for (const c of LABEL_COLS) if (a[i][c] !== b[i][c]) { labelDiff.add(c); note(i, c); }
    for (const c of MONEY_COLS) {
      if (parserParseNumber(a[i][c]) !== parserParseNumber(b[i][c])) { moneyDiff.add(c); note(i, c); }
      if (a[i][c] !== b[i][c]) { if (i <= 3) headerText++; else bodyText++; }
    }
    if (i > 3) for (const c of RAW_COLS) if (parserFormatAmount(a[i][c]) !== parserFormatAmount(b[i][c])) { rawDiff.add(c); note(i, c); }
    for (const c of UNCONSUMED_COLS) if (a[i][c] !== b[i][c]) unconsumed++;
  }
  let grandIdx = -1;
  for (let i = n - 1; i >= 0; i--) if (LABEL_COLS.some((c) => (a[i][c] || '').toLowerCase().includes('grand total'))) { grandIdx = i; break; }
  const grandOk = grandIdx >= 0 && LABEL_COLS.every((c) => a[grandIdx][c] === b[grandIdx][c])
    && MONEY_COLS.every((c) => parserParseNumber(a[grandIdx][c]) === parserParseNumber(b[grandIdx][c]));
  const exact = a.length === b.length && wa === wb && !labelDiff.size && !moneyDiff.size && !rawDiff.size && grandOk;
  const cols = (s: Set<number>) => [...s].sort((x, y) => x - y).map(colName).join(',');
  return `private shadow v3 ${exact ? 'exact-consumed' : 'mismatch'} · rows ${a.length}/${b.length} · width ${wa}/${wb} · dropped hidden ${hidden} filtered ${filtered}`
    + (exact ? '' : ` · first diff ${first}`)
    + ` · labels ${labelDiff.size ? `differ ${cols(labelDiff)}` : 'exact'} · money cols ${MONEY_COLS.length - moneyDiff.size}/${MONEY_COLS.length} parser exact${moneyDiff.size ? ` differ ${cols(moneyDiff)}` : ''}`
    + ` · body raw ${rawDiff.size ? `differ ${cols(rawDiff)}` : 'exact'} · ${grandIdx < 0 ? 'grand not found' : grandOk ? 'grand exact' : 'grand differs'}`
    + ` · header text diffs ${headerText} · body text diffs ${bodyText} · unconsumed diffs ${unconsumed}`
    + (meta === undefined ? '' : ` · ${metaLabel(meta)}`)
    + (durationMs === undefined ? '' : ` · ${(durationMs / 1000).toFixed(1)}s`);
}
export async function shadowNsOwn(publicGrid: string[][]): Promise<void> {
  const pin = getSessionPin();
  if (!pin) return;
  recordDataDetail('ns-own', 'private shadow v3 checking…');
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const { json } = await appsScriptPost('readSources', { sources: ['ns-own'], fresh: true }, { pin, signal: controller.signal });
    if (getSessionPin() !== pin) return; // locked/relogged mid-check: never rewrite cleared health
    const source = json?.sources?.['ns-own'];
    recordDataDetail('ns-own', json?.success && source?.ok
      ? compareGrids(publicGrid, source.grid, source.rowMeta, Date.now() - started, source.meta ?? 'unknown')
      : 'private shadow unavailable');
  } catch { if (getSessionPin() === pin) recordDataDetail('ns-own', 'private shadow unavailable'); }
  finally { clearTimeout(timer); }
}

// ---- Heads group shadow (head-openings + ns-heads + aaa-heads) ----
// Same rule as v3: the public feed is always what is displayed; this only
// proves a private read would be consumed identically. Counts, classes and
// head codes only in the detail — no figures or head names are stored.
// Heads sit inside the 20-second sync, so the check runs once per page
// session (reload to retest), never per cycle, with no retry loop.

// Verbatim replica of the parseNum in BOTH real parsers (apiEngine head
// openings and headBalanceService head budgets — they are identical code;
// the unit harness proves this replica against both extracted functions).
export function headsParseNum(val: any): number {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  const s = String(val).replace(/,/g, '').trim();
  if (s === '-' || s === '') return 0;
  if (s.startsWith('(') && s.endsWith(')')) {
    const n = parseFloat(s.slice(1, -1));
    return isNaN(n) ? 0 : -n;
  }
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}
const secs = (ms?: number) => ms === undefined ? '' : ` · ${(ms / 1000).toFixed(1)}s`;

// The openings parser's own rule, replicated from apiEngine (real code wins
// over the brief's shorthand): code is c[0] when it starts with "A", else
// c[1] when that starts with "A" (the full-sheet fallback index), opening
// is the matching D cell's .v when present else .f, last duplicate wins.
export function consumedHeadOpenings(rows: unknown) {
  const map: Record<string, number> = {}; const order: string[] = []; let duplicates = 0;
  if (!Array.isArray(rows)) return { map, order, duplicates };
  for (const r of rows as any[]) {
    const c = Array.isArray(r?.c) ? r.c : [];
    if (c.length === 0) continue;
    let code = ''; let openingVal: any = null;
    if (c[0]?.v && String(c[0].v).trim().startsWith('A')) {
      code = String(c[0].v).trim();
      openingVal = c[2]?.v !== undefined ? c[2].v : c[2]?.f;
    } else if (c[1]?.v && String(c[1].v).trim().startsWith('A')) {
      code = String(c[1].v).trim();
      openingVal = c[3]?.v !== undefined ? c[3].v : c[3]?.f;
    }
    if (code) {
      if (Object.prototype.hasOwnProperty.call(map, code)) duplicates++; else order.push(code);
      map[code] = headsParseNum(openingVal);
    }
  }
  return { map, order, duplicates };
}
export function compareHeadOpenings(publicRows: unknown, source: any, durationMs?: number): string {
  if (!Array.isArray(source?.rows) || !Array.isArray(source?.rowMeta) || source.rowMeta.length !== source.rows.length)
    return `private shadow metadata unavailable · ${metaLabel(source?.meta)}${secs(durationMs)}`;
  const meta: ShadowRowMeta[] = source.rowMeta;
  const hidden = meta.filter((m) => m.hidden).length;
  const filtered = meta.filter((m) => !m.hidden && m.filtered).length;
  const kept = source.rows.filter((_: unknown, i: number) => !meta[i].hidden && !meta[i].filtered);
  const pub = consumedHeadOpenings(publicRows), priv = consumedHeadOpenings(kept);
  const has = (m: Record<string, number>, k: string) => Object.prototype.hasOwnProperty.call(m, k);
  const first = [...pub.order, ...priv.order.filter((k) => !has(pub.map, k))]
    .find((k) => !has(pub.map, k) || !has(priv.map, k) || pub.map[k] !== priv.map[k]);
  // A head code is not personal data, but only a code-shaped string is stored.
  const firstLabel = first === undefined ? '' : ` · first diff ${/^A[A-Za-z0-9-]{0,19}$/.test(first) ? first : 'nonstandard code'}`;
  return `private shadow ${first === undefined ? 'exact-consumed' : 'mismatch'}`
    + ` · rows ${Array.isArray(publicRows) ? publicRows.length : 0}/${kept.length} · codes ${pub.order.length}/${priv.order.length}`
    + ` · duplicates ${pub.duplicates}/${priv.duplicates} · dropped hidden ${hidden} filtered ${filtered}${firstLabel}`
    + ` · ${metaLabel(source.meta)}${secs(durationMs)}`;
}

// The budget parser's own rule, replicated from headBalanceService:
// positional indices 5-94 of the already all-empty-dropped, trimmed rows,
// rows with a code (C) or a name (D), E/R under parseNum, positional
// sheetRow and totalAllocated exactly as the app consumes them.
export function consumedHeadBudgetRows(rows: string[][]) {
  const resultRows: { sheetRow: number; code: string; headName: string; opening: number; receipts: number; totalAllocated: number }[] = [];
  for (let r = 5; r < Math.min(95, rows.length); r++) {
    const row = rows[r];
    const code = row[2] || '';
    const headName = row[3] || '';
    const opening = headsParseNum(row[4]);
    const receipts = headsParseNum(row[17]);
    if (code || headName) {
      resultRows.push({ sheetRow: r + 1, code: code.trim(), headName: headName.trim(), opening, receipts, totalAllocated: opening + receipts });
    }
  }
  return resultRows;
}
export function compareHeadBudgets(publicRows: string[][], source: any, durationMs?: number): string {
  if (!Array.isArray(source?.grid) || !Array.isArray(source?.rowMeta) || source.rowMeta.length !== source.grid.length)
    return `private shadow metadata unavailable · ${metaLabel(source?.meta)}${secs(durationMs)}`;
  // Private transform mirrors the public CSV parser (every field trimmed,
  // all-empty rows dropped), then drops hidden/filtered as gviz omits them.
  const all = source.grid.map((r: unknown, i: number) => ({
    row: Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : [], meta: source.rowMeta[i] as ShadowRowMeta,
  })).filter((e: any) => e.row.some((c: string) => c !== ''));
  const hidden = all.filter((e: any) => e.meta.hidden).length;
  const filtered = all.filter((e: any) => !e.meta.hidden && e.meta.filtered).length;
  const kept: string[][] = all.filter((e: any) => !e.meta.hidden && !e.meta.filtered).map((e: any) => e.row);
  const a = consumedHeadBudgetRows(publicRows), b = consumedHeadBudgetRows(kept);
  const fields = ['sheetRow', 'code', 'headName', 'opening', 'receipts', 'totalAllocated'] as const;
  let first = '';
  for (let i = 0; i < Math.min(a.length, b.length) && !first; i++)
    for (const f of fields) if (a[i][f] !== b[i][f]) { first = ` · first diff budget row ${i + 1} ${f}`; break; }
  if (!first && a.length !== b.length) first = ' · first diff budget row-count';
  // Reported, not gating: raw E/R text in the positional window (formatting
  // variants the parser reads identically), rows beyond the window.
  let rawText = 0;
  for (let r = 5; r < 95; r++) for (const c of [4, 17])
    if ((publicRows[r]?.[c] || '') !== (kept[r]?.[c] || '')) rawText++;
  return `private shadow ${first ? 'mismatch' : 'exact-consumed'}`
    + ` · rows ${publicRows.length}/${kept.length} · budget rows ${a.length}/${b.length}`
    + ` · dropped hidden ${hidden} filtered ${filtered} · trailing ${Math.max(0, publicRows.length - 95)}/${Math.max(0, kept.length - 95)}`
    + ` · raw E/R text diffs ${rawText}${first} · ${metaLabel(source.meta)}${secs(durationMs)}`;
}

export type HeadsShadowId = 'head-openings' | 'ns-heads' | 'aaa-heads';
const HEADS_IDS: HeadsShadowId[] = ['head-openings', 'ns-heads', 'aaa-heads'];
const headsSnapshots: Partial<Record<HeadsShadowId, { route: 'gviz' | 'export'; data: unknown }>> = {};
let headsShadowStarted = false;
// Called by the three public fetches with exactly what they consumed. Until
// the check starts the latest snapshot wins, so a source that failed one
// cycle simply joins on a later cycle; after it starts, stashes are ignored.
export function stashHeadsSnapshot(id: HeadsShadowId, data: unknown, route: 'gviz' | 'export' = 'gviz'): void {
  if (headsShadowStarted) return;
  headsSnapshots[id] = { route, data: JSON.parse(JSON.stringify(data)) };
  void runHeadsShadow();
}
async function runHeadsShadow(): Promise<void> {
  if (headsShadowStarted || !HEADS_IDS.every((id) => headsSnapshots[id])) return;
  const pin = getSessionPin();
  if (!pin) return; // no session PIN = no call; a later stash may still run it
  headsShadowStarted = true;
  // Route guard: export-CSV can include hidden rows, so an export snapshot
  // is skipped, never judged — a false mismatch would prove nothing.
  const eligible = HEADS_IDS.filter((id) => headsSnapshots[id]!.route === 'gviz');
  for (const id of HEADS_IDS) if (!eligible.includes(id)) recordDataDetail(id, 'private shadow skipped (export route)');
  if (!eligible.length) return;
  for (const id of eligible) recordDataDetail(id, 'private shadow checking…');
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  try {
    const { json } = await appsScriptPost('readSources', { sources: eligible, fresh: true }, { pin, signal: controller.signal });
    if (getSessionPin() !== pin) return; // locked/relogged mid-check: never rewrite cleared health
    const duration = Date.now() - started;
    for (const id of eligible) {
      const source = json?.sources?.[id];
      recordDataDetail(id, json?.success && source?.ok
        ? id === 'head-openings'
          ? compareHeadOpenings(headsSnapshots[id]!.data, source, duration)
          : compareHeadBudgets(headsSnapshots[id]!.data as string[][], source, duration)
        : `private shadow unavailable · ${metaLabel(source?.meta)}${secs(duration)}`);
    }
  } catch {
    if (getSessionPin() === pin) for (const id of eligible)
      recordDataDetail(id, `private shadow ${controller.signal.aborted ? 'timed out' : 'unavailable'} · meta unknown${secs(Date.now() - started)}`);
  } finally { clearTimeout(timer); }
}

// ---- Core group shadow (Dashboard + vouchers + six CashBooks) + TFC ----
// Same rule as v3/heads: the public feed is always what is displayed; this
// only proves a private read would be consumed identically. Counts, field
// names, positions and classes only in the detail — no figures, names or
// identifiers are stored. The core group sits inside the 20-second sync, so
// it runs once per page session (reload to retest), never per cycle, with
// no retry loop. It is a separate POST from the proven heads group (the
// source sets are disjoint, so nothing is read twice) and a failure in one
// group can never delay or break the other. Every shadow read sends
// fresh:true: backend sources are short-cached since updated10, and a
// cached copy compared against a fresh public fetch could false-differ.
//
// Header handling needs no assumed offset for Dashboard/vouchers/CashBook
// receipts: the real parsers select rows by content (valid head code,
// positive serial, dated positive receipt), so the adapter only drops
// hidden/filtered rows (which public gviz omits, proven by rowMeta) and
// lets each parser's own selection skip headers, totals and blanks. The
// one positional point is CashBook K3, read from the private row whose
// metadata says sheet row 3 (rows[2] when rowMeta starts at 1), never from
// a guessed gviz index. TFC is different: its current feed is an Apps
// Script values read, not gviz, so hidden/filtered rows are KEPT and only
// counted.

function adaptedVisible(source: any) {
  if (!Array.isArray(source?.rows) || !Array.isArray(source?.rowMeta) || source.rowMeta.length !== source.rows.length) return null;
  const meta: ShadowRowMeta[] = source.rowMeta;
  const kept = source.rows.map((row: unknown, i: number) => ({ row, meta: meta[i] }))
    .filter((e: any) => !e.meta.hidden && !e.meta.filtered);
  return {
    rows: kept.map((e: any) => e.row), keptMeta: kept.map((e: any) => e.meta),
    hidden: meta.filter((m) => m.hidden).length,
    filtered: meta.filter((m) => !m.hidden && m.filtered).length,
  };
}
const valueClass = (v: unknown): string =>
  v === null || v === undefined || v === '' ? 'blank'
    : typeof v === 'number' ? (v === 0 ? 'zero' : 'number')
    : typeof v === 'string' && /^[-–—]+$/.test(v.trim()) ? 'dash' : 'text';
// Positional record comparison: first difference as position/field/classes
// only, plus a per-field difference count. Values never leave this function.
function diffRecords(a: any[], b: any[], fields: readonly string[]) {
  const counts: Record<string, number> = {}; let first = '';
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    for (const f of fields) if (a[i][f] !== b[i][f]) {
      counts[f] = (counts[f] || 0) + 1;
      if (!first) first = `row ${i + 1} ${f} ${valueClass(a[i][f])}/${valueClass(b[i][f])}`;
    }
  if (!first && a.length !== b.length) first = 'row-count';
  const summary = fields.filter((f) => counts[f]).map((f) => `${f}:${counts[f]}`).join(',');
  return { counts, first, summary };
}
const diffLabel = (d: { first: string; summary: string }) =>
  d.first ? ` · first diff ${d.first}${d.summary ? ` · field diffs ${d.summary}` : ''}` : '';
// Backend durationMs is the source's own fresh read; the bundle time is the
// whole POST. Both are shown when the backend measured the source.
const readSecs = (source: any, bundleMs?: number) =>
  (typeof source?.durationMs === 'number' ? ` · read ${(source.durationMs / 1000).toFixed(1)}s` : '')
  + (bundleMs === undefined ? '' : ` · bundle ${(bundleMs / 1000).toFixed(1)}s`);
// Backend error codes are fixed classes (e.g. a not-configured source);
// anything not code-shaped is never stored.
const unavailableLabel = (source: any, bundleMs?: number) =>
  `private shadow unavailable${typeof source?.error === 'string' && /^[A-Z][A-Z_]{0,40}$/.test(source.error) ? ` (${source.error})` : ''} · ${metaLabel(source?.meta)}${readSecs(source, bundleMs)}`;

// Verbatim replica of syncDirectFromGoogleSheet's cleanNum.
export function dashboardCleanNum(val: any): number {
  if (val === null || val === undefined) return 0;
  const s = String(val).replace(/,/g, '').trim();
  if (s === '-' || s === '') return 0;
  if (s.startsWith('(') && s.endsWith(')')) {
    const n = parseFloat(s.slice(1, -1));
    return isNaN(n) ? 0 : -n;
  }
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}
export interface DashboardSnapshot { rows: unknown; validCodes: string[]; accountCodes: string[] }
// The Dashboard parser's own row selection and raw consumed inputs, in sheet
// order: code, C description, D opening, E reappropriation, F receipts,
// G payments, H balance, J activity (display text first, as the parser
// reads it). Raw inputs are gated even where the screen later overwrites
// them (Account Heads openings, NS receipts forced 0, recomputed balance,
// AAA separation) — stricter than the displayed result, never looser.
export function consumedDashboardRows(rows: unknown, validCodes: string[], accountCodes: string[]) {
  const valid = new Set(validCodes), accounts = new Set(accountCodes), out: any[] = [];
  if (!Array.isArray(rows)) return out;
  for (const r of rows as any[]) {
    const c = r?.c;
    if (!c || c.length < 8) continue;
    const codeRaw = c[1]?.v;
    if (!codeRaw || typeof codeRaw !== 'string') continue;
    const code = codeRaw.trim();
    if (!valid.has(code) || code.includes('SUBTOTAL') || code.includes('GRAND')) continue;
    if (!accounts.has(code)) continue;
    out.push({
      code,
      description: c[2]?.v ? String(c[2].v).trim() : '',
      opening: dashboardCleanNum(c[3]?.v), reappr: dashboardCleanNum(c[4]?.v),
      receipts: dashboardCleanNum(c[5]?.v), payments: dashboardCleanNum(c[6]?.v),
      balance: dashboardCleanNum(c[7]?.v),
      activity: c[9]?.f || c[9]?.v ? String(c[9]?.f || c[9]?.v).trim() : '',
    });
  }
  return out;
}
const DASHBOARD_FIELDS = ['code', 'description', 'opening', 'reappr', 'receipts', 'payments', 'balance', 'activity'] as const;
export function compareDashboard(snapshot: DashboardSnapshot, source: any, bundleMs?: number): string {
  const adapted = adaptedVisible(source);
  if (!adapted) return `private shadow metadata unavailable · ${metaLabel(source?.meta)}${readSecs(source, bundleMs)}`;
  const a = consumedDashboardRows(snapshot.rows, snapshot.validCodes, snapshot.accountCodes);
  const b = consumedDashboardRows(adapted.rows, snapshot.validCodes, snapshot.accountCodes);
  const d = diffRecords(a, b, DASHBOARD_FIELDS);
  return `private shadow ${d.first ? 'mismatch' : 'exact-consumed'} · heads ${a.length}/${b.length}`
    + ` · rows ${Array.isArray(snapshot.rows) ? snapshot.rows.length : 0}/${adapted.rows.length}`
    + ` · dropped hidden ${adapted.hidden} filtered ${adapted.filtered}${diffLabel(d)}`
    + ` · ${metaLabel(source.meta)}${readSecs(source, bundleMs)}`;
}

// The vouchers parser's own helpers, verbatim: strings read display text
// (.f) first — so cheque leading zeros and date text judge exactly as
// displayed — numbers are parseFloat of the raw .v.
function voucherGetVal(c: any[], idx: number): string {
  if (!c || idx >= c.length || !c[idx]) return '';
  if (c[idx].f !== undefined && c[idx].f !== null) return String(c[idx].f);
  if (c[idx].v !== undefined && c[idx].v !== null) return String(c[idx].v);
  return '';
}
function voucherGetNum(c: any[], idx: number): number {
  if (!c || idx >= c.length || !c[idx]) return 0;
  const num = parseFloat(c[idx].v);
  return isNaN(num) ? 0 : num;
}
// The parser's own row selection, kept with the raw cells so the cheque
// diagnostic below can class the very cells the records were consumed from.
function consumedVoucherCells(rows: unknown): { c: any[]; srNum: number }[] {
  const out: { c: any[]; srNum: number }[] = [];
  if (!Array.isArray(rows)) return out;
  for (const r of rows as any[]) {
    const c = r?.c || [];
    if (!c || c.length < 2) continue;
    const sr = voucherGetVal(c, 0);
    if (!sr) continue;
    const srNum = parseInt(sr, 10);
    if (isNaN(srNum) || srNum <= 0) continue;
    out.push({ c, srNum });
  }
  return out;
}
// Every consumed voucher field (A:W), sheet order, before the local deleted
// filter and sort — those apply identically to either feed.
export function consumedVoucherRows(rows: unknown) {
  const out: any[] = [];
  for (const { c, srNum } of consumedVoucherCells(rows)) {
    out.push({
      srNo: srNum, payeeName: voucherGetVal(c, 1).trim(), ntnCnic: voucherGetVal(c, 2).trim(),
      billNo: voucherGetVal(c, 3).trim(), billDate: voucherGetVal(c, 4).trim(),
      chequeNoNet: voucherGetVal(c, 5).trim(), chequeDate: voucherGetVal(c, 6).trim(),
      chequeAmountNet: voucherGetNum(c, 7), accountHead: voucherGetVal(c, 8).trim(),
      gstAmount: voucherGetNum(c, 9), praAmount: voucherGetNum(c, 10),
      chequeNoPra: voucherGetVal(c, 11).trim(), incomeTaxAmount: voucherGetNum(c, 12),
      chequeNoIncomeTax: voucherGetVal(c, 13).trim(), billAmountGross: voucherGetNum(c, 14),
      description: voucherGetVal(c, 15).trim(), entryStatus: voucherGetVal(c, 16).trim(),
      timestamp: voucherGetVal(c, 17).trim(), bankAccount: voucherGetVal(c, 18).trim(),
      billAmtExclTax: voucherGetNum(c, 19), praTaxOnBill: voucherGetNum(c, 20),
      voucherNo: voucherGetVal(c, 21).trim(), preEntryBalance: voucherGetNum(c, 22),
    });
  }
  return out;
}
const VOUCHER_FIELDS = ['srNo', 'payeeName', 'ntnCnic', 'billNo', 'billDate', 'chequeNoNet', 'chequeDate',
  'chequeAmountNet', 'accountHead', 'gstAmount', 'praAmount', 'chequeNoPra', 'incomeTaxAmount',
  'chequeNoIncomeTax', 'billAmountGross', 'description', 'entryStatus', 'timestamp', 'bankAccount',
  'billAmtExclTax', 'praTaxOnBill', 'voucherNo', 'preEntryBalance'] as const;

// Shadow-only cheque diagnostic (2026-12-14): the live mismatch is confined
// to the three mixed cheque columns, but a first-diff class cannot prove
// what every differing cell is. This only ENRICHES a mismatch detail — the
// verdict, gates and displayed data are untouched, no exception is accepted
// here, and digits/alphanumeric/other stay mismatches for Kashif's decision.
// Counts and classes only: no cheque values, lengths or hashes are stored.
// Classes follow the app's own rules (paymentEvidence isRealChequeNo):
// DIRECT_DEBIT is the exact trimmed upper-case placeholder and zero is the
// exact '0', so '00', a decimal zero or a spacing variant can never hide in
// a placeholder class. Direction is public>private; a blank public cell is
// null (no cell/value, as gviz drops a text cell in a numeric column) or
// empty (a cell whose consumed display/value is empty), when the transport
// shows it. Private raw type is the transport type of cell.v.
// Refined 2026-12-14 (steps 1-2 of the interpretation brief only): the live
// matrix was public null > private alnum/other, and the app's own writers use
// DEBIT, which the first classes hid inside 'other'. Exact named tokens
// (trimmed, case-insensitive, nothing fuzzier) now split out of other, and
// each remaining private alnum/other cell is cross-tabbed, counts only, by
// its own field's displayed amount sign, exact AA bank or not, the
// Exceptions engine's own isRealCheque verdict and shape. Amount/bank come
// from the displayed public record (a differing amount/bank is already its
// own field diff); 'non-AA' includes any bank name outside the exact list.
// No value, length, hash, row id or figure is stored or shown. ex-real is
// the shared bank-aware predicate, so exact-AA text is never ex-real.
const CHEQUE_FIELDS: [string, number, string][] = [['chequeNoNet', 5, 'chequeAmountNet'],
  ['chequeNoPra', 11, 'praAmount'], ['chequeNoIncomeTax', 13, 'incomeTaxAmount']];
const NAMED_CHEQUE_TOKENS = ['DEBIT', 'AAA', 'N/A', 'NA', 'NONE', 'NIL', 'BC'];
function chequeClass(v: string): string {
  if (!v) return 'blank';
  const upper = v.toUpperCase();
  if (upper === 'DIRECT DEBIT') return 'DIRECT_DEBIT';
  if (NAMED_CHEQUE_TOKENS.includes(upper)) return upper;
  if (v === '0') return 'zero';
  if (/^[-–—]+$/.test(v)) return 'dash';
  if (/^\d+$/.test(v)) return 'digits';
  return /[A-Za-z]/.test(v) && /\d/.test(v) ? 'alnum' : 'other';
}
// Shape of a remaining alnum/other cell only (ASCII letters/digits, as the
// classes above): punctuation here means any other character, spaces aside.
function chequeShape(v: string): string {
  const letter = /[A-Za-z]/.test(v), digit = /\d/.test(v);
  if (letter && digit) return 'letter-digit';
  if (letter) return /^[A-Za-z\s]+$/.test(v) ? 'letters-only' : 'letters+punct';
  return digit ? 'digits+punct' : 'symbols';
}
function publicChequeClass(cell: any, consumed: string): string {
  if (consumed) return chequeClass(consumed);
  if (cell === null || cell === undefined) return 'null';
  if (cell.f !== null && cell.f !== undefined) return 'empty'; // display present but empty
  return cell.v === null || cell.v === undefined ? 'null' : 'empty';
}
function rawCellType(cell: any): string {
  if (cell === null || cell === undefined || cell.v === null || cell.v === undefined) return 'null';
  return ['number', 'string', 'boolean'].includes(typeof cell.v) ? typeof cell.v : 'other';
}
function chequeDiagnostic(a: any[], b: any[], aCells: { c: any[] }[], bCells: { c: any[] }[]): string {
  const parts: string[] = [];
  for (const [field, idx, amountField] of CHEQUE_FIELDS) {
    const matrix = new Map<string, { n: number; raw: Map<string, number> }>();
    const refined = new Map<string, number>();
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i][field] === b[i][field]) continue; // paired diffs only, as diffRecords counts them
      const priv = chequeClass(b[i][field]);
      const key = `${publicChequeClass(aCells[i]?.c[idx], a[i][field])}>${priv}`;
      const entry = matrix.get(key) || { n: 0, raw: new Map<string, number>() };
      entry.n++;
      const t = rawCellType(bCells[i]?.c[idx]);
      entry.raw.set(t, (entry.raw.get(t) || 0) + 1);
      matrix.set(key, entry);
      if (priv === 'alnum' || priv === 'other') {
        const amount = Number(a[i][amountField]) || 0;
        const cell = `${priv} ${amount > 0 ? 'amt+' : amount < 0 ? 'amt-' : 'amt0'}`
          + ` ${EXACT_BANK_TO_KEY[(a[i].bankAccount || '').trim()] === 'AA' ? 'AA' : 'non-AA'}`
          + ` ex-real ${isRealCheque(b[i][field], a[i].bankAccount) ? 'yes' : 'no'} ${chequeShape(b[i][field])}`;
        refined.set(cell, (refined.get(cell) || 0) + 1);
      }
    }
    if (matrix.size) parts.push(`${field}: ` + [...matrix.keys()].sort().map((k) => {
      const e = matrix.get(k)!;
      return `${k} ${e.n} (raw ${[...e.raw.keys()].sort().map((t) => `${t} ${e.raw.get(t)}`).join(', ')})`;
    }).join(', ')
      + (refined.size ? ` | refined ${[...refined.keys()].sort().map((k) => `${k} ${refined.get(k)}`).join(', ')}` : ''));
  }
  return parts.length ? ` · cheque diag (public>private) ${parts.join('; ')}` : '';
}
// Labelled narrow exception (2026-12-14, Kashif's domain ruling): gviz
// drops text cells in the mixed cheque columns, so the private feed can
// restore cheque text the public feed never showed. Accepted ONLY as
// 'exact-with-gviz-cheque-text-loss' when rows are paired (same count),
// every non-cheque compared field is exact, and EVERY cheque difference
// is public null > private non-empty raw string. Any reverse,
// both-present, empty-vs-text, numeric/private-non-string or figure
// difference stays a mismatch. Counts/classes stay in the detail; the
// public feed is still the one displayed, and this is not a cutover.
function gvizChequeTextLossOnly(a: any[], b: any[], aCells: { c: any[] }[], bCells: { c: any[] }[],
  fields: readonly string[], counts: Record<string, number>): boolean {
  if (a.length !== b.length) return false;
  const chequeFields = CHEQUE_FIELDS.map(([f]) => f);
  if (fields.some((f) => !chequeFields.includes(f) && counts[f])) return false;
  let diffs = 0;
  for (const [field, idx] of CHEQUE_FIELDS) for (let i = 0; i < a.length; i++) {
    if (a[i][field] === b[i][field]) continue;
    diffs++;
    const privRaw = bCells[i]?.c[idx]?.v;
    if (publicChequeClass(aCells[i]?.c[idx], a[i][field]) !== 'null'
      || typeof privRaw !== 'string' || !privRaw.trim()) return false;
  }
  return diffs > 0;
}
export function compareVouchers(publicRows: unknown, source: any, guest: boolean, bundleMs?: number): string {
  const adapted = adaptedVisible(source);
  if (!adapted) return `private shadow metadata unavailable · ${metaLabel(source?.meta)}${readSecs(source, bundleMs)}`;
  const a = consumedVoucherRows(publicRows), b = consumedVoucherRows(adapted.rows);
  // Guest: the backend blanks column C server-side, so C is never compared
  // against the public feed; instead every private C must be blank — all
  // payload rows (header, hidden/filtered and trailing too), not only the
  // consumed vouchers.
  const fields = guest ? VOUCHER_FIELDS.filter((f) => f !== 'ntnCnic') : VOUCHER_FIELDS;
  const d = diffRecords(a, b, fields);
  const privateBlankC = (source.rows as any[]).filter((r) => voucherGetVal(r?.c || [], 2).trim() === '').length;
  const guestOk = !guest || privateBlankC === source.rows.length;
  const first = d.first || (guestOk ? '' : 'guest column C not blank');
  const aCells = consumedVoucherCells(publicRows), bCells = consumedVoucherCells(adapted.rows);
  const textLoss = !!d.first && guestOk && gvizChequeTextLossOnly(a, b, aCells, bCells, fields, d.counts);
  return `private shadow ${textLoss ? 'exact-with-gviz-cheque-text-loss' : first ? 'mismatch' : 'exact-consumed'} · vouchers ${a.length}/${b.length}`
    + ` · rows ${Array.isArray(publicRows) ? publicRows.length : 0}/${adapted.rows.length}`
    + ` · dropped hidden ${adapted.hidden} filtered ${adapted.filtered}`
    + (guest ? ` · guest column C blank ${privateBlankC}/${source.rows.length}` : '')
    + (first && !d.first ? ` · first diff ${first}` : diffLabel(d))
    + chequeDiagnostic(a, b, aCells, bCells)
    + ` · ${metaLabel(source.meta)}${readSecs(source, bundleMs)}`;
}

// The CashBook parser's own helpers, verbatim (its getVal trims, its getNum
// strips commas from string values; month is derived from the date text).
function cashbookGetVal(c: any[], idx: number): string {
  if (!c || idx >= c.length || !c[idx]) return '';
  if (c[idx].f !== undefined && c[idx].f !== null) return String(c[idx].f).trim();
  if (c[idx].v !== undefined && c[idx].v !== null) return String(c[idx].v).trim();
  return '';
}
function cashbookGetNum(c: any[], idx: number): number {
  if (!c || idx >= c.length || !c[idx]) return 0;
  const val = c[idx].v;
  const num = typeof val === 'number' ? val : parseFloat(String(val).replace(/,/g, '').trim());
  return isNaN(num) ? 0 : num;
}
function cashbookMonth(dtStr: string): string {
  const lower = (dtStr || '').toLowerCase();
  if (lower.includes('sep') || lower.includes('-09-') || lower.includes('/09/')) return 'September';
  if (lower.includes('aug') || lower.includes('-08-') || lower.includes('/08/')) return 'August';
  if (lower.includes('jul') || lower.includes('-07-') || lower.includes('/07/')) return 'July';
  if (lower.includes('oct')) return 'October';
  if (lower.includes('nov')) return 'November';
  if (lower.includes('dec')) return 'December';
  return 'July';
}
// Receipts are all the app consumes from a CashBook sheet besides K3
// (checked: this fetcher is the only CashBook sheet route): dated rows with
// a positive receipt, positional id, display-text date/cheque/head fields.
export function consumedCashbookReceipts(rows: unknown, key: string) {
  const out: any[] = []; let counter = 1;
  if (!Array.isArray(rows)) return out;
  for (const r of rows as any[]) {
    const c = r?.c || [];
    if (!c || c.length === 0) continue;
    const date = cashbookGetVal(c, 1), receipts = cashbookGetNum(c, 8), head = cashbookGetVal(c, 6);
    if (!date || receipts <= 0) continue;
    out.push({
      id: `${key}-R${counter++}`, date, month: cashbookMonth(date),
      particulars: cashbookGetVal(c, 4), paidToBy: cashbookGetVal(c, 5),
      head, chq: cashbookGetVal(c, 7), amount: receipts,
    });
  }
  return out;
}
// One K3 cell judged by the parser's own rules (number, numeric text, dash
// or zero; anything else is no opening, exactly as the app treats it).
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
// Public opening exactly as the app computes it: gviz rows[1] column K,
// then its label search over the first five gviz rows.
export function publicCashbookOpening(rows: unknown): number | null {
  if (!Array.isArray(rows)) return null;
  const primary = rows.length > 1 && (rows[1] as any)?.c && (rows[1] as any).c.length > 10
    ? k3CellValue((rows[1] as any).c[10]) : null;
  return primary !== null ? primary : openingLabelSearch((rows as any[]).slice(0, 5));
}
// Private opening: K3 from the row whose metadata says sheet row 3, then
// the same label search over the public window exactly: the first five
// visible rows after the header row gviz drops. (Sheet rows up to 6 is
// NOT that window — hidden/filtered rows push the public first five
// further down, and the header itself is never searched.)
export function privateCashbookOpening(source: any): number | null {
  if (!Array.isArray(source?.rows) || !Array.isArray(source?.rowMeta)) return null;
  const i = source.rowMeta.findIndex((m: ShadowRowMeta) => m?.row === 3);
  const primary = i >= 0 && source.rows[i]?.c?.length > 10 ? k3CellValue(source.rows[i].c[10]) : null;
  if (primary !== null) return primary;
  return openingLabelSearch(source.rows.filter((_: unknown, j: number) =>
    source.rowMeta[j]?.row > 1 && !source.rowMeta[j]?.hidden && !source.rowMeta[j]?.filtered).slice(0, 5));
}

// Shadow-only K3 diagnostic (2026-12-14), shown only when K3 differs, for
// any CashBook: raw/display classes of the public rows[1] K cell and the
// private sheet-row-3 K cell, which path each opening took (primary cell,
// label search, or none) and whether the opening-balance label is present
// in that feed's search window at all. Classes only — blank/dash/zero/
// number/text, plus display absent when the transport sent no display text;
// no figure is stored. The verdict and gates are untouched: a dash/zero
// here is evidence for a later honest gate, never accepted in this build.
// Windows and cell rules mirror public/privateCashbookOpening exactly.
function k3ValueClass(v: unknown): string {
  if (v === null || v === undefined) return 'blank';
  if (typeof v === 'number') return isNaN(v) ? 'text' : v === 0 ? 'zero' : 'number';
  if (typeof v !== 'string') return 'text';
  const t = v.trim();
  if (!t) return 'blank';
  if (/^[-–—]+$/.test(t)) return 'dash';
  // Strict parser-readable numeric text only (the K3 rules strip commas,
  // nothing else); parentheses or a parseFloat prefix with letters stay text.
  if (!/^(-?[\d,]+(\.\d+)?|-?\.\d+)$/.test(t) || !/\d/.test(t)) return 'text';
  return parserParseNumber(t) === 0 ? 'zero' : 'number';
}
const k3CellDiag = (cell: any) =>
  `raw ${k3ValueClass(cell?.v)} disp ${cell?.f === undefined ? 'absent' : k3ValueClass(cell.f)}`;
const openingLabelFound = (rows: any[]) => rows.some((r) =>
  String(r?.c?.[9]?.v || r?.c?.[9]?.f || '').toLowerCase().includes('opening balance'));
function k3Facts(publicRows: unknown, source: any) {
  const pub: any[] = Array.isArray(publicRows) ? publicRows : [];
  const pubCell = pub.length > 1 && pub[1]?.c?.length > 10 ? pub[1].c[10] : undefined;
  const pubWindow = pub.slice(0, 5);
  const i = Array.isArray(source?.rowMeta) ? source.rowMeta.findIndex((m: ShadowRowMeta) => m?.row === 3) : -1;
  const privCell = i >= 0 && source.rows?.[i]?.c?.length > 10 ? source.rows[i].c[10] : undefined;
  const privWindow = Array.isArray(source?.rows) ? source.rows.filter((_: unknown, j: number) =>
    source.rowMeta[j]?.row > 1 && !source.rowMeta[j]?.hidden && !source.rowMeta[j]?.filtered).slice(0, 5) : [];
  const path = (cell: any, window: any[]) => k3CellValue(cell) !== null ? 'primary'
    : openingLabelSearch(window) !== null ? 'label' : 'none';
  return { pubCell, privCell, pubPath: path(pubCell, pubWindow), privPath: path(privCell, privWindow),
    pubLabel: openingLabelFound(pubWindow), privLabel: openingLabelFound(privWindow) };
}
function k3Diagnostic(publicRows: unknown, source: any): string {
  const k = k3Facts(publicRows, source);
  return ` · K3 diag pub ${k3CellDiag(k.pubCell)} path ${k.pubPath} label ${k.pubLabel ? 'yes' : 'no'}`
    + `; priv ${k3CellDiag(k.privCell)} path ${k.privPath} label ${k.privLabel ? 'yes' : 'no'}`;
}
// Labelled narrow exception (2026-12-14): the AAA opening is an
// accounting-formatted zero. Accepted ONLY for AA, receipts exact, public
// opening null with a raw dash cell and path none, AND the private primary
// sheet-row-3 cell a numeric raw zero displayed as a dash with the opening
// label present. Never a dash generally, never nonzero, never another
// CashBook; the diag classes stay in the detail.
function aaaK3AccountingZero(key: string, receiptsExact: boolean, openA: number | null,
  publicRows: unknown, source: any): boolean {
  if (key !== 'AA' || !receiptsExact || openA !== null) return false;
  const k = k3Facts(publicRows, source);
  return k3ValueClass(k.pubCell?.v) === 'dash' && k.pubPath === 'none'
    && k.privPath === 'primary' && typeof k.privCell?.v === 'number' && k.privCell.v === 0
    && k3ValueClass(k.privCell?.f) === 'dash' && k.privLabel;
}
const RECEIPT_FIELDS = ['id', 'date', 'month', 'particulars', 'paidToBy', 'head', 'chq', 'amount'] as const;
export function compareCashbook(key: string, publicRows: unknown, source: any, bundleMs?: number): string {
  const adapted = adaptedVisible(source);
  if (!adapted) return `private shadow metadata unavailable · ${metaLabel(source?.meta)}${readSecs(source, bundleMs)}`;
  const a = consumedCashbookReceipts(publicRows, key), b = consumedCashbookReceipts(adapted.rows, key);
  const d = diffRecords(a, b, RECEIPT_FIELDS);
  const openA = publicCashbookOpening(publicRows), openB = privateCashbookOpening(source);
  const k3Ok = openA === openB;
  const k3Meta = (source.rowMeta as ShadowRowMeta[]).find((m) => m?.row === 3);
  const accountingZero = !k3Ok && aaaK3AccountingZero(key, !d.first, openA, publicRows, source);
  const first = accountingZero ? '' : !k3Ok ? `K3 opening ${valueClass(openA)}/${valueClass(openB)}` : d.first;
  return `private shadow ${accountingZero ? 'exact-with-aaa-k3-accounting-zero' : first ? 'mismatch' : 'exact-consumed'} · receipts ${a.length}/${b.length}`
    + ` · K3 ${k3Ok ? 'exact' : accountingZero ? 'accounting-zero' : 'differs'}${k3Meta?.hidden || k3Meta?.filtered ? ' (sheet row 3 hidden/filtered)' : ''}`
    + ` · rows ${Array.isArray(publicRows) ? publicRows.length : 0}/${adapted.rows.length}`
    + ` · dropped hidden ${adapted.hidden} filtered ${adapted.filtered}`
    + (first && first !== d.first ? ` · first diff ${first}${d.summary ? ` · field diffs ${d.summary}` : ''}` : diffLabel(d))
    + (k3Ok ? '' : k3Diagnostic(publicRows, source))
    + ` · ${metaLabel(source.meta)}${readSecs(source, bundleMs)}`;
}

export type CoreShadowId = 'dashboard' | 'vouchers' | 'cashbook-NS' | 'cashbook-PF' | 'cashbook-FC' | 'cashbook-SEC' | 'cashbook-SC' | 'cashbook-AA';
const CORE_IDS: CoreShadowId[] = ['dashboard', 'vouchers', 'cashbook-NS', 'cashbook-PF', 'cashbook-FC', 'cashbook-SEC', 'cashbook-SC', 'cashbook-AA'];
const coreSnapshots: Partial<Record<CoreShadowId, unknown>> = {};
let coreShadowStarted = false;
// Called by the public fetches with exactly what they consumed. Until the
// check starts the latest snapshot wins, so a source that failed one cycle
// simply joins on a later cycle; after it starts, stashes are ignored.
export function stashCoreSnapshot(id: CoreShadowId, data: unknown): void {
  if (coreShadowStarted) return;
  coreSnapshots[id] = JSON.parse(JSON.stringify(data));
  void runCoreShadow();
}
async function runCoreShadow(): Promise<void> {
  if (coreShadowStarted || !CORE_IDS.every((id) => coreSnapshots[id] !== undefined)) return;
  const pin = getSessionPin();
  if (!pin) return; // no session PIN = no call; a later stash may still run it
  coreShadowStarted = true;
  const guest = isGuestSession();
  for (const id of CORE_IDS) recordDataDetail(id, 'private shadow checking…');
  const started = Date.now();
  const controller = new AbortController();
  // Eight sources across several workbooks; the backend's own budget is
  // 100 s checked before each source, so one slow source can overrun it.
  const timer = setTimeout(() => controller.abort(), 180000);
  try {
    const { json } = await appsScriptPost('readSources', { sources: CORE_IDS, fresh: true }, { pin, signal: controller.signal });
    if (getSessionPin() !== pin) return; // locked/relogged mid-check: never rewrite cleared health
    const duration = Date.now() - started;
    for (const id of CORE_IDS) {
      const source = json?.sources?.[id];
      recordDataDetail(id, json?.success && source?.ok
        ? id === 'dashboard' ? compareDashboard(coreSnapshots[id] as DashboardSnapshot, source, duration)
          : id === 'vouchers' ? compareVouchers(coreSnapshots[id], source, guest, duration)
          : compareCashbook(id.slice('cashbook-'.length), coreSnapshots[id], source, duration)
        : unavailableLabel(source, duration));
    }
  } catch {
    if (getSessionPin() === pin) for (const id of CORE_IDS)
      recordDataDetail(id, `private shadow ${controller.signal.aborted ? 'timed out' : 'unavailable'} · meta unknown${secs(Date.now() - started)}`);
  } finally { clearTimeout(timer); }
}

// TFC: the real exported parser judges both feeds, so header mapping,
// deduplication, defaults and every record field are consumed semantics,
// not a replica. Record values (identities included) are compared in
// memory only; the detail carries counts, field names and classes.
const TFC_FIELDS = ['srNo', 'region', 'district', 'city', 'collegeId', 'collegeType', 'courseId',
  'collegeName', 'courseName', 'courseType', 'challanId', 'cnic', 'name', 'rollOrCode',
  'traineeName', 'guardianName', 'courseAbbreviation', 'paymentType', 'admissionTuitionRegFee',
  'pupilFee25Percent', 'pupilFee75Percent', 'instituteSecurity', 'otherFee', 'totalAmount',
  'headOfficeTotal', 'instituteTotal', 'expiryDate', 'accountNumber', 'challanCreatedBy',
  'challanStatus', 'challanPaymentDate'] as const;
export function compareTfc(publicData: unknown, source: any, bundleMs?: number): string {
  if (!Array.isArray(source?.data) || !Array.isArray(source?.rowMeta) || source.rowMeta.length !== source.data.length)
    return `private shadow metadata unavailable · ${metaLabel(source?.meta)}${readSecs(source, bundleMs)}`;
  const meta: ShadowRowMeta[] = source.rowMeta;
  const hidden = meta.filter((m) => m.hidden).length;
  const filtered = meta.filter((m) => !m.hidden && m.filtered).length;
  const pub: any[] = Array.isArray(publicData) ? publicData : [];
  const a = parseGoogleSheetRawToTfcChallans(pub) as any[];
  const b = parseGoogleSheetRawToTfcChallans(source.data) as any[];
  const d = diffRecords(a, b, TFC_FIELDS);
  // Reported, not gating: header shape (stray far columns widen the private
  // grid) and whether differing date text still means the same instant —
  // the current feed may serialise dates differently from sheet display.
  const headA: any[] = Array.isArray(pub[0]) ? pub[0] : [], headB: any[] = Array.isArray(source.data[0]) ? source.data[0] : [];
  let headerDiffs = 0;
  for (let i = 0; i < Math.max(headA.length, headB.length); i++)
    if (String(headA[i] ?? '') !== String(headB[i] ?? '')) headerDiffs++;
  let dateDiffs = 0, sameInstant = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    for (const f of ['expiryDate', 'challanPaymentDate']) if (a[i][f] !== b[i][f]) {
      dateDiffs++;
      const ta = new Date(a[i][f]).getTime(), tb = new Date(b[i][f]).getTime();
      if (!isNaN(ta) && ta === tb) sameInstant++;
    }
  const identity = (rows: any[], f: string) => new Set(rows.map((r) => r[f]).filter(Boolean)).size;
  return `private shadow ${d.first ? 'mismatch' : 'exact-consumed'} · records ${a.length}/${b.length}`
    + ` · identity challan ${identity(a, 'challanId')}/${identity(b, 'challanId')} cnic ${identity(a, 'cnic')}/${identity(b, 'cnic')}`
    + ` · rows ${pub.length}/${source.data.length} · hidden ${hidden} filtered ${filtered} (kept, as current feed)`
    + ` · header width ${headA.length}/${headB.length} diffs ${headerDiffs}`
    + (dateDiffs ? ` · date text diffs ${dateDiffs} (same instant ${sameInstant})` : '')
    + diffLabel(d) + ` · ${metaLabel(source.meta)}${readSecs(source, bundleMs)}`;
}
let tfcShadowStarted = false;
// Called after a successful public TFC load, un-awaited. Once per page
// session (reload to retest), no retry loop; a load with no session PIN
// makes no call and does not consume the one check.
export async function shadowTfc(publicData: unknown): Promise<void> {
  if (tfcShadowStarted) return;
  const pin = getSessionPin();
  if (!pin) return;
  tfcShadowStarted = true;
  const snapshot = JSON.parse(JSON.stringify(publicData));
  recordDataDetail('tfc', 'private shadow checking…');
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  try {
    const { json } = await appsScriptPost('readSources', { sources: ['tfc'], fresh: true }, { pin, signal: controller.signal });
    if (getSessionPin() !== pin) return; // locked/relogged mid-check: never rewrite cleared health
    const source = json?.sources?.['tfc'], duration = Date.now() - started;
    recordDataDetail('tfc', json?.success && source?.ok
      ? compareTfc(snapshot, source, duration) : unavailableLabel(source, duration));
  } catch {
    if (getSessionPin() === pin)
      recordDataDetail('tfc', `private shadow ${controller.signal.aborted ? 'timed out' : 'unavailable'} · meta unknown${secs(Date.now() - started)}`);
  } finally { clearTimeout(timer); }
}
