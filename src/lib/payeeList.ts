import { useEffect, useReducer } from 'react';
import { MASTER_PAYEE_LIST, PayeeRecord } from '../data/voucherMasterLists';
import { appsScriptPost, isGuestSession } from './appsScriptApi';
import { recordDataProblem, recordDataSuccess } from './dataHealth';

// =============================================================
// LIVE PAYEE LIST — fetched from the Apps Script backend action
// "getPayeeList", which reads the Payment Approval-Form sheet's
// Head-Approval tab (Suppliers F, NTN G, CNIC H, from row 3 down).
// The built-in MASTER_PAYEE_LIST remains the instant fallback:
// it is what renders first, and what stays if the fetch fails,
// returns nothing usable, or the backend action is unavailable.
// =============================================================

// A guest (view-only) session never fetches payee identifiers and
// never sees them: it gets the built-in names with NTN/CNIC stripped.
// (The bundled list itself no longer carries identifier values; the
// strip is kept explicit so a live admin list can never leak into a
// guest session.)
const STRIPPED_FALLBACK_PAYEES: PayeeRecord[] = MASTER_PAYEE_LIST.map((p) => ({
  name: p.name,
  ntn: '',
  cnic: '',
}));

let livePayees: PayeeRecord[] | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function getPayeeListSnapshot(): PayeeRecord[] {
  if (isGuestSession()) return STRIPPED_FALLBACK_PAYEES;
  return livePayees ?? MASTER_PAYEE_LIST;
}

/** Drop the in-memory live list (called when the session locks). */
export function resetPayeeListCache(): void {
  livePayees = null;
}

function sanitizePayees(raw: unknown): PayeeRecord[] | null {
  if (!Array.isArray(raw)) return null;
  const out: PayeeRecord[] = [];
  const seen = new Set<string>();
  for (const r of raw as Array<Record<string, unknown>>) {
    const name = String(r?.name ?? '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      ntn: String(r?.ntn ?? '').trim(),
      cnic: String(r?.cnic ?? '').trim(),
    });
  }
  return out.length > 0 ? out : null;
}

export function refreshPayeeList(): Promise<void> {
  if (inflight) return inflight;
  // Guests never fetch payee identifiers.
  if (isGuestSession()) return Promise.resolve();
  inflight = (async () => {
    try {
      const res = await appsScriptPost('getPayeeList', {});
      if (!res.ok) { recordDataProblem('payees', { seed: true, error: 'Payee backend unavailable' }); return; }
      const json = res.json;
      const clean = sanitizePayees(json?.payees ?? json?.data?.payees);
      if (clean) {
        livePayees = clean; recordDataSuccess('payees', clean.length);
        listeners.forEach((fn) => fn());
      }
    } catch (err) { recordDataProblem('payees', { seed: true, error: err });
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Reactive payee list: built-in snapshot first, live sheet list when loaded. */
export function usePayeeList(): PayeeRecord[] {
  const [, forceRender] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    listeners.add(forceRender);
    void refreshPayeeList();
    return () => {
      listeners.delete(forceRender);
    };
  }, []);
  return getPayeeListSnapshot();
}
