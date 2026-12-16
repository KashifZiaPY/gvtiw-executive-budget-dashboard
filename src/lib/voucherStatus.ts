// One shared CANCELLED predicate (2026-12-16, first cancelled-voucher
// support). Exact token only: Vouchers column Q stores exactly
// "CANCELLED"; "CANCELLED — Not Paid" is presentation, never stored.
// No includes('CANCEL'), so narration-like or unknown text can never
// silently remove money. Active is NOT "New/Updated only": synthetic
// local rows also carry ACTIVE/POSTED, and legacy blank rows exist —
// anything that is not the exact token keeps today's figures, and an
// unknown non-empty status is surfaced in Exceptions, not guessed.
//
// The retained row is never filtered at parse/cache level: Matrix,
// Admin, serial/voucher-number integrity, Data Health and the private
// shadow all keep every sheet row. Financial engines and components
// apply activeVouchers() at their own boundary.
export function isCancelledStatus(status: unknown): boolean {
  return String(status ?? '').trim().toUpperCase() === 'CANCELLED';
}
export function isCancelledVoucher(v: { entryStatus?: string | null } | null | undefined): boolean {
  return isCancelledStatus(v?.entryStatus);
}
export function activeVouchers<T extends { entryStatus?: string | null }>(list: T[]): T[] {
  return (list || []).filter((v) => !isCancelledVoucher(v));
}
const KNOWN = new Set(['', 'NEW', 'UPDATED', 'ACTIVE', 'POSTED', 'CANCELLED']);
export function isUnknownVoucherStatus(status: unknown): boolean {
  return !KNOWN.has(String(status ?? '').trim().toUpperCase());
}
export const CANCELLED_LABEL = 'CANCELLED — Not Paid';
/** Original (never-paid) voucher amount for a CANCELLED row's labelled
 *  audit detail: stored gross, else net + income tax + PRA — the same
 *  fallback as the CashBook dim row (reportingEngine). Display/search
 *  text only: never a money cell, total, or export number, so no screen
 *  reading or manual spreadsheet SUM can count it as paid. */
export function cancelledOriginalAmount(v: {
  billAmountGross?: number | null; chequeAmountNet?: number | null;
  incomeTaxAmount?: number | null; praAmount?: number | null;
}): number {
  return v.billAmountGross || (v.chequeAmountNet || 0) + (v.incomeTaxAmount || 0) + (v.praAmount || 0);
}
/** A stale derived-CashBook cache must not resurrect a cancelled
 *  voucher as a "standalone" payment: an entry naming a cancelled
 *  voucher (serial or Sr.#) is that voucher's leg, never standalone. */
export function entryBelongsToCancelled(
  e: { voucherSerial?: string; vNo?: string },
  list: { entryStatus?: string | null; voucherNo?: string; srNo?: number }[],
): boolean {
  return list.some((v) => isCancelledVoucher(v) && (
    (!!v.voucherNo && !!e.voucherSerial && e.voucherSerial.trim().toUpperCase() === v.voucherNo.trim().toUpperCase()) ||
    (v.srNo != null && e.vNo === String(v.srNo))
  ));
}
