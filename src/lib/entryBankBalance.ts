import { getDataHealth } from './dataHealth';

/** Opening/receipts for the voucher-entry bank balance.
 * Live means BOTH: Phase 2 health says this CashBook is live, and a cached
 * state with finite figures exists. Then the CashBook figures are used
 * exactly — no seed floor/maximum, so a sheet correction can go down.
 * Otherwise the caller's seed is returned and must be labelled fallback. */
export function entryBankOpeningReceipts(bankKey: string, seedOpening: number, seedReceipts: number): { opening: number; receipts: number; live: boolean } {
  try {
    const health = getDataHealth().find((s) => s.id === `cashbook-${bankKey}`);
    const cached = JSON.parse(localStorage.getItem('gvtiw_live_cashbook_states_v3') || 'null');
    const st = cached?.[bankKey];
    if (health?.state === 'live' && st && Number.isFinite(Number(st.openingBalance)) && Number.isFinite(Number(st.totalReceipts))) {
      return { opening: Number(st.openingBalance), receipts: Number(st.totalReceipts), live: true };
    }
  } catch {}
  return { opening: seedOpening || 0, receipts: seedReceipts || 0, live: false };
}
