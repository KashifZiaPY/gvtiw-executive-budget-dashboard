import { appsScriptPost, getSessionPin } from './appsScriptApi';
import { recordDataDetail } from './dataHealth';

// Phase 6 shadow proof only: displayed data always remains the public feed.
export function canonicalGrid(grid: unknown): string[][] {
  if (!Array.isArray(grid)) return [];
  return grid.map((r) => {
    const row = Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : [];
    while (row.length && row[row.length - 1] === '') row.pop();
    return row;
  }).filter((r) => r.some((c) => c !== ''));
}
export function gridHash(grid: string[][]): string {
  let h = 2166136261;
  const text = grid.map((r) => r.join('\u001f')).join('\u001e');
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
export function gridNumericTotal(grid: string[][]): number {
  let cents = 0;
  for (const row of grid) for (const cell of row) {
    if (!/^\(?-?[\d,]+(\.\d+)?\)?$/.test(cell) || !/\d/.test(cell)) continue;
    const negative = cell.startsWith('(') && cell.endsWith(')');
    const n = Number(cell.replace(/[(),]/g, ''));
    if (Number.isFinite(n)) cents += Math.round(n * 100) * (negative ? -1 : 1);
  }
  return cents;
}
export function compareGrids(publicGrid: string[][], privateGrid: unknown): string {
  const a = canonicalGrid(publicGrid), b = canonicalGrid(privateGrid);
  const width = (g: string[][]) => Math.max(0, ...g.map((r) => r.length));
  const totals = gridNumericTotal(a) === gridNumericTotal(b) ? 'totals exact' : 'totals differ';
  if (JSON.stringify(a) === JSON.stringify(b)) return `private shadow exact · ${a.length} rows · width ${width(a)} · hash ${gridHash(a)} · ${totals}`;
  let first = '';
  outer: for (let r = 0; r < Math.max(a.length, b.length); r++) for (let c = 0; c < Math.max(a[r]?.length || 0, b[r]?.length || 0); c++) if ((a[r]?.[c] || '') !== (b[r]?.[c] || '')) { first = ` · first R${r + 1}C${c + 1}`; break outer; }
  return `private shadow mismatch · rows ${a.length}/${b.length} · width ${width(a)}/${width(b)} · hash ${gridHash(a)}/${gridHash(b)} · ${totals}${first}`;
}
export async function shadowNsOwn(publicGrid: string[][]): Promise<void> {
  if (!getSessionPin()) return;
  try {
    const { json } = await appsScriptPost('readSources', { sources: ['ns-own'] });
    const source = json?.sources?.['ns-own'];
    recordDataDetail('ns-own', json?.success && source?.ok ? compareGrids(publicGrid, source.grid) : 'private shadow unavailable');
  } catch { recordDataDetail('ns-own', 'private shadow unavailable'); }
}
