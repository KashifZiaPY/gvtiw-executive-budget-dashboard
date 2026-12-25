import React, { useEffect, useState } from 'react';
import { Ban, X } from 'lucide-react';
import type { MasterVoucher } from '../data/cashBookData';
import { appsScriptPost, isGuestSession } from '../lib/appsScriptApi';
import { fetchLiveCashBookFromGoogleSheet, refreshAfterSave } from '../lib/apiEngine';
import { isCancelledVoucher } from '../lib/voucherStatus';
import { formatPKR } from '../lib/formatters';
import { parseDateToTimestamp, resolveKnownBankKey } from '../lib/reportingEngine';
import { isBankChargeVoucher } from './BankChargeModal';
import { isRealChequeNo, usePaymentEvidenceIndex, type EvidenceRecord } from '../lib/paymentEvidence';

// =============================================================
// CANCEL UNPAID VOUCHER — admin/master only (the backend action
// sits below the master-PIN gate; hiding this from guests is
// presentation only). "Unpaid" is not in the data, so it is the
// admin's explicit attestation here, with a typed reason and the
// voucher number re-typed. The row is retained CANCELLED with its
// original values, the CashBook legs are removed server-side and
// the reason/date go to the Audit Log. Nothing is optimistic:
// success is shown only from the backend's verified reply, then
// a fresh public core + switched-heads read replaces local caches.
//
// One requestId per voucher, kept in session storage until the
// outcome is known: a lost response is exactly when the backend's
// same-request replay/resume is needed, and the client never
// auto-retries a mutation.
// =============================================================

const keyFor = (srNo: number) => `gvtiw_cancel_request_${srNo}`;
function requestIdFor(srNo: number): string {
  try {
    const kept = sessionStorage.getItem(keyFor(srNo));
    if (kept && /^[A-Za-z0-9-]{16,64}$/.test(kept)) return kept;
    const id = (crypto.randomUUID ? crypto.randomUUID() : `cancel-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);
    sessionStorage.setItem(keyFor(srNo), id);
    return id;
  } catch {
    return `cancel-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  }
}
function clearRequestId(srNo: number) { try { sessionStorage.removeItem(keyFor(srNo)); } catch {} }

// Unknown-outcome resume: the exact request (reason + the screen
// fingerprint fields, never NTN/CNIC) is kept in THIS browser session
// until the outcome is known, so closing the dialog does not lose it.
// Re-entering the same voucher number at the Admin door offers the
// same request again — never a fresh cancellation.
export interface PendingCancel { requestId: string; reason: string; voucher: MasterVoucher }
const pendingKey = (srNo: number) => `gvtiw_cancel_pending_${srNo}`;
function savePending(v: MasterVoucher, reason: string, requestId: string) {
  try {
    const { ntnCnic, preEntryBalance, ...safe } = v as MasterVoucher & Record<string, unknown>;
    sessionStorage.setItem(pendingKey(v.srNo), JSON.stringify({ requestId, reason, voucher: safe }));
  } catch {}
}
export function readPendingCancel(srNo: number): PendingCancel | null {
  try {
    const raw = sessionStorage.getItem(pendingKey(srNo));
    const p = raw ? JSON.parse(raw) : null;
    return p && p.voucher && p.voucher.srNo === srNo && typeof p.reason === 'string' ? p : null;
  } catch { return null; }
}
function clearPending(srNo: number) { try { sessionStorage.removeItem(pendingKey(srNo)); } catch {} }

export const CancelVoucherModal: React.FC<{
  voucher: MasterVoucher;
  onClose: () => void;
  onCancelled?: (v: MasterVoucher) => void;
  /** Same-request resume after an unknown outcome: reason is the
   *  original one, locked, and a tombstoned row may re-enter. */
  resumeReason?: string;
}> = ({ voucher: v, onClose, onCancelled, resumeReason }) => {
  const [unpaid, setUnpaid] = useState(false);
  const [reason, setReason] = useState(resumeReason || '');
  const [confirmNo, setConfirmNo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unknown, setUnknown] = useState(false);
  const [done, setDone] = useState('');

  const hidden = isGuestSession() || (isCancelledVoucher(v) && resumeReason === undefined);
  // Close on Escape key — never while a cancel request is in flight;
  // Escape only dismisses, it never confirms the cancellation.
  useEffect(() => {
    if (hidden) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hidden, busy, onClose]);

  if (hidden) return null;

  const reasonOk = reason.trim().length >= 10 && reason.trim().length <= 500;
  const confirmOk = confirmNo.trim().toUpperCase() === (v.voucherNo || '').trim().toUpperCase() && !!v.voucherNo;
  const ready = unpaid && reasonOk && confirmOk && !busy && !done;

  const submit = async () => {
    if (!ready) return;
    setBusy(true); setError('');
    const requestId = requestIdFor(v.srNo);
    savePending(v, reason.trim(), requestId);
    try {
      const res = await appsScriptPost('cancelUnpaidVoucher', {
        srNo: v.srNo,
        voucherNo: v.voucherNo,
        confirmVoucherNo: confirmNo.trim(),
        unpaidConfirmed: true,
        reason: reason.trim(),
        requestId,
        // Anti-stale-screen fingerprint: exactly what this screen showed.
        expected: {
          bankAccount: v.bankAccount,
          accountHead: v.accountHead,
          status: v.entryStatus,
          chequeAmountNet: v.chequeAmountNet,
          praTaxAmount: v.praAmount,
          incomeTaxAmount: v.incomeTaxAmount,
          billAmountGross: v.billAmountGross,
        },
      });
      const json = res.json;
      if (!res.ok || !json || typeof json.success !== 'boolean') {
        setUnknown(true);
        setError('Outcome unknown — the server reply was not readable. Do not book this voucher again and do not start a new cancellation. Press "Check the same request" to replay this exact request safely, or close and type the same voucher number at Admin Operations → More → Cancel Unpaid Voucher in this browser session — the same request is kept. Check the Sheet/Audit Log first if unsure.');
        return;
      }
      if (json.success) {
        clearRequestId(v.srNo); clearPending(v.srNo);
        // Update the one cached row's status only: never delete it,
        // never add a deleted serial, no local head arithmetic — the
        // engines recompute from status and the fresh reads below
        // replace the caches with the sheet's own truth.
        try {
          const raw = localStorage.getItem('gvtiw_live_vouchers_v3');
          const list = raw ? JSON.parse(raw) : null;
          if (Array.isArray(list)) {
            localStorage.setItem('gvtiw_live_vouchers_v3', JSON.stringify(
              list.map((x: MasterVoucher) => x.srNo === v.srNo ? { ...x, entryStatus: 'CANCELLED' } : x)));
          }
          window.dispatchEvent(new Event('gvtiw_vouchers_updated'));
        } catch {}
        onCancelled?.({ ...v, entryStatus: 'CANCELLED' });
        void (async () => {
          // Fresh reads only after a cancellation: the memo must never
          // answer with the pre-cancel voucher list or CashBook legs.
          try { await fetchLiveCashBookFromGoogleSheet({ fresh: true }); } catch {}
          refreshAfterSave();
        })();
        setDone(`${v.voucherNo} is CANCELLED — Not Paid. The row is retained with its original values, ${json.legsRemoved ?? ''} CashBook leg(s) removed, reason and date in the Audit Log. Figures are refreshing from the Sheet now; verify the Dashboard, CashBook and Data Health before presenting any report.`);
        return;
      }
      // Definitive refusal / rolled back: a later attempt is a new
      // request. Inconsistent/in-progress keeps this requestId, because
      // recovery is replaying the same request, never a fresh one.
      if (json.code !== 'CANCEL_INCONSISTENT' && json.code !== 'CANCEL_IN_PROGRESS') { clearRequestId(v.srNo); clearPending(v.srNo); }
      else setUnknown(true);
      setError(json.message || 'The server refused this cancellation. Nothing was changed.');
    } catch {
      setUnknown(true);
      setError('Outcome unknown — the request did not return. Do not book this voucher again and do not start a new cancellation. Press "Check the same request" to replay this exact request safely, or close and type the same voucher number at Admin Operations → More → Cancel Unpaid Voucher in this browser session — the same request is kept. Check the Sheet/Audit Log first if unsure.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-label="Cancel unpaid voucher">
      <div className="max-h-[92vh] w-full max-w-lg overflow-auto rounded-2xl bg-white p-6 text-slate-900 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <h3 className="text-lg font-extrabold text-rose-700 flex items-center gap-2"><Ban size={20} /> Cancel Unpaid Voucher</h3>
          <button onClick={onClose} aria-label="Close" className="rounded-lg border p-2 cursor-pointer"><X size={18} /></button>
        </div>
        <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm font-semibold space-y-1">
          <div><span className="font-mono font-extrabold">{v.voucherNo}</span> · Sr.# {v.srNo} · {v.chequeDate || v.billDate}</div>
          <div>{v.payeeName}</div>
          <div className="text-slate-600">{v.accountHead} · {v.bankAccount}</div>
          <div>Gross {formatPKR(v.billAmountGross)} · Net {formatPKR(v.chequeAmountNet)}
            {v.incomeTaxAmount > 0 ? ` · Income tax ${formatPKR(v.incomeTaxAmount)}` : ''}
            {v.praAmount > 0 ? ` · PRA ${formatPKR(v.praAmount)}` : ''}</div>
        </div>
        {resumeReason !== undefined && !done && (
          <p className="mt-3 rounded-xl border-2 border-amber-600 bg-amber-50 p-3 text-sm font-bold text-amber-950">
            Unfinished request from this browser session. This replays the SAME request with its original reason — it is not a new cancellation. Re-confirm below to check it.
          </p>
        )}
        {done ? (
          <>
            <p className="mt-4 rounded-xl border-2 border-emerald-600 bg-emerald-50 p-3 text-sm font-bold text-emerald-950">{done}</p>
            <button onClick={onClose} className="mt-4 px-4 py-2 rounded-xl bg-emerald-700 text-white text-sm font-bold cursor-pointer">Close</button>
          </>
        ) : (
          <>
            <p className="mt-3 text-sm font-semibold">
              Permanent. The voucher row stays with its original Sr.#, number and amounts, marked
              <b> CANCELLED — Not Paid</b>; its CashBook legs are removed and balances recalculated;
              it leaves every figure, report, print and tax statement, and can never be amended,
              deleted, re-posted or printed as a PAF again. The reason and date go to the Audit Log.
              A cancelled latest voucher also locks LIFO deletion beneath it.
            </p>
            <label className="mt-4 flex items-start gap-2 text-sm font-bold">
              <input type="checkbox" checked={unpaid} onChange={(e) => setUnpaid(e.target.checked)} className="mt-1" />
              <span>I confirm this voucher was NOT paid — no cheque was issued or honoured for it.</span>
            </label>
            <label className="mt-4 block text-sm font-bold">Reason (kept in the Audit Log)
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} disabled={resumeReason !== undefined}
                placeholder="e.g. Director Office did not pay due to low budget; advised payment from own source."
                className="mt-1 w-full rounded-xl border border-slate-300 p-2 text-sm font-semibold outline-none focus:border-rose-500" />
              <span className="text-[11px] font-semibold text-slate-500">{reason.trim().length}/500 — at least 10 characters</span>
            </label>
            <label className="mt-3 block text-sm font-bold">Type the voucher number to confirm
              <input value={confirmNo} onChange={(e) => setConfirmNo(e.target.value)} placeholder={v.voucherNo}
                className="mt-1 w-full rounded-xl border border-slate-300 p-2 font-mono text-sm font-bold outline-none focus:border-rose-500" />
            </label>
            {error && <p role="alert" className="mt-3 rounded-xl border-2 border-rose-600 bg-rose-50 p-3 text-sm font-bold text-rose-950">{error}</p>}
            <div className="mt-5 flex gap-2">
              <button onClick={submit} disabled={!ready}
                className="px-4 py-2.5 rounded-xl bg-rose-700 text-white text-sm font-extrabold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
                {busy ? 'Cancelling…' : unknown ? 'Check the same request' : 'Cancel this unpaid voucher'}
              </button>
              <button onClick={onClose} disabled={busy} className="px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-bold cursor-pointer">Back</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

// =============================================================
// THE ONE CANCEL DOOR (2026-12-16, Kashif: a cancel button on
// every voucher is confusing and a security risk). Row buttons are
// gone from Voucher Matrix and the Admin registry. Cancellation is
// rare and permanent, so it lives only at Admin Operations (Master
// PIN console; guests are refused there and by the backend gate)
// → More → Cancel Unpaid Voucher, and the voucher is found by
// typing its EXACT number — no dropdown to browse or misclick, no
// partial search. The list is read fresh when the door opens and
// the door fails closed if that read fails: nobody cancels from a
// stale cache or seed. Frontend blockers below only explain early;
// the backend preflight (master gate, exact Sr.#/number, status,
// fingerprint, bank charge, evidence, legs, journal) is unchanged
// and remains the authority. Nothing here guesses "paid": a real
// cheque number is a warning to check the bank, AAA cheque text is
// placeholder, and unpaid stays the admin's explicit attestation.
// No re-PIN: the console is already Master-PIN unlocked and every
// backend request carries that gate; re-typing the same PIN in the
// same session adds friction without a second factor — locking the
// console is the real control.
// =============================================================

export interface CancelLookup {
  voucher: MasterVoucher | null;
  blockers: string[];
  warnings: string[];
  pending: PendingCancel | null;
}

export function evaluateCancelLookup(
  vouchers: MasterVoucher[],
  input: string,
  evidence: EvidenceRecord[] | null,
  now: Date = new Date(),
  pendingFor: (srNo: number) => PendingCancel | null = readPendingCancel
): CancelLookup {
  const wanted = String(input || '').trim().toUpperCase().replace(/\s+/g, ' ');
  const none = (blockers: string[]): CancelLookup => ({ voucher: null, blockers, warnings: [], pending: null });
  if (!wanted) return none(['Type the exact voucher number.']);
  const hits = (vouchers || []).filter(
    (v) => String(v.voucherNo || '').trim().toUpperCase().replace(/\s+/g, ' ') === wanted
  );
  if (!hits.length) return none([`No voucher with the exact number "${input.trim()}" in the fresh list. Check the number — partial numbers are never guessed.`]);
  if (hits.length > 1) return none([`${hits.length} rows carry this exact voucher number (Sr.# ${hits.map((v) => v.srNo).join(', ')}). Resolve the duplicate first (see Exceptions); nothing can be cancelled until the number is unique.`]);
  const v = hits[0];
  const pending = pendingFor(v.srNo);
  if (pending && String(pending.voucher.voucherNo || '').trim().toUpperCase() === wanted) {
    return { voucher: pending.voucher, blockers: [], warnings: ['An unfinished cancellation request for this voucher is kept in this browser session. Continuing replays that same request — never a new one.'], pending };
  }
  const blockers: string[] = [];
  const warnings: string[] = [];
  if ((vouchers || []).some((x) => x !== v && x.srNo === v.srNo))
    blockers.push(`Sr.# ${v.srNo} is duplicated in the registry. Resolve the duplicate first (see Exceptions).`);
  if (isCancelledVoucher(v))
    blockers.push('Already CANCELLED — Not Paid. It is a permanent audit record; there is nothing to cancel again.');
  if (isBankChargeVoucher(v))
    blockers.push('This is a bank charge (direct debit). The backend refuses cancelling bank charges — amend it instead if it is wrong.');
  const status = String(v.entryStatus || '').trim();
  if (!isCancelledVoucher(v) && !/^(new|updated)$/i.test(status))
    blockers.push(`Status is "${status || 'blank'}". Only a New or Updated voucher can be cancelled; check the row first.`);
  const bankKey = resolveKnownBankKey(v.bankAccount);
  if (!bankKey)
    blockers.push(`Bank account "${(v.bankAccount || '').trim() || 'blank'}" is not a known account. Fix the voucher row first; the bank is never guessed.`);
  if (!((v.chequeAmountNet || 0) > 0 || (v.incomeTaxAmount || 0) > 0 || (v.praAmount || 0) > 0))
    blockers.push('No net, income-tax or PRA amount — there are no CashBook legs to cancel. Check the row first.');
  if (evidence === null)
    blockers.push('Payment-evidence index could not be read, so this door stays closed. Retry when it loads; the backend would refuse a voucher with evidence in any case.');
  else if (evidence.some((r) => String(r.voucherNo || '').trim().toUpperCase() === wanted))
    blockers.push('Signed-cheque payment evidence is on file for this voucher. The backend refuses cancelling it — evidence means a cheque was signed; investigate, do not cancel.');
  else
    warnings.push('No payment evidence on file in the index. That alone does NOT prove the voucher was unpaid.');

  const realCheques = [
    ['net', v.chequeNoNet], ['income tax', v.chequeNoIncomeTax], ['PRA', v.chequeNoPra],
  ].filter(([, n]) => isRealChequeNo(n as string, v.bankAccount));
  if (bankKey === 'AA')
    warnings.push('AAA: cheque text on the voucher is placeholder only (the Director Office pays AAA with its own cheque numbers). Confirm with the Director Office record that this was not paid.');
  else if (realCheques.length)
    warnings.push(`Real cheque number(s) recorded (${realCheques.map(([k, n]) => `${k} ${n}`).join(', ')}). A number does not prove payment either way — check the cheque book / bank statement first. If any cheque was issued or honoured, do NOT cancel.`);
  const legs = [v.chequeAmountNet, v.incomeTaxAmount, v.praAmount].filter((n) => (n || 0) > 0).length;
  if (legs > 1)
    warnings.push(`Multi-leg voucher: all ${legs} CashBook legs (net / income tax / PRA) are removed together. Tax legs cannot be cancelled separately.`);
  const maxSr = (vouchers || []).reduce((m, x) => Math.max(m, x.srNo || 0), 0);
  if (v.srNo === maxSr)
    warnings.push('This is the LATEST voucher. Cancelling it also locks LIFO deletion beneath it, permanently.');
  else
    warnings.push('Not the latest voucher: balances after it are recalculated and every report covering its date changes. Prints already issued will differ.');
  const ts = parseDateToTimestamp(v.chequeDate) || parseDateToTimestamp(v.billDate);
  if (ts) {
    const d = new Date(ts);
    if (d.getFullYear() * 12 + d.getMonth() < now.getFullYear() * 12 + now.getMonth())
      warnings.push('Prior-month voucher. The app has no closed-month flag, so nothing here can prove the month is open — if that month was already reported or closed, take approval first.');
  } else {
    warnings.push('No parseable cheque or bill date on the voucher. The backend preflight may refuse it; check the row.');
  }
  warnings.push('Take a full backup first and do not cancel while a backup or another entry is running. The server verifies the exact legs and account summary and refuses anything that does not prove — for every account, PF included; a refusal changes nothing.');
  return { voucher: v, blockers, warnings, pending: null };
}

export const CancelVoucherDoor: React.FC<{
  onClose: () => void;
  onCancelled?: (v: MasterVoucher) => void;
  onFreshVouchers?: (v: MasterVoucher[]) => void;
  lastBackupTimestamp?: string | null;
  /** Test seams only; production reads fresh and uses the live index. */
  loadFresh?: () => Promise<{ success: boolean; vouchers: MasterVoucher[] }>;
  evidenceOverride?: EvidenceRecord[] | null;
}> = ({ onClose, onCancelled, onFreshVouchers, lastBackupTimestamp, loadFresh, evidenceOverride }) => {
  const [fresh, setFresh] = useState<MasterVoucher[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [input, setInput] = useState('');
  const [lookup, setLookup] = useState<CancelLookup | null>(null);
  const [confirming, setConfirming] = useState(false);
  const evidenceIndex = usePaymentEvidenceIndex();
  const evidence = evidenceOverride !== undefined ? evidenceOverride : evidenceIndex.records;

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        // Fail-closed fresh read: bypass memo/cooldown/backend cache,
        // so nobody cancels from a stale list (Build B private route).
        const res = loadFresh ? await loadFresh() : await fetchLiveCashBookFromGoogleSheet({ fresh: true });
        if (!alive) return;
        if (!res.success || !Array.isArray(res.vouchers)) {
          setLoadError('The fresh voucher list could not be read, so this door stays closed. Nobody cancels from a stale cache — check the connection / Data Health and reopen.');
          return;
        }
        setFresh(res.vouchers);
        onFreshVouchers?.(res.vouchers);
      } catch {
        if (alive) setLoadError('The fresh voucher list could not be read, so this door stays closed. Nobody cancels from a stale cache — check the connection / Data Health and reopen.');
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Close on Escape key — lookup step only; while confirming,
  // CancelVoucherModal owns Escape and its in-flight guard.
  useEffect(() => {
    if (confirming || isGuestSession()) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirming, onClose]);

  if (isGuestSession()) return null;
  if (confirming && lookup?.voucher) {
    return (
      <CancelVoucherModal
        voucher={lookup.voucher}
        resumeReason={lookup.pending ? lookup.pending.reason : undefined}
        onClose={onClose}
        onCancelled={onCancelled}
      />
    );
  }
  const v = lookup?.voucher;
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-label="Cancel unpaid voucher">
      <div className="max-h-[92vh] w-full max-w-lg overflow-auto rounded-2xl bg-white p-6 text-slate-900 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <h3 className="text-lg font-extrabold text-rose-700 flex items-center gap-2"><Ban size={20} /> Cancel Unpaid Voucher</h3>
          <button onClick={onClose} aria-label="Close" className="rounded-lg border p-2 cursor-pointer"><X size={18} /></button>
        </div>
        <p className="mt-2 text-sm font-semibold text-slate-600">
          Rare and permanent. Type the exact voucher number — there is no list to pick from.
          {lastBackupTimestamp ? ` Last backup recorded: ${lastBackupTimestamp}.` : ''}
        </p>
        {loadError ? (
          <p role="alert" className="mt-4 rounded-xl border-2 border-rose-600 bg-rose-50 p-3 text-sm font-bold text-rose-950">{loadError}</p>
        ) : !fresh ? (
          <p className="mt-4 text-sm font-bold text-slate-600">Reading the fresh voucher list…</p>
        ) : (
          <form
            className="mt-4"
            onSubmit={(e) => { e.preventDefault(); setLookup(evaluateCancelLookup(fresh, input, evidence)); }}
          >
            <label className="block text-sm font-bold" htmlFor="cancel-voucher-number">Exact voucher number
              <input
                id="cancel-voucher-number" autoFocus autoComplete="off" spellCheck={false}
                value={input}
                onChange={(e) => { setInput(e.target.value); setLookup(null); }}
                placeholder="e.g. AA-DEC26-003"
                className="mt-1 w-full rounded-xl border border-slate-300 p-2.5 font-mono text-sm font-bold outline-none focus:border-rose-500"
              />
            </label>
            <button type="submit" disabled={!input.trim()}
              className="mt-3 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-extrabold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
              Find this exact voucher
            </button>
            {evidenceOverride === undefined && evidenceIndex.failed && (
              <button type="button" onClick={() => void evidenceIndex.refresh()}
                className="mt-3 ml-2 px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-bold cursor-pointer">
                Retry evidence check
              </button>
            )}
          </form>
        )}
        {lookup && v && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm font-semibold space-y-1">
            <div><span className="font-mono font-extrabold">{v.voucherNo}</span> · Sr.# {v.srNo} · {v.chequeDate || v.billDate} · Status {v.entryStatus || 'blank'}</div>
            <div>{v.payeeName}</div>
            <div className="text-slate-600">{v.accountHead} · {v.bankAccount}</div>
            <div className="text-slate-600">{v.description}</div>
            <div>Gross {formatPKR(v.billAmountGross)} · Net {formatPKR(v.chequeAmountNet)}
              {v.incomeTaxAmount > 0 ? ` · Income tax ${formatPKR(v.incomeTaxAmount)}` : ''}
              {v.praAmount > 0 ? ` · PRA ${formatPKR(v.praAmount)}` : ''}</div>
            <div className="text-slate-600">
              Bill {v.billNo || '—'}{v.billDate ? ` (${v.billDate})` : ''} · Cheque text: net {v.chequeNoNet || '—'}
              {v.chequeNoIncomeTax ? ` · IT ${v.chequeNoIncomeTax}` : ''}{v.chequeNoPra ? ` · PRA ${v.chequeNoPra}` : ''}
            </div>
          </div>
        )}
        {lookup?.blockers.map((b) => (
          <p key={b} role="alert" className="mt-3 rounded-xl border-2 border-rose-600 bg-rose-50 p-3 text-sm font-bold text-rose-950">{b}</p>
        ))}
        {lookup && !lookup.blockers.length && lookup.warnings.map((w) => (
          <p key={w} className="mt-2 rounded-xl border border-amber-500 bg-amber-50 p-2.5 text-[13px] font-semibold text-amber-950">⚠ {w}</p>
        ))}
        {lookup && v && !lookup.blockers.length && (
          <button onClick={() => setConfirming(true)}
            className="mt-4 px-4 py-2.5 rounded-xl bg-rose-700 text-white text-sm font-extrabold cursor-pointer">
            {lookup.pending ? 'Check the same request' : 'Continue — this is the unpaid voucher'}
          </button>
        )}
      </div>
    </div>
  );
};
