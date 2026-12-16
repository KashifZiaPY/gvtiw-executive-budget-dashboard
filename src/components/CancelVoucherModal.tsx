import React, { useState } from 'react';
import { Ban, X } from 'lucide-react';
import type { MasterVoucher } from '../data/cashBookData';
import { appsScriptPost, isGuestSession } from '../lib/appsScriptApi';
import { fetchLiveCashBookFromGoogleSheet, refreshSwitchedHeadsAfterSave } from '../lib/apiEngine';
import { isCancelledVoucher } from '../lib/voucherStatus';
import { formatPKR } from '../lib/formatters';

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

export const CancelVoucherModal: React.FC<{
  voucher: MasterVoucher;
  onClose: () => void;
  onCancelled?: (v: MasterVoucher) => void;
}> = ({ voucher: v, onClose, onCancelled }) => {
  const [unpaid, setUnpaid] = useState(false);
  const [reason, setReason] = useState('');
  const [confirmNo, setConfirmNo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unknown, setUnknown] = useState(false);
  const [done, setDone] = useState('');

  if (isGuestSession() || isCancelledVoucher(v)) return null;

  const reasonOk = reason.trim().length >= 10 && reason.trim().length <= 500;
  const confirmOk = confirmNo.trim().toUpperCase() === (v.voucherNo || '').trim().toUpperCase() && !!v.voucherNo;
  const ready = unpaid && reasonOk && confirmOk && !busy && !done;

  const submit = async () => {
    if (!ready) return;
    setBusy(true); setError('');
    const requestId = requestIdFor(v.srNo);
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
        setError('Outcome unknown — the server reply was not readable. Do not re-enter this voucher and do not start a new cancellation. Press "Check the same request" to replay this exact request safely, or check the Sheet/Audit Log first.');
        return;
      }
      if (json.success) {
        clearRequestId(v.srNo);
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
          try { await fetchLiveCashBookFromGoogleSheet(); } catch {}
          await refreshSwitchedHeadsAfterSave();
        })();
        setDone(`${v.voucherNo} is CANCELLED — Not Paid. The row is retained with its original values, ${json.legsRemoved ?? ''} CashBook leg(s) removed, reason and date in the Audit Log. Figures are refreshing from the Sheet now; verify the Dashboard, CashBook and Data Health before presenting any report.`);
        return;
      }
      // Definitive refusal / rolled back: a later attempt is a new
      // request. Inconsistent/in-progress keeps this requestId, because
      // recovery is replaying the same request, never a fresh one.
      if (json.code !== 'CANCEL_INCONSISTENT' && json.code !== 'CANCEL_IN_PROGRESS') clearRequestId(v.srNo);
      else setUnknown(true);
      setError(json.message || 'The server refused this cancellation. Nothing was changed.');
    } catch {
      setUnknown(true);
      setError('Outcome unknown — the request did not return. Do not re-enter this voucher and do not start a new cancellation. Press "Check the same request" to replay this exact request safely, or check the Sheet/Audit Log first.');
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
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500}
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
