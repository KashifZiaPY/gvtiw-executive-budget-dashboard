import { appsScriptPost, getSessionPin } from './appsScriptApi';
import { recordDataDetail } from './dataHealth';

// Phase 6 shadow proof only: displayed data always remains the public feed.
// v2 diagnostic: metadata only in the result — row numbers, classes, counts
// and column letters. No cell figures are stored in Data Health.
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
export function gridHash(grid: string[][]): string {
  let h = 2166136261;
  const text = grid.map((r) => r.join('\u001f')).join('\u001e');
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
function cellCents(cell: string): number | null {
  if (!/^\(?-?[\d,]+(\.\d+)?\)?$/.test(cell) || !/\d/.test(cell)) return null;
  const negative = cell.startsWith('(') && cell.endsWith(')');
  const n = Number(cell.replace(/[(),]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) * (negative ? -1 : 1) : null;
}
export function gridNumericTotal(grid: string[][]): number {
  let cents = 0;
  for (const row of grid) for (const cell of row) cents += cellCents(cell) ?? 0;
  return cents;
}
const LABEL_COLS = [1, 2, 3];
// Columns NsOwnWorkingReportView actually consumes: labels B-D, original
// budget, receipt months+total (E-R), total budget, expenditure months,
// total expenditure and balance (W-AK).
const MONEY_COLS = [...Array(14).keys()].map((i) => i + 4).concat([...Array(15).keys()].map((i) => i + 22));
const colName = (c: number) => (c >= 26 ? String.fromCharCode(64 + Math.floor(c / 26)) : '') + String.fromCharCode(65 + (c % 26));
function cellClass(v: string): string {
  if (!v) return 'blank';
  if (/^[-–—]+$/.test(v)) return 'dash';
  const n = cellCents(v);
  return n === null ? 'text' : n === 0 ? 'zero' : 'number';
}
function similarity(a: string[], b: string[]): number {
  let score = 0;
  for (let c = 0; c <= 36; c++) {
    const x = a[c] || '', y = b[c] || '', label = LABEL_COLS.includes(c);
    if (x && y) score += x === y ? (label ? 12 : 2) : (label ? -12 : -3);
    else if (x || y) score -= label ? 2 : 0.25;
  }
  return score;
}
export function compareGrids(publicGrid: string[][], privateGrid: unknown, rowMeta?: ShadowRowMeta[]): string {
  const a = canonicalGrid(publicGrid);
  if (!Array.isArray(privateGrid) || !Array.isArray(rowMeta) || rowMeta.length !== privateGrid.length) return 'private shadow v2 metadata unavailable';
  const entries = privateGrid.map((r, i) => ({ row: canonicalRow(r), meta: rowMeta[i] })).filter((e) => e.row.some((c) => c !== ''));
  const b = entries.map((e) => e.row), n = a.length, m = b.length;
  const width = (g: string[][]) => Math.max(0, ...g.map((r) => r.length));
  const totals = gridNumericTotal(a) === gridNumericTotal(b) ? 'totals exact' : 'totals differ';
  // Ordered alignment: public rows as a subsequence of the private grid,
  // labels weighted heaviest, so coerced header cells still align.
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(-Infinity));
  const how: string[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(''));
  dp[0][0] = 0;
  for (let j = 1; j <= m; j++) { dp[0][j] = -j; how[0][j] = 'p'; }
  for (let i = 1; i <= n; i++) { dp[i][0] = -25 * i; how[i][0] = 'u'; }
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    let best = dp[i][j - 1] - 1, move = 'p'; // private row extra
    if (dp[i - 1][j] - 25 > best) { best = dp[i - 1][j] - 25; move = 'u'; } // public unmatched
    const sim = similarity(a[i - 1], b[j - 1]);
    if (sim > 0 && dp[i - 1][j - 1] + sim > best) { best = dp[i - 1][j - 1] + sim; move = 'm'; }
    dp[i][j] = best; how[i][j] = move;
  }
  const pairs: [number, number][] = [], extra: number[] = []; let unmatched = 0, i = n, j = m;
  while (i > 0 || j > 0) {
    const move = how[i][j];
    if (move === 'm') { pairs.unshift([i - 1, j - 1]); i--; j--; }
    else if (move === 'u') { unmatched++; i--; }
    else { extra.unshift(j - 1); j--; }
  }
  const byClass = (k: string) => extra.filter((e) => (entries[e].meta.hidden ? 'hidden' : entries[e].meta.filtered ? 'filtered' : 'visible') === k).map((e) => entries[e].meta.row);
  const list = (rows: number[]) => rows.length ? `${rows.length} [${rows.join(',')}]` : '0';
  let first = 'none', textDiffs = 0;
  for (const [x, y] of pairs) for (let c = 0; c < Math.max(a[x].length, b[y].length); c++) {
    if ((a[x][c] || '') !== (b[y][c] || '')) {
      if ([...LABEL_COLS, ...MONEY_COLS].includes(c)) textDiffs++;
      if (first === 'none') first = `sheet R${entries[y].meta.row} ${colName(c)} ${cellClass(a[x][c] || '')}/${cellClass(b[y][c] || '')}`;
    }
  }
  const labelDiff = LABEL_COLS.filter((c) => pairs.some(([x, y]) => (a[x][c] || '') !== (b[y][c] || '')));
  const moneyDiff = MONEY_COLS.filter((c) => pairs.some(([x, y]) => (cellCents(a[x][c] || '') ?? 0) !== (cellCents(b[y][c] || '') ?? 0)));
  const grand = [...pairs].reverse().find(([x]) => LABEL_COLS.some((c) => (a[x][c] || '').toLowerCase().includes('grand total')));
  const grandText = !grand ? 'grand not found'
    : LABEL_COLS.every((c) => (a[grand[0]][c] || '') === (b[grand[1]][c] || '')) && MONEY_COLS.every((c) => (cellCents(a[grand[0]][c] || '') ?? 0) === (cellCents(b[grand[1]][c] || '') ?? 0))
      ? 'grand exact' : 'grand differs';
  const exact = !extra.length && !unmatched && first === 'none';
  return `private shadow v2 ${exact ? 'exact' : 'mismatch'} · rows ${n}/${m} · width ${width(a)}/${width(b)} · ${totals} · extra hidden ${list(byClass('hidden'))} filtered ${list(byClass('filtered'))} visible ${list(byClass('visible'))} · unmatched public ${unmatched} · first diff ${first} · consumed labels ${labelDiff.length ? `differ ${labelDiff.map(colName).join(',')}` : 'exact'} · money cols ${MONEY_COLS.length - moneyDiff.length}/${MONEY_COLS.length} numeric exact${moneyDiff.length ? ` differ ${moneyDiff.map(colName).join(',')}` : ''} · consumed text diffs ${textDiffs} · ${grandText} · hash ${gridHash(a)}/${gridHash(b)}`;
}
export async function shadowNsOwn(publicGrid: string[][]): Promise<void> {
  if (!getSessionPin()) return;
  try {
    const { json } = await appsScriptPost('readSources', { sources: ['ns-own'] });
    const source = json?.sources?.['ns-own'];
    recordDataDetail('ns-own', json?.success && source?.ok ? compareGrids(publicGrid, source.grid, source.rowMeta) : 'private shadow unavailable');
  } catch { recordDataDetail('ns-own', 'private shadow unavailable'); }
}
