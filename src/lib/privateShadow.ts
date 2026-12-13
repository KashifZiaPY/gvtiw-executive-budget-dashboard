import { appsScriptPost, getSessionPin } from './appsScriptApi';
import { recordDataDetail } from './dataHealth';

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
    const { json } = await appsScriptPost('readSources', { sources: ['ns-own'] }, { pin, signal: controller.signal });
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
    const { json } = await appsScriptPost('readSources', { sources: eligible }, { pin, signal: controller.signal });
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
