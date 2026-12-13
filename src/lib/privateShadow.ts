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
export function compareGrids(publicGrid: string[][], privateGrid: unknown, rowMeta?: ShadowRowMeta[], durationMs?: number): string {
  const pub = canonicalGrid(publicGrid);
  if (!Array.isArray(privateGrid) || !Array.isArray(rowMeta) || rowMeta.length !== privateGrid.length) return 'private shadow v3 metadata unavailable';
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
    + (durationMs === undefined ? '' : ` · ${(durationMs / 1000).toFixed(1)}s`);
}
export async function shadowNsOwn(publicGrid: string[][]): Promise<void> {
  if (!getSessionPin()) return;
  recordDataDetail('ns-own', 'private shadow v3 checking…');
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const { json } = await appsScriptPost('readSources', { sources: ['ns-own'] }, { signal: controller.signal });
    const source = json?.sources?.['ns-own'];
    recordDataDetail('ns-own', json?.success && source?.ok
      ? compareGrids(publicGrid, source.grid, source.rowMeta, Date.now() - started)
      : 'private shadow unavailable');
  } catch { recordDataDetail('ns-own', 'private shadow unavailable'); }
  finally { clearTimeout(timer); }
}
