import {
  BankAccountKey,
  BankAccountMetadata,
  INSTITUTIONAL_BANK_ACCOUNTS,
  INITIAL_CASHBOOK_STATES,
  AUTHENTIC_CASHBOOK_RECEIPTS,
  CashBookAccountState,
  CashBookEntry,
  MasterVoucher,
} from '../data/cashBookData';
import { AccountHead, OFFICIAL_SIGNATORIES } from '../types';
import { INITIAL_ACCOUNTS } from '../data/initialData';
import { format12HourDate, formatPakistaniDate, reportFaceLine } from './formatters';
import { formatHeadToHtml } from '../components/AccountHeadTag';
import { activeVouchers, isCancelledVoucher } from './voucherStatus';

export interface CashBookStatementRow {
  id: string;
  srNo: number | string;
  date: string;
  accountKey: string;
  voucherNo: string;
  paidToBy: string;
  accountHead: string;
  particulars: string;
  billNo?: string;
  billDate?: string;
  chequeNo: string;
  receipts: number;
  payments: number;
  balance: number;
  entryType?: 'OPENING' | 'RECEIPT' | 'PAYMENT' | 'CANCELLED' | 'SUBTOTAL' | 'GRAND_TOTAL' | 'CLOSING';
  /** Display-only cancelled voucher row: inserted AFTER all financial
   *  calculation, receipts/payments/balance are null (never 0), and the
   *  original amount exists only as text inside the narration. */
  isCancelled?: boolean;
  /** Original voucher Sr.# (srNo above is the folio serial). */
  voucherSrNo?: number;
  isOpening?: boolean;
  isSubtotal?: boolean;
  isGrandTotal?: boolean;
  isClosing?: boolean;
}

export interface CashBookAccountGroup {
  accountKey: BankAccountKey;
  meta: BankAccountMetadata;
  openingBalance: number;
  totalReceipts: number;
  totalPayments: number;
  closingBalance: number;
  rows: CashBookStatementRow[];
  cancelledCount?: number;
}

export interface CashBookStatementData {
  title: string;
  subtitle: string;
  accountNoText: string;
  generatedTimestamp: string;
  periodLabel: string;
  fromDate?: string;
  toDate?: string;
  totalTransactionsCount: number;
  openingBalance: number;
  totalReceipts: number;
  totalPayments: number;
  closingBalance: number;
  isConsolidated: boolean;
  groups: CashBookAccountGroup[];
  allRows: CashBookStatementRow[];
  /** Cancelled display rows included (never in totalTransactionsCount). */
  cancelledCount?: number;
  /** Loud cancelled-row problems (unknown bank, invalid date, identity
   *  collision) — a cancelled voucher must never vanish silently. */
  warnings?: string[];
}

export interface HeadExpenditureGroup {
  headCode: string;
  headName: string;
  allocationOpening: number;
  receiptsReappr: number;
  totalExpenditure: number;
  closingUnspentBalance: number;
  rows: CashBookStatementRow[];
}

export interface HeadExpenditureStatementData {
  title: string;
  subtitle: string;
  headCodeText: string;
  generatedTimestamp: string;
  periodLabel: string;
  fromDate?: string;
  toDate?: string;
  totalTransactionsCount: number;
  budgetAllocationOpening: number;
  receiptsReappr: number;
  totalExpenditure: number;
  closingUnspentBalance: number;
  isGroupedAllHeads: boolean;
  groups: HeadExpenditureGroup[];
  allRows: CashBookStatementRow[];
  matchWarnings?: string[];
}

/**
 * Format currency with exact 2 decimal places and standard commas
 * e.g. 2387207 -> "2,387,207.00"
 */
export function formatCurrency2Decimals(val: number | null | undefined): string {
  if (val === null || val === undefined || isNaN(val)) return '0.00';
  const isNeg = val < 0;
  const absVal = Math.abs(val);
  const formatted = absVal.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return isNeg ? `(${formatted})` : formatted;
}

/**
 * Resolve standard bank account key from any string representation
 */
export function resolveBankKeyFromAccount(accountStr?: string): BankAccountKey {
  const s = (accountStr || '').toUpperCase();
  if (s.includes('NON SALARY') || s.includes('NON-SALARY') || s.includes('NS')) return 'NS';
  if (s.includes('PUPIL') || s.includes('PF')) return 'PF';
  if (s.includes('FEE') || s.includes('TFC') || s.includes('FC')) return 'FC';
  if (s.includes('SECURIT') || s.includes('SEC')) return 'SEC';
  if (s.includes('SHORT') || s.includes('SC')) return 'SC';
  if (s.includes('AAA') || s.includes('DISTRICT') || s.includes('AA')) return 'AA';
  return 'NS';
}

/** Voucher banks: exact known names/keys/selectors only. Unknown returns
 *  null so reports exclude and warn — never silently book it to NS. */
export function resolveKnownBankKey(accountStr?: string): BankAccountKey | null {
  const s = (accountStr || '').trim().toUpperCase().replace(/\s+/g, ' ');
  const map: Record<string, BankAccountKey> = {
    NS:'NS','NON SALARY':'NS','NON-SALARY':'NS','PAYMENT OF NON SALARY EXPENDITURES FOR 2026-2027':'NS',
    PF:'PF','PUPIL FUNDS':'PF','PAYMENT OF PUPIL FUNDS FOR 2026-2027':'PF',
    FC:'FC','FEE COLLECTION':'FC','TFC':'FC','PAYMENT OF TEVTA FEE COLLECTION FOR 2026-2027':'FC',
    SEC:'SEC',SECURITIES:'SEC','PAYMENT OF SECURITIES FOR 2026-2027':'SEC',
    SC:'SC','SHORT COURSE':'SC','PAYMENT OF SHORT COURSE FOR 2026-2027':'SC',
    AA:'AA',AAA:'AA','PAYMENT OF AAA FOR 2026-2027':'AA',
  };
  return map[s] || null;
}
export function unknownBankWarning(vouchers: {bankAccount?: string; voucherNo?: string; srNo?: number; entryStatus?: string}[]): string {
  // Active only. Cancelled unknown-bank rows get their own distinct
  // CashBook warning from buildCancelledCashBookRows below.
  const bad = vouchers.filter(v => !isCancelledVoucher(v) && v.bankAccount?.trim() && !resolveKnownBankKey(v.bankAccount));
  return bad.length ? `UNKNOWN BANK — ${bad.length} voucher(s) excluded from bank reports, never booked to NS: ${bad.map(v=>`${v.voucherNo||('Sr '+v.srNo)} (${v.bankAccount})`).join('; ')}` : '';
}

/** Days in a real calendar month (monthIndex0 is 0-based). Used to reject
 * impossible dates instead of letting `new Date` silently roll them into
 * the next month (31-Sep would otherwise become 1-Oct). */
const daysInMonth = (year: number, monthIndex0: number): number =>
  new Date(year, monthIndex0 + 1, 0).getDate();

/**
 * Robust date parser handling DD-MMM-YYYY, YYYY-MM-DD, and standard strings.
 * Returns 0 for anything unparseable — INCLUDING impossible calendar days
 * such as 31-Sep or 30-Feb, which used to roll over to the next month.
 */
export function parseDateToTimestamp(dateStr?: string): number {
  if (!dateStr) return 0;
  const s = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const year = parseInt(s.substring(0, 4), 10);
    const month = parseInt(s.substring(5, 7), 10);
    const day = parseInt(s.substring(8, 10), 10);
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month - 1)) return 0;
    return new Date(year, month - 1, day).getTime();
  }
  const parts = s.split(/[-/ ]/);
  if (parts.length === 3) {
    const day = parseInt(parts[0], 10);
    const monthStr = parts[1].toLowerCase();
    const year = parseInt(parts[2], 10);
    const months: Record<string, number> = {
      jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
      jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
    };
    const m = months[monthStr.slice(0, 3)];
    if (!isNaN(day) && m !== undefined && !isNaN(year)) {
      if (day < 1 || day > daysInMonth(year, m)) return 0;
      return new Date(year, m, day).getTime();
    }
  }
  const parsed = Date.parse(s);
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * Normalize head string by replacing en-dash / em-dash, collapsing whitespace, and lowercasing
 */
export function normalizeHeadString(str?: string): string {
  if (!str) return '';
  return str
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Exact Placement-head test. Placement means a PLACEMENT- prefix, a complete
 * "-P" code token (A03202-P / A03807-P), or a known initial-style Placement
 * code (A03807P etc.) at the start. Never a loose includes('-P'): that also
 * matches A03907-PUBLICITY, A03201-POSTAGE, A03807-POL and A03902-PRINTING,
 * which silently dropped those NS vouchers/receipts from Head Expenditure.
 */
export function isPlacementHeadString(head?: string): boolean {
  const h = (head || '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .trim()
    .toUpperCase();
  return (
    h.startsWith('PLACEMENT-') ||
    /^[A-Z][A-Z0-9]*-P(?:-|$|\s)/.test(h) ||
    /^(?:A03918P|A03903P|A03202P|A03807P)(?:-|$|\s)/.test(h)
  );
}

/**
 * Extract leading alphanumeric code (e.g. "A00000NTTM" or "A03302-AA")
 */
export function extractHeadCode(str?: string): string {
  if (!str) return '';
  const cleaned = str.replace(/[\u2013\u2014]/g, '-').trim();
  const match = cleaned.match(/^([A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)/);
  return match ? match[1].toUpperCase() : '';
}

/**
 * Format timestamp into standard Pakistani official audit date e.g. "05-Sep-2026 05:43 PM"
 */
export function formatGeneratedTimestamp(d: Date = new Date()): string {
  const day = String(d.getDate()).padStart(2, '0');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = months[d.getMonth()];
  const year = d.getFullYear();
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  hours = hours ? hours : 12;
  const hh = String(hours).padStart(2, '0');
  return `${day}-${month}-${year} ${hh}:${minutes} ${ampm}`;
}

/**
 * Helper to build standard Period label
 */
export function buildPeriodLabel(fromDate?: string, toDate?: string): string {
  if (fromDate && toDate) {
    return `${formatPakistaniDate(fromDate)} to ${formatPakistaniDate(toDate)}`;
  }
  if (fromDate) {
    return `From ${formatPakistaniDate(fromDate)} onwards`;
  }
  if (toDate) {
    return `Up to ${formatPakistaniDate(toDate)}`;
  }
  return 'All Dates (Full Cash Book History)';
}

/**
 * Checks if voucher is a Bank Charge
 */
export function isBankChargeVoucher(v: MasterVoucher): boolean {
  if ((v.voucherNo || '').startsWith('BC-')) return true;
  if ((v.billNo || '').toUpperCase() === 'DIRECT DEBIT') return true;
  if ((v.payeeName || '').toLowerCase().includes('bank charge')) return true;
  if ((v.accountHead || '').toUpperCase().includes('A03101-BANK CHARGES')) return true;
  return false;
}

/**
 * NAVTTC Grant Opening Balance (Total Brought Forward Allocation)
 * A00000NTTM (527,067) + A00000NTTR (463,120) + A00000NTADC (-9,293) + A00000NTOH (190,075) + A00000NTADM (52,097) = 1,223,066.00
 */
export const NAVTTC_OPENING_GRANT_BALANCE = 1223066.0;

/**
 * Checks if a budget account head belongs to the NAVTTC Special Training Program
 */
export function isNavttcHead(head?: string): boolean {
  if (!head) return false;
  const h = head.toUpperCase();
  return (
    h.includes('NAVTTC') ||
    h.startsWith('A00000NT') ||
    h.includes('NTTM') ||
    h.includes('NTTR') ||
    h.includes('NTADC') ||
    h.includes('NTOH') ||
    h.includes('NTADM')
  );
}

/**
 * Cheque-wise, then Date-wise Comparator for CashBook Statement entries:
 * 1. Cheque number (numerically ascending when both rows have a valid cheque)
 * 2. Date (chronological ascending)
 * 3. Voucher number as a tie-breaker
 */
export function compareChequeWiseThenDate(
  a: {
    chequeNo?: string;
    dateTs?: number;
    date?: string;
    voucherNo?: string;
    srNo?: number | string;
    id?: string;
  },
  b: {
    chequeNo?: string;
    dateTs?: number;
    date?: string;
    voucherNo?: string;
    srNo?: number | string;
    id?: string;
  }
): number {
  const hasA = hasValidChequeNo(a.chequeNo);
  const hasB = hasValidChequeNo(b.chequeNo);

  if (hasA && hasB) {
    const chqA = (a.chequeNo || '').trim();
    const chqB = (b.chequeNo || '').trim();
    if (chqA !== chqB) {
      const chqCmp = chqA.localeCompare(chqB, undefined, { numeric: true, sensitivity: 'base' });
      if (chqCmp !== 0) return chqCmp;
    }
  } else if (hasA !== hasB) {
    // Put valid cheque items in sequence
    return hasA ? -1 : 1;
  }

  // Secondary: Date
  const aTs = a.dateTs ?? parseDateToTimestamp(a.date);
  const bTs = b.dateTs ?? parseDateToTimestamp(b.date);
  if (aTs !== bTs) {
    return aTs - bTs;
  }

  // Tertiary: Voucher number
  const vNoA = (a.voucherNo || '').trim();
  const vNoB = (b.voucherNo || '').trim();
  if (vNoA && vNoB && vNoA !== '—' && vNoB !== '—' && vNoA !== vNoB) {
    const vCmp = vNoA.localeCompare(vNoB, undefined, { numeric: true, sensitivity: 'base' });
    if (vCmp !== 0) return vCmp;
  }

  // Fallback to srNo
  const aSr = typeof a.srNo === 'number' ? a.srNo : parseInt(String(a.srNo || 0), 10) || 0;
  const bSr = typeof b.srNo === 'number' ? b.srNo : parseInt(String(b.srNo || 0), 10) || 0;
  return aSr - bSr;
}

/**
 * Universal Stable Deterministic Comparator for CashBook Statement entries:
 * 1. Date (primary, chronological ascending)
 * 2. Cheque number, numerically ascending when both rows have one (secondary)
 * 3. Voucher number / original entry sequence as a fallback tiebreaker (tertiary), for entries without a cheque number
 */
export function compareCashBookItems(
  a: {
    dateTs?: number;
    date?: string;
    chequeNo?: string;
    chequeDateTs?: number;
    voucherNo?: string;
    srNo?: number | string;
    id?: string;
  },
  b: {
    dateTs?: number;
    date?: string;
    chequeNo?: string;
    chequeDateTs?: number;
    voucherNo?: string;
    srNo?: number | string;
    id?: string;
  }
): number {
  // 1. Primary: Date (chronological, ascending)
  const aTs = a.dateTs ?? parseDateToTimestamp(a.date);
  const bTs = b.dateTs ?? parseDateToTimestamp(b.date);
  if (aTs !== bTs) {
    return aTs - bTs;
  }

  // 2. Secondary: Cheque number, numerically ascending when both rows have one
  const hasA = hasValidChequeNo(a.chequeNo);
  const hasB = hasValidChequeNo(b.chequeNo);

  if (hasA && hasB) {
    const chqA = (a.chequeNo || '').trim();
    const chqB = (b.chequeNo || '').trim();
    if (chqA !== chqB) {
      const chqCmp = chqA.localeCompare(chqB, undefined, { numeric: true, sensitivity: 'base' });
      if (chqCmp !== 0) return chqCmp;
    }
  }

  // 3. Tertiary: Voucher number / original entry sequence as fallback tiebreaker
  const vNoA = (a.voucherNo || '').trim();
  const vNoB = (b.voucherNo || '').trim();
  if (vNoA && vNoB && vNoA !== '—' && vNoB !== '—' && vNoA !== vNoB) {
    const vCmp = vNoA.localeCompare(vNoB, undefined, { numeric: true, sensitivity: 'base' });
    if (vCmp !== 0) return vCmp;
  }

  // Cheque date if available
  const chqDateTsA = a.chequeDateTs ?? aTs;
  const chqDateTsB = b.chequeDateTs ?? bTs;
  if (chqDateTsA !== chqDateTsB) {
    return chqDateTsA - chqDateTsB;
  }

  // Fallback to original entry sequence (srNo)
  const srA = typeof a.srNo === 'number' ? a.srNo : parseInt(String(a.srNo || 0), 10) || 0;
  const srB = typeof b.srNo === 'number' ? b.srNo : parseInt(String(b.srNo || 0), 10) || 0;
  if (srA !== srB) {
    return srA - srB;
  }

  // If one has a cheque and one doesn't on exact same date/voucher
  if (hasA !== hasB) {
    return hasA ? -1 : 1;
  }

  // Deterministic fallback by id
  return (a.id || '').localeCompare(b.id || '');
}

/**
 * Check if a transaction has a valid, assigned cheque number
 * (i.e. not blank, dash, zero, or placeholder)
 */
export function hasValidChequeNo(chq?: string): boolean {
  if (!chq) return false;
  const t = chq.trim().toLowerCase();
  if (
    !t ||
    t === '—' ||
    t === '–' ||
    t === '-' ||
    t === '0' ||
    t === 'n/a' ||
    t === 'none' ||
    t === 'nil'
  ) {
    return false;
  }
  return true;
}


// =============================================================
// CANCELLED CASHBOOK DISPLAY ROW (2026-12-16, Kashif approved)
// One dim row per cancelled voucher so the voucher-number sequence
// he copies into the hard CashBook has no unexplained gap. It is
// NOT a transaction: built pure from the voucher list, inserted in
// generateCashBookStatementData only AFTER opening, running
// balances and totals are fixed from financial items, and never
// added to buildRawCashBookItems (balanceEngine / Director opening
// / period counts) or any cached/persisted state. Receipts,
// payments and balance are null; the original gross is narration
// TEXT only, so no renderer, SUM formula or manual total can pick
// it up. No cheque, reason, cancellation date, NTN/CNIC or
// pre-entry balance ever travels with the row.
// =============================================================

export function cashBookCountLabel(rows: { isCancelled?: boolean }[]): string {
  const m = (rows || []).filter((r) => r.isCancelled).length;
  const n = (rows || []).length - m;
  return m ? `${n} transactions + ${m} cancelled (not paid)` : `${n} transactions`;
}

const normVoucherNo = (s?: string) => String(s || '').trim().toUpperCase().replace(/\s+/g, ' ');
const cmpVoucherNo = (a?: string, b?: string) =>
  normVoucherNo(a).localeCompare(normVoucherNo(b), undefined, { numeric: true, sensitivity: 'base' });

export function buildCancelledCashBookRows(
  vouchers: MasterVoucher[],
  targetKeys?: BankAccountKey[]
): { rowsByBank: Record<BankAccountKey, CashBookStatementRow[]>; warnings: string[] } {
  const rowsByBank: Record<BankAccountKey, CashBookStatementRow[]> = {
    NS: [], PF: [], FC: [], SEC: [], SC: [], AA: [],
  };
  const warnings: string[] = [];
  const all = vouchers || [];
  const cancelled = all.filter(isCancelledVoucher);
  if (!cancelled.length) return { rowsByBank, warnings };
  const active = activeVouchers(all);
  const label = (v: MasterVoucher) => v.voucherNo?.trim() || `Sr.# ${v.srNo}`;

  // Unknown/blank bank: exact resolver only, never guessed to NS, and
  // never silent — this warning shows on every CashBook because the
  // row belongs to no book that could carry it.
  const known: Array<{ v: MasterVoucher; key: BankAccountKey }> = [];
  for (const v of cancelled) {
    const key = resolveKnownBankKey(v.bankAccount);
    if (!key) {
      warnings.push(
        `CANCELLED VOUCHER NOT SHOWN IN ANY CASHBOOK — unknown bank: ${label(v)} (Sr.# ${v.srNo}, bank "${(v.bankAccount || '').trim() || 'blank'}"). Fix the bank account on the voucher row; it was not guessed into NS.`
      );
    } else if (!targetKeys || targetKeys.includes(key)) {
      known.push({ v, key });
    }
  }

  // Identity = bank + Sr.# + normalized voucher number. Byte-identical
  // duplicates collapse to one; any collision with an active voucher
  // or a different cancelled identity (same Sr.# or same number)
  // suppresses the row and warns — Exceptions already flags the
  // duplicate itself, and a dim row must not paper over it.
  const fingerprint = (v: MasterVoucher) =>
    JSON.stringify([
      v.srNo, normVoucherNo(v.voucherNo), v.payeeName, v.billNo, v.billDate,
      v.chequeDate, v.chequeAmountNet, v.accountHead, v.praAmount,
      v.incomeTaxAmount, v.billAmountGross, v.description, v.bankAccount,
    ]);
  const byIdentity = new Map<string, { v: MasterVoucher; key: BankAccountKey; conflict: boolean }>();
  for (const item of known) {
    const id = `${item.key}|${item.v.srNo}|${normVoucherNo(item.v.voucherNo)}`;
    const seen = byIdentity.get(id);
    if (!seen) byIdentity.set(id, { ...item, conflict: false });
    else if (fingerprint(seen.v) !== fingerprint(item.v)) seen.conflict = true;
  }
  const unique = [...byIdentity.values()];
  for (const { v, key, conflict } of unique) {
    const no = normVoucherNo(v.voucherNo);
    const hits = (x: MasterVoucher) =>
      x.srNo === v.srNo || (!!no && normVoucherNo(x.voucherNo) === no);
    const activeHit = active.some(hits);
    const otherCancelled = cancelled.some(
      (x) => x !== v && hits(x) &&
        !(resolveKnownBankKey(x.bankAccount) === key && x.srNo === v.srNo &&
          normVoucherNo(x.voucherNo) === no && fingerprint(x) === fingerprint(v))
    );
    if (conflict || activeHit || otherCancelled) {
      warnings.push(
        `CANCELLED VOUCHER ROW SUPPRESSED — identity collision: ${label(v)} (Sr.# ${v.srNo}, ${key}) shares its Sr.# or voucher number with ${activeHit ? 'an active voucher' : 'a different cancelled row'}. Resolve the duplicate (see Exceptions); no dim row is shown until then.`
      );
      continue;
    }
    // The date an active voucher would have used. Neither parseable =
    // no row and a loud warning, never an invented July fallback.
    const date = parseDateToTimestamp(v.chequeDate) ? v.chequeDate
      : parseDateToTimestamp(v.billDate) ? v.billDate : '';
    if (!date) {
      warnings.push(
        `CANCELLED VOUCHER NOT SHOWN IN THE ${key} CASHBOOK — no parseable cheque or bill date: ${label(v)} (Sr.# ${v.srNo}). No date was invented for it.`
      );
      continue;
    }
    // Original gross, narration text only (fallback net + income tax +
    // PRA only when gross is 0). One row even for a multi-leg voucher,
    // and the same uniform row for a hand-edited bank charge.
    const gross = v.billAmountGross || (v.chequeAmountNet || 0) + (v.incomeTaxAmount || 0) + (v.praAmount || 0);
    const amountText = Math.round(gross * 100) / 100;
    const particulars = [
      'CANCELLED — Not Paid',
      `Original voucher amount Rs. ${amountText.toLocaleString('en-US', { maximumFractionDigits: 2 })}`,
      (v.description || '').trim(),
    ].filter(Boolean).join(' · ');
    rowsByBank[key].push({
      id: `${key}-CANCELLED-${v.srNo}-${no.replace(/[^A-Z0-9]+/g, '-')}`,
      srNo: 0, // folio serial is assigned on insertion
      voucherSrNo: v.srNo,
      date,
      accountKey: key,
      voucherNo: v.voucherNo?.trim() || `V#${v.srNo}`,
      paidToBy: v.payeeName || '',
      accountHead: v.accountHead || '',
      particulars,
      billNo: v.billNo || '',
      billDate: v.billDate || '',
      chequeNo: '',
      receipts: null,
      payments: null,
      balance: null,
      entryType: 'CANCELLED',
      isCancelled: true,
    });
  }
  return { rowsByBank, warnings };
}

/**
 * Anchored insertion: financial rows keep their exact relative order
 * and every running balance (re-sorting with a blank-cheque row would
 * make the comparator non-transitive). Each cancelled row goes into
 * its date block after the last same-date payment with a lower
 * voucher number, else before the first higher one; no payments that
 * date = end of the date block; no rows that date = by date between
 * blocks. Multiple cancelled on one date: voucher number, then Sr.#.
 * Ledger chronology wins over forcing adjacent numbers together.
 * The folio Sr.# is consumed, so rows below shift by one.
 */
export function insertCancelledCashBookRows(
  financialRows: CashBookStatementRow[],
  cancelledRows: CashBookStatementRow[]
): CashBookStatementRow[] {
  const result = [...financialRows];
  const ts = (r: CashBookStatementRow) => parseDateToTimestamp(r.date);
  const cancelledCmp = (a: CashBookStatementRow, b: CashBookStatementRow) =>
    cmpVoucherNo(a.voucherNo, b.voucherNo) || (a.voucherSrNo || 0) - (b.voucherSrNo || 0);
  const sorted = [...(cancelledRows || [])].sort(
    (a, b) => ts(a) - ts(b) || cancelledCmp(a, b)
  );
  for (const c of sorted) {
    const fin = result
      .map((r, i) => ({ r, i }))
      .filter((x) => !x.r.isCancelled);
    const sameDate = fin.filter((x) => ts(x.r) === ts(c));
    const payments = sameDate.filter((x) => x.r.entryType === 'PAYMENT' || (x.r.payments || 0) > 0);
    const lower = payments.filter((x) => cmpVoucherNo(x.r.voucherNo, c.voucherNo) < 0);
    const higher = payments.filter((x) => cmpVoucherNo(x.r.voucherNo, c.voucherNo) > 0);
    let idx: number;
    if (lower.length) idx = Math.max(...lower.map((x) => x.i)) + 1;
    else if (higher.length) idx = Math.min(...higher.map((x) => x.i));
    else if (sameDate.length) idx = Math.max(...sameDate.map((x) => x.i)) + 1;
    else {
      const earlier = fin.filter((x) => ts(x.r) < ts(c));
      idx = earlier.length ? Math.max(...earlier.map((x) => x.i)) + 1 : 0;
    }
    while (
      idx < result.length && result[idx].isCancelled &&
      (ts(result[idx]) < ts(c) || (ts(result[idx]) === ts(c) && cancelledCmp(result[idx], c) < 0))
    ) idx++;
    result.splice(idx, 0, c);
  }
  return result.map((r, i) => ({ ...r, srNo: i + 1 }));
}

/**
 * Decomposes master vouchers and receipts into atomic cashbook transaction items
 */
export function buildRawCashBookItems(
  vouchers: MasterVoucher[],
  cashBookStates: Record<BankAccountKey, CashBookAccountState>
): Record<BankAccountKey, Array<{
  id: string;
  date: string;
  dateTs: number;
  srNo: number;
  voucherNo: string;
  paidToBy: string;
  accountHead: string;
  particulars: string;
  billNo?: string;
  billDate?: string;
  chequeNo: string;
  chequeDate?: string;
  chequeDateTs?: number;
  receipts: number;
  payments: number;
}>> {
  const result: Record<BankAccountKey, any[]> = {
    NS: [],
    PF: [],
    FC: [],
    SEC: [],
    SC: [],
    AA: [],
  };

  // 1. Collect receipts from cashBookStates
  for (const key of Object.keys(result) as BankAccountKey[]) {
    const st = cashBookStates[key];
    if (st && st.entries) {
      for (const e of st.entries) {
        if (e.entryType === 'RECEIPT' && e.receipts > 0) {
          // Exclude incomplete entries rather than substituting fake fallback values
          if (!e.date?.trim() || !e.particulars?.trim() || !e.accountHead?.trim()) {
            console.warn('[ReportingEngine] Excluding incomplete receipt entry:', e);
            continue;
          }

          result[key].push({
            id: e.id || `${key}-REC-${Math.random()}`,
            date: e.date,
            dateTs: parseDateToTimestamp(e.date),
            srNo: e.srNo || 0,
            voucherNo: e.voucherSerial || '—',
            paidToBy: e.paidToBy || 'Collection / Deposit',
            accountHead: e.accountHead,
            particulars: e.particulars,
            billNo: '',
            billDate: '',
            chequeNo: e.chequeNo || '—',
            chequeDate: e.date || '',
            chequeDateTs: parseDateToTimestamp(e.date),
            receipts: e.receipts,
            payments: 0,
          });
        }
      }
    }
  }

  // 2. Decompose active vouchers into cashbook components. CANCELLED
  // (retained, not paid) vouchers produce no CashBook item at all —
  // this is the one boundary under every CashBook statement, print,
  // export, opening/period balance and Director opening.
  for (const v of activeVouchers(vouchers)) {
    const key = resolveKnownBankKey(v.bankAccount);
    if (!key) continue; // unknown bank: excluded + warned, never NS
    const dateStr = v.chequeDate || v.billDate || '03-Jul-2026';
    const dateTs = parseDateToTimestamp(dateStr);
    const vNoStr = v.voucherNo || `V#${v.srNo}`;

    if (isBankChargeVoucher(v)) {
      const chargeAmt = v.billAmountGross || v.chequeAmountNet || 0;
      if (chargeAmt > 0) {
        result[key].push({
          id: `${key}-BC-${v.srNo}`,
          date: dateStr,
          dateTs,
          srNo: v.srNo,
          voucherNo: vNoStr,
          paidToBy: 'Bank Charges',
          accountHead:
            v.accountHead ||
            (key === 'AA'
              ? 'A03101-BANK CHARGES-AAA'
              : key === 'PF'
              ? 'A00000PF-PUPIL FUND'
              : key === 'SC'
              ? 'A00000SC-SHORT COURSE'
              : key === 'SEC'
              ? 'A00000SS-STUDENT SEC.'
              : key === 'FC'
              ? 'A00000TFC-TEVTA FEE COL.'
              : 'A03101-BANK CHARGES-NS'),
          particulars: v.description || 'Bank Service Charge',
          billNo: '',
          billDate: v.billDate || '',
          chequeNo: '—',
          chequeDate: v.chequeDate || v.billDate || '',
          chequeDateTs: parseDateToTimestamp(v.chequeDate || v.billDate || dateStr),
          receipts: 0,
          payments: chargeAmt,
        });
      }
    } else {
      // Net Cheque to Vendor
      if (v.chequeAmountNet > 0) {
        result[key].push({
          id: `${key}-NET-${v.srNo}`,
          date: dateStr,
          dateTs,
          srNo: v.srNo,
          voucherNo: vNoStr,
          paidToBy: v.payeeName,
          accountHead: v.accountHead,
          particulars: v.description,
          billNo: v.billNo || '',
          billDate: v.billDate || '',
          chequeNo: v.chequeNoNet || '—',
          chequeDate: v.chequeDate || '',
          chequeDateTs: parseDateToTimestamp(v.chequeDate || dateStr),
          receipts: 0,
          payments: v.chequeAmountNet,
        });
      }

      // Income Tax Withheld
      if (v.incomeTaxAmount > 0) {
        result[key].push({
          id: `${key}-IT-${v.srNo}`,
          date: dateStr,
          dateTs,
          srNo: v.srNo,
          voucherNo: vNoStr,
          paidToBy: 'Income Tax',
          accountHead: v.accountHead,
          particulars: v.description,
          billNo: v.billNo || '',
          billDate: v.billDate || '',
          chequeNo: v.chequeNoIncomeTax || '—',
          chequeDate: v.chequeDate || '',
          chequeDateTs: parseDateToTimestamp(v.chequeDate || dateStr),
          receipts: 0,
          payments: v.incomeTaxAmount,
        });
      }

      // PRA Tax Withheld
      if (v.praAmount > 0) {
        result[key].push({
          id: `${key}-PRA-${v.srNo}`,
          date: dateStr,
          dateTs,
          srNo: v.srNo,
          voucherNo: vNoStr,
          paidToBy: 'PRA Tax',
          accountHead: v.accountHead,
          particulars: v.description,
          billNo: v.billNo || '',
          billDate: v.billDate || '',
          chequeNo: v.chequeNoPra || '—',
          chequeDate: v.chequeDate || '',
          chequeDateTs: parseDateToTimestamp(v.chequeDate || dateStr),
          receipts: 0,
          payments: v.praAmount,
        });
      }
    }
  }

  // 3. Sort entries chronologically for each bank account
  for (const key of Object.keys(result) as BankAccountKey[]) {
    result[key].sort(compareCashBookItems);
  }

  return result;
}

/**
 * GENERATE AUTHORITATIVE CASH BOOK STATEMENT DATA
 * Supporting single account view and consolidated grouped view
 */
export function generateCashBookStatementData(
  vouchers: MasterVoucher[],
  cashBookStates: Record<BankAccountKey, CashBookAccountState>,
  selectedBank: string,
  fromDate?: string,
  toDate?: string
): CashBookStatementData {
  const rawItems = buildRawCashBookItems(vouchers, cashBookStates);
  const isConsolidated = selectedBank === 'ALL';
  const fromTs = fromDate ? parseDateToTimestamp(fromDate) : 0;
  const toTs = toDate ? parseDateToTimestamp(toDate) + 86400000 - 1 : Infinity;

  const targetKeys: BankAccountKey[] = isConsolidated
    ? ['NS', 'PF', 'FC', 'SEC', 'SC', 'AA']
    : [resolveBankKeyFromAccount(selectedBank)];

  const groups: CashBookAccountGroup[] = [];
  const allRows: CashBookStatementRow[] = [];
  // Display-only cancelled rows + their loud warnings. Built pure from
  // the voucher list; inserted per group only after that group's
  // opening, running balances and totals are fixed below.
  const cancelledBuilt = buildCancelledCashBookRows(vouchers, targetKeys);

  let grandOpening = 0;
  let grandReceipts = 0;
  let grandPayments = 0;
  let totalTxCount = 0;
  let totalCancelledCount = 0;

  for (const key of targetKeys) {
    const meta: BankAccountMetadata = INSTITUTIONAL_BANK_ACCOUNTS[key] || {
      key,
      code: key,
      shortName: key,
      fullName: `Account ${key}`,
      accountNo: '—',
      bankName: 'The Bank of Punjab',
      branch: 'Samanabad Faisalabad',
      openingBalance: 0,
      themeColor: {
        primary: '#2563eb',
        bgLight: '#eff6ff',
        bgDark: '#1e3a8a',
        border: '#93c5fd',
        badge: '#bfdbfe',
      },
    };

    const baselineOpening = cashBookStates[key]?.openingBalance ?? meta.openingBalance;
    const items = rawItems[key] || [];

    // Separate pre-period items (before fromDate) from in-period items
    let preRec = 0;
    let prePay = 0;
    const inPeriodItems: typeof items = [];

    for (const item of items) {
      if (fromTs > 0 && item.dateTs < fromTs) {
        preRec += item.receipts;
        prePay += item.payments;
      } else if (item.dateTs <= toTs) {
        inPeriodItems.push(item);
      }
    }

    // Sort transaction rows using universal deterministic ordering
    inPeriodItems.sort(compareCashBookItems);

    const effectiveOpening = baselineOpening + preRec - prePay;
    let runningBal = effectiveOpening;
    let accReceipts = 0;
    let accPayments = 0;

    const groupRows: CashBookStatementRow[] = [];

    // Calculate running balance row by row
    for (let i = 0; i < inPeriodItems.length; i++) {
      const item = inPeriodItems[i];
      accReceipts += item.receipts;
      accPayments += item.payments;
      runningBal = runningBal + item.receipts - item.payments;

      const row: CashBookStatementRow = {
        id: item.id,
        srNo: i + 1,
        date: item.date,
        accountKey: key,
        voucherNo: item.voucherNo,
        paidToBy: item.paidToBy,
        accountHead: item.accountHead,
        particulars: item.particulars,
        billNo: item.billNo || '',
        billDate: item.billDate || '',
        chequeNo: item.chequeNo,
        receipts: item.receipts,
        payments: item.payments,
        balance: Math.round(runningBal * 100) / 100,
        entryType: item.receipts > 0 ? 'RECEIPT' : 'PAYMENT',
      };
      groupRows.push(row);
    }

    const accClosing = Math.round(runningBal * 100) / 100;

    // POST-CALCULATION insertion: period-scoped by the cancelled
    // voucher's own date (To inclusive), never in opening, totals or
    // any running balance. A cancelled-only period/account therefore
    // shows the dim row with opening = closing instead of vanishing.
    const inPeriodCancelled = (cancelledBuilt.rowsByBank[key] || []).filter((r) => {
      const dTs = parseDateToTimestamp(r.date);
      return !(fromTs > 0 && dTs < fromTs) && dTs <= toTs;
    });
    const finalRows = inPeriodCancelled.length
      ? insertCancelledCashBookRows(groupRows, inPeriodCancelled)
      : groupRows;

    // Only include groups with either transactions, opening balance, or when explicitly selected
    if (!isConsolidated || finalRows.length > 0 || Math.abs(effectiveOpening) > 0) {
      groups.push({
        accountKey: key,
        meta,
        openingBalance: Math.round(effectiveOpening * 100) / 100,
        totalReceipts: Math.round(accReceipts * 100) / 100,
        totalPayments: Math.round(accPayments * 100) / 100,
        closingBalance: accClosing,
        rows: finalRows,
        cancelledCount: inPeriodCancelled.length,
      });
      allRows.push(...finalRows);

      grandOpening += effectiveOpening;
      grandReceipts += accReceipts;
      grandPayments += accPayments;
      totalTxCount += groupRows.length; // transactions only, never dim rows
      totalCancelledCount += inPeriodCancelled.length;
    }
  }

  // Adjust grandOpening in consolidated view if we have the reference screenshot baseline
  const roundedGrandOpening = Math.round(grandOpening * 100) / 100;
  const roundedGrandReceipts = Math.round(grandReceipts * 100) / 100;
  const roundedGrandPayments = Math.round(grandPayments * 100) / 100;
  const roundedGrandClosing = Math.round((roundedGrandOpening + roundedGrandReceipts - roundedGrandPayments) * 100) / 100;

  let title = 'CONSOLIDATED CASH BOOK STATEMENT';
  let subtitle = 'All Bank Accounts (Grouped by Cash Book)';
  let accountNoText = 'All Bank Accounts (Grouped by Cash Book)';

  if (!isConsolidated && groups.length > 0) {
    const singleMeta = groups[0].meta;
    title = `${singleMeta.shortName} — CASH BOOK STATEMENT`;
    subtitle = singleMeta.fullName;
    accountNoText = `Bank Account No: ${singleMeta.accountNo}`;
  }

  return {
    title,
    subtitle,
    accountNoText,
    generatedTimestamp: formatGeneratedTimestamp(),
    periodLabel: buildPeriodLabel(fromDate, toDate),
    fromDate,
    toDate,
    totalTransactionsCount: totalTxCount,
    openingBalance: roundedGrandOpening,
    totalReceipts: roundedGrandReceipts,
    totalPayments: roundedGrandPayments,
    closingBalance: roundedGrandClosing,
    isConsolidated,
    groups,
    allRows,
    cancelledCount: totalCancelledCount,
    warnings: cancelledBuilt.warnings,
  };
}

/**
 * GENERATE HEAD EXPENDITURE STATEMENT DATA
 * Supporting single budget head view and grouped all heads view
 * Reconciles both Sanctioned Budget Allocations, Receipts/Grants, and Payments
 */
export function generateHeadExpenditureStatementData(
  vouchers: MasterVoucher[],
  accountsStore: AccountHead[],
  selectedHead: string,
  selectedBank: string,
  fromDate?: string,
  toDate?: string,
  searchQuery?: string,
  cashBookStates?: Record<BankAccountKey, CashBookAccountState>
): HeadExpenditureStatementData {
  // CANCELLED spends nothing: rows, pre-period, totals AND the
  // unmatched/double/unknown warnings below all see active only.
  vouchers = activeVouchers(vouchers);
  const isGroupedAllHeads = selectedHead === 'ALL';
  const fromTs = fromDate ? parseDateToTimestamp(fromDate) : 0;
  const toTs = toDate ? parseDateToTimestamp(toDate) + 86400000 - 1 : Infinity;

  // Use live accounts store or fallback
  const canonicalAccounts = accountsStore && accountsStore.length > 0 ? accountsStore : INITIAL_ACCOUNTS;

  // Build target list of heads
  let targetHeads: AccountHead[] = [];
  if (isGroupedAllHeads && !searchQuery?.trim()) {
    targetHeads = [...canonicalAccounts];
  } else {
    const selNorm = normalizeHeadString(selectedHead);
    const selCode = extractHeadCode(selectedHead).toLowerCase();

    // 1. Direct exact match by normalized head name or code
    let matched = canonicalAccounts.filter((a) => {
      const aHeadNorm = normalizeHeadString(a.head);
      const aCodeNorm = normalizeHeadString(a.code);
      return aHeadNorm === selNorm || aCodeNorm === selNorm || (selCode.length >= 4 && aCodeNorm === selCode);
    });

    // 2. If no direct match, try matching by code prefix or head prefix or substring
    if (matched.length === 0) {
      matched = canonicalAccounts.filter((a) => {
        const aHeadNorm = normalizeHeadString(a.head);
        const aCodeNorm = normalizeHeadString(a.code);
        return (
          aCodeNorm.startsWith(selNorm) ||
          aHeadNorm.includes(selNorm) ||
          selNorm.startsWith(aCodeNorm) ||
          (selCode.length >= 4 && (aCodeNorm === selCode || aHeadNorm.startsWith(selCode)))
        );
      });
    }

    // 3. Disambiguate if multiple matches (e.g. A03302 vs A03302-AA)
    if (matched.length > 1) {
      if (selNorm.includes('-ns') || selNorm.includes('non salary') || selNorm.endsWith('ns')) {
        const nsOnly = matched.filter(
          (a) => a.category === 'Non Salary' || a.head.toUpperCase().includes('-NS')
        );
        if (nsOnly.length > 0) matched = nsOnly;
      } else if (selNorm.includes('-aa') || selNorm.includes('aaa') || selNorm.endsWith('aa')) {
        const aaaOnly = matched.filter(
          (a) =>
            a.category === 'AAA' ||
            a.code.toUpperCase().endsWith('-AA') ||
            a.head.toUpperCase().includes('AAA')
        );
        if (aaaOnly.length > 0) matched = aaaOnly;
      }
    }

    if (matched.length > 0) {
      targetHeads = matched;
    } else {
      // Safe fallback: match by lowercase substring if available, or construct synthetic entry
      const fallbackMatch = canonicalAccounts.filter((a) => a.head.toLowerCase() === selectedHead.toLowerCase());
      if (fallbackMatch.length > 0) {
        targetHeads = fallbackMatch;
      } else {
        const codeFromSel = selCode || selectedHead.split(/[-–— ]/)[0] || selectedHead;
        targetHeads = [{
          code: codeFromSel.toUpperCase(),
          head: selectedHead,
          category: selectedHead.toUpperCase().includes('NAVTTC') ? 'NAVTTC' : 'Non Salary',
          opening: 0,
          reappr: 0,
          receipts: 0,
          payments: 0,
          balance: 0,
          burnRate: 0,
          lastActivity: new Date().toISOString(),
          hash: '0.00|0.00|0.00|0.00|0.00',
        }];
      }
    }
  }

  // Apply search query filter if provided
  if (searchQuery && searchQuery.trim().length > 0) {
    const q = searchQuery.toLowerCase().trim();
    targetHeads = targetHeads.filter(
      (a) =>
        a.code.toLowerCase().includes(q) ||
        a.head.toLowerCase().includes(q) ||
        (a.category && a.category.toLowerCase().includes(q))
    );
  }

  const groups: HeadExpenditureGroup[] = [];
  const allRows: CashBookStatementRow[] = [];

  let grandAllocation = 0;
  const voucherHeadMatches = new Map<number,string[]>();
  let grandReceiptsReappr = 0;
  let grandExpenditure = 0;
  let totalTxCount = 0;

  // Collect all receipts across bank states or fallback
  const allAvailableReceipts: Array<{
    id: string;
    date: string;
    month: string;
    vNo?: string;
    voucherSerial?: string;
    particulars: string;
    paidToBy: string;
    head: string;
    chequeNo: string;
    receipts: number;
    accountKey: BankAccountKey;
  }> = [];

  const bankKeysToScan: BankAccountKey[] = ['NS', 'PF', 'FC', 'SEC', 'SC', 'AA'];

  for (const bKey of bankKeysToScan) {
    if (cashBookStates && cashBookStates[bKey]?.entries && cashBookStates[bKey].entries.length > 0) {
      for (const e of cashBookStates[bKey].entries) {
        if (e.entryType === 'RECEIPT' && e.receipts > 0) {
          allAvailableReceipts.push({
            id: e.id,
            date: e.date,
            month: e.month || 'July',
            vNo: e.vNo,
            voucherSerial: e.voucherSerial,
            particulars: e.particulars || '',
            paidToBy: e.paidToBy || '',
            head: e.accountHead || '',
            chequeNo: e.chequeNo || '',
            receipts: e.receipts,
            accountKey: bKey,
          });
        }
      }
    } else {
      // Fallback to authentic baseline receipts
      const recs = AUTHENTIC_CASHBOOK_RECEIPTS[bKey] || [];
      for (const r of recs) {
        allAvailableReceipts.push({
          id: r.id,
          date: r.date,
          month: r.month,
          vNo: r.vNo,
          voucherSerial: r.voucherSerial,
          particulars: r.particulars || '',
          paidToBy: r.paidToBy || '',
          head: r.head || '',
          chequeNo: r.chq || '',
          receipts: r.amount,
          accountKey: bKey,
        });
      }
    }
  }

  for (const acc of targetHeads) {
    const accCodeUpper = acc.code.toUpperCase().trim();
    const accHeadUpper = acc.head.toUpperCase().trim();
    const accCatUpper = (acc.category || '').toUpperCase().trim();

    // Account Type Disambiguation
    const isAAAAccount =
      accCatUpper === 'AAA' ||
      accCodeUpper.endsWith('-AA') ||
      accHeadUpper.includes('-AAA') ||
      accHeadUpper.endsWith('AAA');

    const isPlacementAccount =
      accCatUpper === 'PLACEMENT' ||
      accCodeUpper.endsWith('-P') ||
      accHeadUpper.startsWith('PLACEMENT');

    const isNSAccount =
      accCatUpper === 'NON SALARY' ||
      (!isAAAAccount && !isPlacementAccount && (accHeadUpper.includes('-NS') || accHeadUpper.endsWith('-NS') || accCodeUpper.startsWith('A03') || accCodeUpper.startsWith('A13')));

    const isNavttcAccount =
      accCatUpper === 'NAVTTC' ||
      accHeadUpper.includes('NAVTTC');

    // Base code without suffixes (e.g. 'A03302' from 'A03302-AA' or 'A03302')
    const baseCode = accCodeUpper.replace(/-AA$|-P$/i, '').trim();

    // Clean title keyword (e.g. 'WATER CHARGES')
    let headTitleOnly = '';
    if (acc.head.includes('-')) {
      const parts = acc.head.split('-');
      headTitleOnly = parts.length > 2 ? parts[parts.length - 1] : parts[1];
    } else {
      headTitleOnly = acc.head;
    }
    headTitleOnly = headTitleOnly.replace(/\b(NS|AAA|AA|PLACEMENT|GOVT|TEVTA)\b/gi, '').trim().toUpperCase();

    // 1. Collect all payment vouchers matching this head & bank
    const normAccHead = normalizeHeadString(acc.head);
    const normAccCode = normalizeHeadString(acc.code);

    let stage1BankCount = 0;
    let stage2HeadCount = 0;

    const allHeadVouchers = vouchers.filter((v) => {
      if (!resolveKnownBankKey(v.bankAccount)) return false;
      // Respect selected bank filter (using canonical key mapping or case-insensitive substring)
      if (selectedBank !== 'ALL') {
        const vBankKey = resolveKnownBankKey(v.bankAccount);
        if (!vBankKey) return false;
        const selBankKey = resolveBankKeyFromAccount(selectedBank);
        const bankMatches = vBankKey === selBankKey || v.bankAccount.toUpperCase().includes(selectedBank.toUpperCase());
        if (!bankMatches) {
          return false;
        }
      }
      stage1BankCount++;

      const vHeadUpper = (v.accountHead || '').toUpperCase().trim();
      const normVHead = normalizeHeadString(v.accountHead);
      const vBankUpper = (v.bankAccount || '').toUpperCase().trim();
      const vNoUpper = (v.voucherNo || '').toUpperCase().trim();

      // Classify the voucher
      const isVoucherAAA =
        vBankUpper.includes('PAYMENT OF AAA') ||
        vBankUpper.includes('ASSAN ASSIGNMENT') ||
        vBankUpper.includes('AAA') ||
        vNoUpper.startsWith('AA-') ||
        vHeadUpper.includes('-AA') ||
        vHeadUpper.includes('-AAA') ||
        vHeadUpper.endsWith('AAA');

      const isVoucherPlacement = isPlacementHeadString(vHeadUpper);

      const isVoucherNS =
        !isVoucherAAA &&
        !isVoucherPlacement &&
        (vBankUpper.includes('NON SALARY') ||
         vBankUpper.includes('NS') ||
         vNoUpper.startsWith('NS-') ||
         vHeadUpper.includes('-NS'));

      // STRICT ISOLATION RULES:
      // AAA Accounts ONLY accept AAA vouchers
      if (isAAAAccount && !isVoucherAAA) return false;

      // Non-Salary Accounts MUST NEVER accept AAA or Placement vouchers
      if (isNSAccount && (isVoucherAAA || isVoucherPlacement)) return false;

      // Placement Accounts ONLY accept Placement vouchers
      if (isPlacementAccount && !isVoucherPlacement) return false;

      // NAVTTC Accounts DO NOT accept AAA vouchers (NAVTTC courses disburse under the Non-Salary BOP account)
      if (isNavttcAccount && isVoucherAAA) return false;

      // Direct exact match (casing / whitespace / dash insensitive)
      if (vHeadUpper === accHeadUpper || normVHead === normAccHead) {
        stage2HeadCount++;
        return true;
      }

      // Direct code match (ensuring no suffix confusion)
      if (
        vHeadUpper.startsWith(accCodeUpper) ||
        normVHead.startsWith(normAccCode) ||
        (accCodeUpper.length >= 4 && vHeadUpper.includes(accCodeUpper))
      ) {
        if (isNSAccount && (vHeadUpper.includes('-AA') || vHeadUpper.includes('AAA'))) {
          return false;
        }
        stage2HeadCount++;
        return true;
      }

      // Base code or keyword match for AAA vouchers
      if (isAAAAccount && isVoucherAAA) {
        if (vHeadUpper.includes(baseCode)) {
          stage2HeadCount++;
          return true;
        }
        if (headTitleOnly.length >= 4 && vHeadUpper.includes(headTitleOnly)) {
          stage2HeadCount++;
          return true;
        }
      }

      // Base code or keyword match for Non-Salary and NAVTTC vouchers
      if ((isNSAccount || isNavttcAccount) && !isVoucherAAA) {
        if (
          (vHeadUpper.includes(baseCode) || (headTitleOnly.length >= 4 && vHeadUpper.includes(headTitleOnly))) &&
          !vHeadUpper.includes('-AA') &&
          !vHeadUpper.includes('AAA')
        ) {
          stage2HeadCount++;
          return true;
        }
      }

      return false;
    });

    allHeadVouchers.forEach(v=>voucherHeadMatches.set(v.srNo,[...(voucherHeadMatches.get(v.srNo)||[]),acc.code]));

    // 2. Collect all receipts matching this head
    const allHeadReceipts = allAvailableReceipts.filter((r) => {
      const rHeadUpper = (r.head || '').toUpperCase().trim();
      const rPartUpper = (r.particulars || '').toUpperCase().trim();
      const rChqUpper = (r.chequeNo || '').toUpperCase().trim();
      const rVNoUpper = (r.vNo || '').toUpperCase().trim();

      // Classify the receipt
      const isReceiptAAA =
        r.accountKey === 'AA' ||
        rPartUpper.includes('AAA-CEILING') ||
        rPartUpper.includes('ASSAN ASSIGNMENT') ||
        rPartUpper.includes('AAA') ||
        rHeadUpper.includes('-AA') ||
        rHeadUpper.includes('-AAA') ||
        rHeadUpper.endsWith('AAA') ||
        rChqUpper.includes('AAA') ||
        rVNoUpper.startsWith('AA-');

      const isReceiptPlacement =
        isPlacementHeadString(rHeadUpper) ||
        rPartUpper.includes('PLACEMENT');

      const isReceiptNS =
        r.accountKey === 'NS' ||
        (!isReceiptAAA && !isReceiptPlacement && (rPartUpper.includes('NON SALARY') || rHeadUpper.includes('-NS')));

      // STRICT ISOLATION RULES:
      // AAA Accounts ONLY accept AAA receipts
      if (isAAAAccount && !isReceiptAAA) return false;

      // Non-Salary Accounts MUST NEVER accept AAA or Placement receipts
      if (isNSAccount && (isReceiptAAA || isReceiptPlacement)) return false;

      // Placement Accounts ONLY accept Placement receipts
      if (isPlacementAccount && !isReceiptPlacement) return false;

      // Bank account filter condition for receipts
      if (selectedBank !== 'ALL') {
        const targetBankKey = resolveBankKeyFromAccount(selectedBank);
        if (isAAAAccount && targetBankKey !== 'AA') return false;
        if (isNSAccount && targetBankKey !== 'NS') return false;
        if (r.accountKey !== targetBankKey) return false;
      }

      // Direct exact match
      if (rHeadUpper === accHeadUpper) return true;

      // Exact code match
      if (rHeadUpper.startsWith(accCodeUpper) || (accCodeUpper.length >= 4 && rHeadUpper.includes(accCodeUpper))) {
        if (isNSAccount && (rHeadUpper.includes('-AA') || rHeadUpper.includes('AAA'))) {
          return false;
        }
        return true;
      }

      // Base code or title keyword matching for AAA receipts
      if (isAAAAccount && isReceiptAAA) {
        if (
          rHeadUpper.includes(baseCode) ||
          rPartUpper.includes(baseCode) ||
          (headTitleOnly.length >= 4 && (rHeadUpper.includes(headTitleOnly) || rPartUpper.includes(headTitleOnly)))
        ) {
          return true;
        }
      }

      // Base code or title keyword matching for Non-Salary receipts
      if (isNSAccount && !isReceiptAAA) {
        if (
          (rHeadUpper.includes(baseCode) || rPartUpper.includes(baseCode) ||
           (headTitleOnly.length >= 4 && (rHeadUpper.includes(headTitleOnly) || rPartUpper.includes(headTitleOnly)))) &&
          !rHeadUpper.includes('-AA') &&
          !rHeadUpper.includes('AAA') &&
          !rPartUpper.includes('AAA')
        ) {
          return true;
        }
      }

      // Special institutional receipts
      const matchBankSpecific =
        (acc.code === 'A00000PF' && (r.accountKey === 'PF' || rPartUpper.includes('PUPIL'))) ||
        (acc.code === 'A00000SC' && (r.accountKey === 'SC' || rPartUpper.includes('SHORT COURSE'))) ||
        (acc.code === 'A00000SS' && (r.accountKey === 'SEC' || rPartUpper.includes('SECURITY'))) ||
        (acc.code === 'A00000TFC' && (r.accountKey === 'FC' || rPartUpper.includes('FEE'))) ||
        (acc.code === 'A00000AA' && r.accountKey === 'AA');

      if (matchBankSpecific) return true;

      return false;
    });

    // 3. Separate into pre-period and in-period
    let prePeriodExpenditure = 0;
    let prePeriodReceipts = 0;

    interface UnifiedTx {
      id: string;
      date: string;
      accountKey: string;
      voucherNo: string;
      paidToBy: string;
      accountHead: string;
      particulars: string;
      billNo?: string;
      billDate?: string;
      chequeNo: string;
      receipts: number;
      payments: number;
      entryType: 'RECEIPT' | 'PAYMENT';
      timestamp: number;
    }

    const inPeriodTransactions: UnifiedTx[] = [];

    // Process Receipts
    for (const r of allHeadReceipts) {
      const rTs = parseDateToTimestamp(r.date);
      if (fromTs > 0 && rTs < fromTs) {
        prePeriodReceipts += r.receipts;
      } else if (rTs <= toTs) {
        inPeriodTransactions.push({
          id: `HEAD-${acc.code}-REC-${r.id || Math.random().toString(36).substring(2, 7)}`,
          date: r.date,
          accountKey: r.accountKey,
          voucherNo: r.vNo || r.voucherSerial || 'RECEIPT',
          paidToBy: r.paidToBy || 'Govt. / TEVTA / Trainees',
          accountHead: acc.head,
          particulars: r.particulars,
          chequeNo: r.chequeNo || '—',
          receipts: r.receipts,
          payments: 0,
          entryType: 'RECEIPT',
          timestamp: rTs,
        });
      }
    }

    // Process Payments
    let stage3InPeriodCount = 0;
    let stage3InPeriodSum = 0;
    let stage3PrePeriodCount = 0;
    let stage3PrePeriodSum = 0;

    for (const v of allHeadVouchers) {
      const vDateStr = v.chequeDate || v.billDate || '03-Jul-2026';
      const vTs = parseDateToTimestamp(vDateStr);
      const amt = v.billAmountGross || v.chequeAmountNet || 0;

      if (fromTs > 0 && vTs < fromTs) {
        prePeriodExpenditure += amt;
        stage3PrePeriodCount++;
        stage3PrePeriodSum += amt;
      } else if (vTs <= toTs) {
        stage3InPeriodCount++;
        stage3InPeriodSum += amt;
        const bankKey = resolveKnownBankKey(v.bankAccount)!;
        inPeriodTransactions.push({
          id: `HEAD-${acc.code}-V${v.srNo}`,
          date: vDateStr,
          accountKey: bankKey,
          voucherNo: v.voucherNo || `VR-2026/${v.srNo}`,
          paidToBy: v.payeeName,
          accountHead: v.accountHead || acc.head,
          particulars: v.description,
          billNo: v.billNo,
          billDate: v.billDate,
          chequeNo: v.chequeNoNet || '—',
          receipts: 0,
          payments: amt,
          entryType: 'PAYMENT',
          timestamp: vTs,
        });
      }
    }

    // Temporary row-count logging per head across filter stages (bank -> head -> date)
    console.log(
      `[MultiHeadFilter:${acc.code}] Stage 0 (Pool): ${vouchers.length} | Stage 1 (Bank '${selectedBank}'): ${stage1BankCount} | Stage 2 (Head '${acc.code}'): ${stage2HeadCount} | Stage 3 (Date '${fromDate || 'START'}' to '${toDate || 'END'}'): ${stage3InPeriodCount} in-period (Rs. ${stage3InPeriodSum}), ${stage3PrePeriodCount} pre-period (Rs. ${stage3PrePeriodSum})`
    );

    // Sort unified transactions chronologically
    inPeriodTransactions.sort((a, b) => {
      if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
      // If same date, receipts credit before payments debit
      if (a.entryType === 'RECEIPT' && b.entryType === 'PAYMENT') return -1;
      if (a.entryType === 'PAYMENT' && b.entryType === 'RECEIPT') return 1;
      return 0;
    });

    const allocation = (acc.opening || 0) + (acc.reappr || 0); // like Dashboard
    const effectiveOpeningAllocation = allocation + prePeriodReceipts - prePeriodExpenditure;
    let runningBudget = effectiveOpeningAllocation;
    let inPeriodReceiptsSum = 0;
    let inPeriodExpenditureSum = 0;

    const groupRows: CashBookStatementRow[] = [];

    for (let i = 0; i < inPeriodTransactions.length; i++) {
      const tx = inPeriodTransactions[i];
      if (tx.entryType === 'RECEIPT') {
        inPeriodReceiptsSum += tx.receipts;
        runningBudget += tx.receipts;
      } else {
        inPeriodExpenditureSum += tx.payments;
        runningBudget -= tx.payments;
      }

      const row: CashBookStatementRow = {
        id: tx.id,
        srNo: i + 1,
        date: tx.date,
        accountKey: tx.accountKey,
        voucherNo: tx.voucherNo,
        paidToBy: tx.paidToBy,
        accountHead: tx.accountHead,
        particulars: tx.particulars,
        billNo: tx.billNo,
        billDate: tx.billDate,
        chequeNo: tx.chequeNo,
        receipts: tx.receipts,
        payments: tx.payments,
        balance: Math.round(runningBudget * 100) / 100,
        entryType: tx.entryType,
      };
      groupRows.push(row);
      allRows.push(row);
    }

    const closingUnspent = Math.round(runningBudget * 100) / 100;

    // In grouped mode, include heads with allocation or in-period/pre-period activity
    if (
      !isGroupedAllHeads ||
      groupRows.length > 0 ||
      Math.abs(allocation) > 0 ||
      prePeriodExpenditure > 0 ||
      prePeriodReceipts > 0
    ) {
      groups.push({
        headCode: acc.code,
        headName: acc.head,
        allocationOpening: Math.round(effectiveOpeningAllocation * 100) / 100,
        receiptsReappr: Math.round(inPeriodReceiptsSum * 100) / 100,
        totalExpenditure: Math.round(inPeriodExpenditureSum * 100) / 100,
        closingUnspentBalance: closingUnspent,
        rows: groupRows,
      });

      grandAllocation += effectiveOpeningAllocation;
      grandReceiptsReappr += inPeriodReceiptsSum;
      grandExpenditure += inPeriodExpenditureSum;
      totalTxCount += groupRows.length;
    }
  }

  const grandClosing = Math.round((grandAllocation + grandReceiptsReappr - grandExpenditure) * 100) / 100;
  const matchWarnings: string[] = [];
  if (isGroupedAllHeads) {
    const known = vouchers.filter(v=>resolveKnownBankKey(v.bankAccount) && (selectedBank==='ALL' || resolveKnownBankKey(v.bankAccount)===resolveBankKeyFromAccount(selectedBank)));
    const unmatched = known.filter(v=>!voucherHeadMatches.has(v.srNo));
    const doubled = known.filter(v=>(voucherHeadMatches.get(v.srNo)||[]).length>1);
    if (unmatched.length) matchWarnings.push(`UNMATCHED HEAD — ${unmatched.length} voucher(s) in no head: ${unmatched.map(v=>`${v.voucherNo||('Sr '+v.srNo)} (${v.accountHead})`).join('; ')}`);
    if (doubled.length) matchWarnings.push(`DOUBLE-MATCHED HEAD — ${doubled.length} voucher(s) in more than one head: ${doubled.map(v=>`${v.voucherNo||('Sr '+v.srNo)} (${(voucherHeadMatches.get(v.srNo)||[]).join('/')})`).join('; ')}`);
  }
  const ub = unknownBankWarning(vouchers); if (ub) matchWarnings.push(ub);

  let title = 'HEAD-WISE EXPENDITURE STATEMENT';
  let subtitle = searchQuery ? `Filtered by Search: "${searchQuery}"` : 'All Sanctioned Budget Heads (Grouped by Head of Account)';
  let headCodeText = 'Consolidated Budget Heads • Financial Year 2026-27';

  if (!isGroupedAllHeads && groups.length > 0) {
    const single = groups[0];
    title = `${single.headCode} — HEAD EXPENDITURE STATEMENT`;
    subtitle = single.headName;
    headCodeText = `Budget Head Code: ${single.headCode} • FY 2026-27`;
  }

  return {
    title,
    subtitle,
    headCodeText,
    generatedTimestamp: formatGeneratedTimestamp(),
    periodLabel: buildPeriodLabel(fromDate, toDate),
    fromDate,
    toDate,
    totalTransactionsCount: totalTxCount,
    budgetAllocationOpening: Math.round(grandAllocation * 100) / 100,
    receiptsReappr: Math.round(grandReceiptsReappr * 100) / 100,
    totalExpenditure: Math.round(grandExpenditure * 100) / 100,
    closingUnspentBalance: grandClosing,
    isGroupedAllHeads,
    groups,
    allRows,
    matchWarnings,
  };
}

export interface MultiHeadReportResult {
  isMultiHead: boolean;
  selectedHeads: string[];
  selectedHeadCodes: string[];
  grandTotal: {
    budgetAllocationOpening: number;
    receiptsReappr: number;
    totalExpenditure: number;
    closingUnspentBalance: number;
    totalTransactionsCount: number;
  };
  headReports: HeadExpenditureStatementData[];
}

/**
 * THIN WRAPPER FOR MULTI-HEAD EXPENDITURE STATEMENTS:
 * 1. Calls the existing single-head calc function (generateHeadExpenditureStatementData) once per selected head.
 * 2. Sums the four totals across those results for the grand total card.
 * 3. Preserves the list ordering from accountsStore (dropdown order, not selection order).
 */
export function generateMultiHeadExpenditureStatementData(
  vouchers: MasterVoucher[],
  accountsStore: AccountHead[],
  selectedHeads: string[],
  selectedBank: string,
  fromDate?: string,
  toDate?: string,
  searchQuery?: string,
  cashBookStates?: Record<BankAccountKey, CashBookAccountState>
): MultiHeadReportResult {
  const canonicalAccounts = accountsStore && accountsStore.length > 0 ? accountsStore : INITIAL_ACCOUNTS;

  // Filter out any 'ALL' sentinel
  const headsToProcess = selectedHeads.filter((h) => h !== 'ALL');

  // Order the selected heads in the exact order they appear in canonicalAccounts (dropdown order)
  const orderedHeads: string[] = [];
  for (const acc of canonicalAccounts) {
    const aHeadNorm = normalizeHeadString(acc.head);
    const aCodeNorm = normalizeHeadString(acc.code);
    if (
      headsToProcess.some((sh) => {
        const shNorm = normalizeHeadString(sh);
        const shCode = extractHeadCode(sh).toLowerCase();
        return (
          shNorm === aHeadNorm ||
          shNorm === aCodeNorm ||
          shNorm.startsWith(aCodeNorm) ||
          aHeadNorm.startsWith(shNorm) ||
          (shCode.length >= 4 && (shCode === aCodeNorm || aHeadNorm.startsWith(shCode)))
        );
      })
    ) {
      orderedHeads.push(acc.head);
    }
  }

  // Any head that didn't match canonicalAccounts directly is appended
  for (const sh of headsToProcess) {
    const shNorm = normalizeHeadString(sh);
    const shCode = extractHeadCode(sh).toLowerCase();
    const alreadyPresent = orderedHeads.some((oh) => {
      const ohNorm = normalizeHeadString(oh);
      const ohCode = extractHeadCode(oh).toLowerCase();
      return ohNorm === shNorm || (shCode.length >= 4 && shCode === ohCode);
    });
    if (!alreadyPresent) {
      orderedHeads.push(sh);
    }
  }

  // Call the existing single-head calc function once per selected head
  const headReports: HeadExpenditureStatementData[] = orderedHeads.map((headKey) => {
    return generateHeadExpenditureStatementData(
      vouchers,
      accountsStore,
      headKey,
      selectedBank,
      fromDate,
      toDate,
      searchQuery,
      cashBookStates
    );
  });

  // Sum the four totals across those results for the grand total card
  let grandAllocation = 0;
  let grandReceipts = 0;
  let grandExpenditure = 0;
  let grandTransactions = 0;

  for (const r of headReports) {
    grandAllocation += r.budgetAllocationOpening;
    grandReceipts += r.receiptsReappr;
    grandExpenditure += r.totalExpenditure;
    grandTransactions += r.totalTransactionsCount;
  }

  const grandClosing = Math.round((grandAllocation + grandReceipts - grandExpenditure) * 100) / 100;

  const selectedHeadCodes = headReports.map(
    (hr) => hr.groups[0]?.headCode || hr.title.split(' — ')[0] || ''
  ).filter(Boolean);

  console.log(
    `[MultiHeadReport:GrandTotal] Selected: ${headsToProcess.length} heads | Ordered: ${orderedHeads.length} heads | Bank: '${selectedBank}' | Date: '${fromDate || 'START'}' to '${toDate || 'END'}' => Total Tx: ${grandTransactions}, Allocation: Rs. ${grandAllocation}, Expenditure: Rs. ${grandExpenditure}, Closing: Rs. ${grandClosing}`
  );

  return {
    isMultiHead: headReports.length >= 2,
    selectedHeads: orderedHeads,
    selectedHeadCodes,
    grandTotal: {
      budgetAllocationOpening: Math.round(grandAllocation * 100) / 100,
      receiptsReappr: Math.round(grandReceipts * 100) / 100,
      totalExpenditure: Math.round(grandExpenditure * 100) / 100,
      closingUnspentBalance: grandClosing,
      totalTransactionsCount: grandTransactions,
    },
    headReports,
  };
}

/**
 * Formats Bill/Invoice # and Bill Date for Cash Book Statement & Head Expenditure display.
 * Returns formatted string like "Bill/Invoice#: 199 (27-Jun-2026)" or "Bill/Invoice#: N/A".
 */
export function formatCashBookBillInfo(billNo?: string, billDate?: string): string {
  const bNo = (billNo || '').trim();
  const bDate = (billDate || '').trim();

  const isNoBill =
    !bNo ||
    ['N/A', 'NONE', 'NIL', '—', '-', '0', 'BC', 'DIRECT DEBIT'].includes(bNo.toUpperCase());

  if (isNoBill) {
    return '';
  }

  const cleanBillNo = bNo.replace(/^bill\s*\/?\s*invoice\s*#?\s*:?\s*/i, '').trim();
  if (!cleanBillNo) return '';

  const hasValidDate = bDate && bDate !== '—' && bDate !== '-' && bDate.toUpperCase() !== 'N/A';
  if (hasValidDate) {
    return `Bill/Invoice#: ${cleanBillNo} (${bDate})`;
  }
  return `Bill/Invoice#: ${cleanBillNo}`;
}

/**
 * GENERATE OFFICIAL A4 LANDSCAPE PRINT / PDF HTML TEMPLATE
 * Incorporates dual logos (TEVTA & GVTI(W)) on top, 4 KPI cards, running balances, and signatures
 */
export function generateOfficialStatementPrintHtml(params: {
  reportType: 'CASHBOOK' | 'HEAD' | 'GENERAL';
  title: string;
  subtitle: string;
  accountOrHeadInfo: string;
  generatedTimestamp: string;
  periodLabel: string;
  totalTransactionsCount: number;
  sourceLabel?: string;
  kpiCards: Array<{
    label: string;
    amount: number;
    color: string;
    bgColor: string;
    borderColor: string;
  }>;
  tableHeaders: string[];
  isGrouped: boolean;
  openingRow?: {
    date: string;
    acct: string;
    description: string;
    balance: number;
  };
  groups: Array<{
    headerTitle: string;
    rows: CashBookStatementRow[];
    subtotalReceipts?: number;
    subtotalPayments?: number;
    subtotalBalance?: number;
  }>;
  grandTotals: {
    receipts: number;
    payments: number;
  };
  closingRow: {
    label: string;
    formulaText: string;
    balance: number;
  };
  customGvtiwLogo?: string | null;
  customTevtaLogo?: string | null;
}): string {
  const gvtiwLogoSrc = params.customGvtiwLogo || '/gvtiw-logo.jpg';
  const tevtaLogoSrc = params.customTevtaLogo || '/tevta-logo.png';
  const sourceLabel =
    params.sourceLabel ||
    (params.reportType === 'CASHBOOK'
      ? 'Source: Reports & Statements → Cashbook Statement'
      : params.reportType === 'HEAD'
      ? 'Source: Reports & Statements → Head-wise Expenditure Statement'
      : `Source: Reports & Statements → ${params.title}`);

  // Build KPI Cards HTML
  const kpiCardsHtml = params.kpiCards
    .map(
      (kpi) => `
    <div style="border: 1px solid ${kpi.borderColor}; border-radius: 6px; padding: 7px 10px; background-color: ${kpi.bgColor}; text-align: center;">
      <span style="display: block; font-size: 8.5px; text-transform: uppercase; font-weight: 800; color: #475569; letter-spacing: 0.5px;">${kpi.label}</span>
      <strong style="display: block; font-size: 13px; font-family: monospace; font-weight: 900; color: ${kpi.color}; margin-top: 3px;">Rs. ${formatCurrency2Decimals(kpi.amount)}</strong>
    </div>
  `
    )
    .join('');

  // Build Table Rows HTML
  let rowsHtml = '';

  // 1. Opening Balance Row
  if (params.openingRow) {
    rowsHtml += `
      <tr style="background-color: #f8fafc; font-weight: bold; border-bottom: 1px solid #cbd5e1;">
        <td style="text-align: center; padding: 5px; border: 1px solid #cbd5e1; font-family: monospace; color: #64748b;">—</td>
        <td style="padding: 5px; border: 1px solid #cbd5e1; white-space: nowrap; font-family: monospace;">${params.openingRow.date}</td>
        <td style="text-align: center; padding: 5px; border: 1px solid #cbd5e1;">
          <span style="background-color: #e2e8f0; color: #0f172a; padding: 1px 6px; border-radius: 4px; font-size: 8px; font-weight: 800;">${params.openingRow.acct}</span>
        </td>
        <td style="text-align: center; padding: 5px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
        <td style="padding: 5px; border: 1px solid #cbd5e1; font-weight: 800; color: #003399;">${params.openingRow.description}</td>
        <td style="padding: 5px; border: 1px solid #cbd5e1; color: #64748b; font-size: 8.5px;">—</td>
        <td style="padding: 5px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
        <td style="text-align: center; padding: 5px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
        <td style="text-align: right; padding: 5px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
        <td style="text-align: right; padding: 5px; border: 1px solid #cbd5e1; color: #64748b;">—</td>
        <td style="text-align: right; padding: 5px; border: 1px solid #cbd5e1; font-family: monospace; font-weight: 800; color: #0f172a;">${formatCurrency2Decimals(params.openingRow.balance)}</td>
      </tr>
    `;
  }

  // 2. Groups
  let globalSr = 1;
  for (const group of params.groups) {
    if (params.isGrouped) {
      rowsHtml += `
        <tr style="background-color: #0f172a; color: #ffffff; font-weight: bold;">
          <td colspan="11" style="padding: 6px 8px; font-size: 9.5px; letter-spacing: 0.5px; border: 1px solid #0f172a;">
            ${group.headerTitle}
          </td>
        </tr>
      `;
    }

    for (const r of group.rows) {
      if (r.isCancelled) {
        // Dim display row: cheque dash, money cells truly blank (never
        // 0.00, never a repeated balance). Flag-driven only, so Head
        // output (which never carries the flag) stays byte-identical.
        rowsHtml += `
        <tr style="border-bottom: 1px solid #e2e8f0; background-color: #f8fafc; color: #64748b; font-style: italic;">
          <td style="text-align: center; padding: 4px; border: 1px solid #cbd5e1; font-family: monospace; color: #64748b;">${globalSr++}</td>
          <td style="padding: 4px; border: 1px solid #cbd5e1; white-space: nowrap; font-family: monospace; color: #64748b;">${r.date}</td>
          <td style="text-align: center; padding: 4px; border: 1px solid #cbd5e1;">
            <span style="background-color: #f1f5f9; border: 1px solid #cbd5e1; color: #64748b; padding: 1px 5px; border-radius: 3px; font-size: 8px; font-weight: bold;">${r.accountKey}</span>
          </td>
          <td style="padding: 4px; border: 1px solid #cbd5e1; font-family: monospace; font-weight: 800; color: #64748b; white-space: nowrap;">${r.voucherNo}</td>
          <td style="padding: 4px; border: 1px solid #cbd5e1; color: #64748b;">${r.paidToBy}</td>
          <td style="padding: 4px; border: 1px solid #cbd5e1; font-size: 8.5px; color: #64748b;">${formatHeadToHtml(r.accountHead)}</td>
          <td style="padding: 4px; border: 1px solid #cbd5e1; font-size: 8.5px; word-break: break-word; color: #64748b;">
            <div style="line-height: 1.25;">${r.particulars}</div>
            ${(params.reportType === 'CASHBOOK' || params.reportType === 'HEAD') && formatCashBookBillInfo(r.billNo, r.billDate) ? `<div style="font-family: monospace; font-size: 7.5px; color: #64748b; font-weight: normal; line-height: 1.2; margin-top: 2px;">${formatCashBookBillInfo(r.billNo, r.billDate)}</div>` : ''}
          </td>
          <td style="text-align: center; padding: 4px; border: 1px solid #cbd5e1; font-family: monospace; font-size: 8.5px; color: #64748b;">—</td>
          <td style="padding: 4px; border: 1px solid #cbd5e1;"></td>
          <td style="padding: 4px; border: 1px solid #cbd5e1;"></td>
          <td style="padding: 4px; border: 1px solid #cbd5e1;"></td>
        </tr>
      `;
        continue;
      }
      const recText = r.receipts > 0 ? formatCurrency2Decimals(r.receipts) : '—';
      const payText = r.payments > 0 ? formatCurrency2Decimals(r.payments) : '—';
      const balText = formatCurrency2Decimals(r.balance);

      rowsHtml += `
        <tr style="border-bottom: 1px solid #e2e8f0;">
          <td style="text-align: center; padding: 4px; border: 1px solid #cbd5e1; font-family: monospace; color: #64748b;">${globalSr++}</td>
          <td style="padding: 4px; border: 1px solid #cbd5e1; white-space: nowrap; font-family: monospace;">${r.date}</td>
          <td style="text-align: center; padding: 4px; border: 1px solid #cbd5e1;">
            <span style="background-color: #f1f5f9; border: 1px solid #cbd5e1; color: #1e293b; padding: 1px 5px; border-radius: 3px; font-size: 8px; font-weight: bold;">${r.accountKey}</span>
          </td>
          <td style="padding: 4px; border: 1px solid #cbd5e1; font-family: monospace; font-weight: 800; color: #1d4ed8; white-space: nowrap;">${r.voucherNo}</td>
          <td style="padding: 4px; border: 1px solid #cbd5e1; font-weight: bold; color: #0f172a;">${r.paidToBy}</td>
          <td style="padding: 4px; border: 1px solid #cbd5e1; font-size: 8.5px; color: #334155;">${formatHeadToHtml(r.accountHead)}</td>
          <td style="padding: 4px; border: 1px solid #cbd5e1; font-size: 8.5px; word-break: break-word;">
            <div style="font-weight: 600; color: #0f172a; line-height: 1.25;">${r.particulars}</div>
            ${(params.reportType === 'CASHBOOK' || params.reportType === 'HEAD') && formatCashBookBillInfo(r.billNo, r.billDate) ? `<div style="font-family: monospace; font-size: 7.5px; color: #0f172a; font-weight: normal; line-height: 1.2; margin-top: 2px;">${formatCashBookBillInfo(r.billNo, r.billDate)}</div>` : ''}
          </td>
          <td style="text-align: center; padding: 4px; border: 1px solid #cbd5e1; font-family: monospace; font-size: 8.5px;">${r.chequeNo}</td>
          <td style="text-align: right; padding: 4px; border: 1px solid #cbd5e1; font-family: monospace; font-weight: bold; color: #15803d;">${recText}</td>
          <td style="text-align: right; padding: 4px; border: 1px solid #cbd5e1; font-family: monospace; font-weight: bold; color: #dc2626;">${payText}</td>
          <td style="text-align: right; padding: 4px; border: 1px solid #cbd5e1; font-family: monospace; font-weight: 800; color: #0b2545;">${balText}</td>
        </tr>
      `;
    }

    // Subtotal Row for this group (in consolidated / grouped view)
    if (params.isGrouped && group.subtotalPayments !== undefined) {
      rowsHtml += `
        <tr style="background-color: #f1f5f9; font-weight: bold; border-top: 1px solid #94a3b8; border-bottom: 2px solid #64748b;">
          <td colspan="8" style="text-align: right; padding: 5px 8px; border: 1px solid #cbd5e1; font-weight: 900; text-transform: uppercase;">
            SUBTOTAL — ${group.headerTitle.split('•')[0].replace(/🏛️|👥|📋/g, '').trim()}:
          </td>
          <td style="text-align: right; padding: 5px; border: 1px solid #cbd5e1; font-family: monospace; font-weight: 900; color: #15803d;">
            ${formatCurrency2Decimals(group.subtotalReceipts || 0)}
          </td>
          <td style="text-align: right; padding: 5px; border: 1px solid #cbd5e1; font-family: monospace; font-weight: 900; color: #dc2626;">
            ${formatCurrency2Decimals(group.subtotalPayments || 0)}
          </td>
          <td style="text-align: right; padding: 5px; border: 1px solid #cbd5e1; font-family: monospace; font-weight: 900; color: #0b2545;">
            ${formatCurrency2Decimals(group.subtotalBalance || 0)}
          </td>
        </tr>
      `;
    }
  }

  // 3. Grand Totals Row
  rowsHtml += `
    <tr style="background-color: #e2e8f0; font-weight: bold; border-top: 2px solid #0f172a; border-bottom: 1px solid #0f172a;">
      <td colspan="8" style="text-align: right; padding: 6px 8px; border: 1px solid #cbd5e1; font-size: 10px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.5px;">
        GRAND TOTALS (Rs.):
      </td>
      <td style="text-align: right; padding: 6px; border: 1px solid #cbd5e1; font-family: monospace; font-size: 10.5px; font-weight: 900; color: #15803d;">
        ${formatCurrency2Decimals(params.grandTotals.receipts)}
      </td>
      <td style="text-align: right; padding: 6px; border: 1px solid #cbd5e1; font-family: monospace; font-size: 10.5px; font-weight: 900; color: #dc2626;">
        ${formatCurrency2Decimals(params.grandTotals.payments)}
      </td>
      <td style="text-align: center; padding: 6px; border: 1px solid #cbd5e1; color: #64748b; font-size: 10px;">—</td>
    </tr>
  `;

  // 4. Closing Balance Row
  rowsHtml += `
    <tr style="background-color: #f8fafc; font-weight: bold; border-top: 2px solid #0f172a; border-bottom: 2px solid #0f172a;">
      <td colspan="5" style="text-align: left; padding: 6px 8px; border: 1px solid #cbd5e1; font-size: 10px; font-weight: 900; color: #003399; text-transform: uppercase;">
        ${params.closingRow.label}
      </td>
      <td colspan="5" style="text-align: right; padding: 6px 8px; border: 1px solid #cbd5e1; font-size: 8.5px; color: #64748b; font-style: italic;">
        ${params.closingRow.formulaText}
      </td>
      <td style="text-align: right; padding: 6px; border: 1px solid #cbd5e1; font-family: monospace; font-size: 11px; font-weight: 900; color: #0b2545;">
        ${formatCurrency2Decimals(params.closingRow.balance)}
      </td>
    </tr>
  `;

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8" />
        <title>${params.title} — GVTI(W) Samanabad</title>
        <style>
          @page { size: A4 landscape; margin: 6mm; }
          * { box-sizing: border-box; }
          body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
            color: #0f172a;
            margin: 0;
            padding: 0;
            font-size: 8.5px;
            background-color: #ffffff;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .report-header-wrap {
            display: flex;
            align-items: center;
            justify-content: space-between;
            border-bottom: 2.5px solid #0b2545;
            padding-bottom: 5px;
            margin-bottom: 6px;
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .logo-container {
            width: 52px;
            height: 52px;
            display: flex;
            align-items: center;
            justify-content: center;
          }
          .logo-container img {
            max-width: 50px;
            max-height: 50px;
            object-fit: contain;
          }
          .header-text-block {
            text-align: center;
            flex: 1;
            padding: 0 10px;
          }
          .header-text-block h1 {
            font-size: 14px;
            margin: 0;
            font-weight: 900;
            color: #002b66;
            text-transform: uppercase;
            letter-spacing: 0.5px;
          }
          .header-text-block .sub1 {
            font-size: 8.5px;
            font-weight: 700;
            color: #475569;
            margin: 1px 0 0 0;
          }
          .header-text-block .statement-title {
            font-size: 11.5px;
            font-weight: 900;
            color: #0f172a;
            margin: 2px 0 0 0;
            text-transform: uppercase;
            letter-spacing: 0.5px;
          }
          .header-text-block .acct-text {
            font-size: 9px;
            font-weight: 800;
            color: #1e3a8a;
            font-family: monospace;
            margin: 1px 0 0 0;
          }
          .meta-side-box {
            text-align: right;
            font-size: 8px;
            line-height: 1.35;
            color: #334155;
            font-family: monospace;
            min-width: 170px;
          }
          .meta-side-box strong {
            color: #0f172a;
          }
          .kpi-cards-grid {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 6px;
            margin-bottom: 6px;
            break-inside: avoid;
            page-break-inside: avoid;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            font-size: 8px;
            break-inside: auto;
            page-break-inside: auto;
          }
          thead {
            display: table-header-group;
            break-inside: avoid;
            page-break-inside: avoid;
            break-after: avoid;
          }
          tbody {
            break-inside: auto;
            page-break-inside: auto;
          }
          tr {
            break-inside: avoid;
            page-break-inside: avoid;
          }
          th {
            background-color: #0b2545;
            color: #ffffff;
            padding: 4px 3px;
            font-size: 7.5px;
            font-weight: 800;
            text-transform: uppercase;
            letter-spacing: 0.3px;
            border: 1px solid #0b2545;
          }
          .signatures-container {
            margin-top: 20px;
            display: flex;
            justify-content: space-between;
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .sig-column {
            width: 28%;
            text-align: center;
            border-top: 1.5px solid #475569;
            padding-top: 4px;
          }
          .sig-column strong {
            display: block;
            font-size: 9px;
            color: #0f172a;
          }
          .sig-column span {
            font-size: 8px;
            color: #475569;
          }
          .official-footer-strip {
            margin-top: 10px;
            padding-top: 4px;
            border-top: 1px solid #cbd5e1;
            display: flex;
            justify-content: space-between;
            font-size: 7px;
            color: #64748b;
            font-family: monospace;
            break-inside: avoid;
            page-break-inside: avoid;
          }
        </style>
      </head>
      <body>
        <!-- Header Strip with Dual Logos -->
        <div class="report-header-wrap">
          <div class="logo-container">
            <img src="${gvtiwLogoSrc}" alt="GVTIW Logo" onerror="this.style.display='none'" />
          </div>

          <div class="header-text-block">
            <div style="font-size: 7.5px; font-family: monospace; color: #475569; font-weight: 700; margin-bottom: 2px;">${sourceLabel}</div>
            <h1>GOVERNMENT VOCATIONAL TRAINING INSTITUTE (W)</h1>
            <p class="sub1">Samanabad, Faisalabad • Accounts & Finance Wing</p>
            <p class="statement-title">${params.title}</p>
            <p class="acct-text">${params.accountOrHeadInfo}</p>
          </div>

          <div class="logo-container">
            <img src="${tevtaLogoSrc}" alt="TEVTA Logo" onerror="this.style.display='none'" />
          </div>

          <div class="meta-side-box">
            <div>Generated: <strong>${params.generatedTimestamp}</strong></div>
            <div>Period: <strong>${params.periodLabel}</strong></div>
            <div>${(() => { const m = params.groups.reduce((n, g) => n + g.rows.filter((r) => r.isCancelled).length, 0); return m ? `Total: <strong>${params.totalTransactionsCount} transactions + ${m} cancelled (not paid)</strong>` : `Total Transactions: <strong>${params.totalTransactionsCount}</strong>`; })()}</div>
          </div>
        </div>

        <div style="font-size:7.5px;color:#475569;margin:2px 0 5px">${reportFaceLine({period:params.periodLabel,filters:params.accountOrHeadInfo,rows:params.totalTransactionsCount + params.groups.reduce((n, g) => n + g.rows.filter((r) => r.isCancelled).length, 0),basis:params.subtitle,source:sourceLabel.replace(/^Source: /,'')})}</div>
        <!-- 4 Metric KPI Cards -->
        <div class="kpi-cards-grid">
          ${kpiCardsHtml}
        </div>

        <!-- Official Financial Data Table -->
        <table>
          <thead>
            <tr>
              ${params.tableHeaders.map((th) => `<th>${th}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>

        <!-- Signatures Block -->
        <div class="signatures-container">
          ${OFFICIAL_SIGNATORIES.map((sig) => `
            <div class="sig-column">
              <strong style="text-transform: uppercase;">${sig.name}</strong>
              <span style="font-weight: 600; color: #334155; display: block;">${sig.role}</span>
              <span style="font-size: 7.5px; font-weight: 800; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px; display: block; margin-top: 1px;">${sig.label}</span>
            </div>
          `).join('')}
        </div>

        <!-- Watermark Footer -->
        <div class="official-footer-strip">
          <div>e-CashBook &amp; Voucher System developed by MKZ for institute 33028</div>
          <div>Government Vocational Training Institute (W) Samanabad, Faisalabad</div>
        </div>
      </body>
    </html>
  `;
}

/**
 * GENERATE OFFICIAL A4 LANDSCAPE PRINT / PDF HTML TEMPLATE FOR MULTI-HEAD CONSOLIDATED REPORT
 * Renders Grand Total summary card at the top, followed by each head's full section with its own
 * opening balance B/D, voucher transactions, and closing balance C/D.
 */
export function generateMultiHeadStatementPrintHtml(params: {
  multiHeadData: MultiHeadReportResult;
  periodLabel: string;
  generatedTimestamp: string;
  sourceLabel?: string;
  customGvtiwLogo?: string | null;
  customTevtaLogo?: string | null;
}): string {
  const gvtiwLogoSrc = params.customGvtiwLogo || '/gvtiw-logo.jpg';
  const tevtaLogoSrc = params.customTevtaLogo || '/tevta-logo.png';
  const { multiHeadData, periodLabel, generatedTimestamp } = params;
  const sourceLabel = params.sourceLabel || 'Source: Reports & Statements → Head-wise Expenditure Statement';

  // Build Grand Total 4 KPI Boxes
  const grandKpiHtml = `
    <div style="border: 1.5px solid #94a3b8; border-radius: 4px; padding: 4px 8px; background-color: #f8fafc; text-align: center;">
      <span style="display: block; font-size: 7.5px; text-transform: uppercase; font-weight: 800; color: #475569; letter-spacing: 0.5px;">GRAND BUDGET ALLOCATION (B/D)</span>
      <strong style="display: block; font-size: 12px; font-family: monospace; font-weight: 900; color: #0b2545; margin-top: 2px;">Rs. ${formatCurrency2Decimals(multiHeadData.grandTotal.budgetAllocationOpening)}</strong>
    </div>
    <div style="border: 1.5px solid #86efac; border-radius: 4px; padding: 4px 8px; background-color: #f0fdf4; text-align: center;">
      <span style="display: block; font-size: 7.5px; text-transform: uppercase; font-weight: 800; color: #166534; letter-spacing: 0.5px;">TOTAL RECEIPTS / REAPPR (+)</span>
      <strong style="display: block; font-size: 12px; font-family: monospace; font-weight: 900; color: #15803d; margin-top: 2px;">Rs. ${formatCurrency2Decimals(multiHeadData.grandTotal.receiptsReappr)}</strong>
    </div>
    <div style="border: 1.5px solid #fca5a5; border-radius: 4px; padding: 4px 8px; background-color: #fef2f2; text-align: center;">
      <span style="display: block; font-size: 7.5px; text-transform: uppercase; font-weight: 800; color: #991b1b; letter-spacing: 0.5px;">TOTAL EXPENDITURE (-)</span>
      <strong style="display: block; font-size: 12px; font-family: monospace; font-weight: 900; color: #b91c1c; margin-top: 2px;">Rs. ${formatCurrency2Decimals(multiHeadData.grandTotal.totalExpenditure)}</strong>
    </div>
    <div style="border: 1.5px solid #93c5fd; border-radius: 4px; padding: 4px 8px; background-color: #eff6ff; text-align: center;">
      <span style="display: block; font-size: 7.5px; text-transform: uppercase; font-weight: 800; color: #1e40af; letter-spacing: 0.5px;">NET UNSPENT CLOSING (C/D)</span>
      <strong style="display: block; font-size: 12px; font-family: monospace; font-weight: 900; color: #1d4ed8; margin-top: 2px;">Rs. ${formatCurrency2Decimals(multiHeadData.grandTotal.closingUnspentBalance)}</strong>
    </div>
  `;

  // Build each Head's Section HTML
  const headSectionsHtml = multiHeadData.headReports.map((hr, idx) => {
    const headCode = hr.groups[0]?.headCode || hr.title.split(' — ')[0];
    const headTitle = hr.subtitle || hr.groups[0]?.headName || hr.title;

    // Per-head 4 KPI boxes
    const perHeadKpiHtml = `
      <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; margin-bottom: 5px;">
        <div style="border: 1px solid #cbd5e1; border-radius: 3px; padding: 3px 5px; background-color: #f8fafc; text-align: center;">
          <span style="display: block; font-size: 7px; text-transform: uppercase; font-weight: 700; color: #64748b;">ALLOCATION (B/D)</span>
          <strong style="display: block; font-size: 10px; font-family: monospace; font-weight: 900; color: #0b2545;">Rs. ${formatCurrency2Decimals(hr.budgetAllocationOpening)}</strong>
        </div>
        <div style="border: 1px solid #bbf7d0; border-radius: 3px; padding: 3px 5px; background-color: #f0fdf4; text-align: center;">
          <span style="display: block; font-size: 7px; text-transform: uppercase; font-weight: 700; color: #166534;">RECEIPTS (+)</span>
          <strong style="display: block; font-size: 10px; font-family: monospace; font-weight: 900; color: #15803d;">Rs. ${formatCurrency2Decimals(hr.receiptsReappr)}</strong>
        </div>
        <div style="border: 1px solid #fecaca; border-radius: 3px; padding: 3px 5px; background-color: #fef2f2; text-align: center;">
          <span style="display: block; font-size: 7px; text-transform: uppercase; font-weight: 700; color: #991b1b;">EXPENDITURE (-)</span>
          <strong style="display: block; font-size: 10px; font-family: monospace; font-weight: 900; color: #b91c1c;">Rs. ${formatCurrency2Decimals(hr.totalExpenditure)}</strong>
        </div>
        <div style="border: 1px solid #bfdbfe; border-radius: 3px; padding: 3px 5px; background-color: #eff6ff; text-align: center;">
          <span style="display: block; font-size: 7px; text-transform: uppercase; font-weight: 700; color: #1e40af;">CLOSING (C/D)</span>
          <strong style="display: block; font-size: 10px; font-family: monospace; font-weight: 900; color: #1d4ed8;">Rs. ${formatCurrency2Decimals(hr.closingUnspentBalance)}</strong>
        </div>
      </div>
    `;

    // Per-head table rows
    let perHeadRowsHtml = '';
    let perHeadSr = 1;

    // Opening row
    perHeadRowsHtml += `
      <tr class="opening-row">
        <td class="center font-mono font-bold" style="padding: 4px; border: 1px solid #cbd5e1;">—</td>
        <td class="center font-mono font-bold" style="padding: 4px; border: 1px solid #cbd5e1;">${hr.fromDate || '—'}</td>
        <td class="center font-mono font-bold" style="padding: 4px; border: 1px solid #cbd5e1;">ALL</td>
        <td class="center font-mono font-bold" style="padding: 4px; border: 1px solid #cbd5e1;">—</td>
        <td class="font-bold" style="padding: 4px; border: 1px solid #cbd5e1;">SANCTIONED BUDGET ALLOCATION</td>
        <td class="font-bold" style="padding: 4px; border: 1px solid #cbd5e1;">${headCode}</td>
        <td style="padding: 4px; border: 1px solid #cbd5e1; font-size: 8px; color: #475569;">Brought Forward Sanctioned Grant Allocation (B/D)</td>
        <td class="center font-mono font-bold" style="padding: 4px; border: 1px solid #cbd5e1;">—</td>
        <td class="center font-mono font-bold" style="padding: 4px; border: 1px solid #cbd5e1;">—</td>
        <td class="center font-mono font-bold" style="padding: 4px; border: 1px solid #cbd5e1;">—</td>
        <td class="right font-mono font-bold text-navy" style="padding: 4px; border: 1px solid #cbd5e1;">Rs. ${formatCurrency2Decimals(hr.budgetAllocationOpening)}</td>
      </tr>
    `;

    // Voucher line items
    if (hr.allRows.length === 0) {
      perHeadRowsHtml += `
        <tr>
          <td colspan="11" class="center italic" style="padding: 10px; color: #64748b;">
            No In-Period Transactions Registered for this Head • Expenditure: Rs. 0.00 • Closing Balance remains at Brought Forward figure.
          </td>
        </tr>
      `;
    } else {
      hr.allRows.forEach((r) => {
        const recText = r.receipts > 0 ? formatCurrency2Decimals(r.receipts) : '—';
        const payText = r.payments > 0 ? formatCurrency2Decimals(r.payments) : '—';
        const balText = formatCurrency2Decimals(r.balance);

        perHeadRowsHtml += `
          <tr>
            <td class="center font-mono" style="padding: 4px; border: 1px solid #cbd5e1; color: #64748b;">${perHeadSr++}</td>
            <td class="center font-mono" style="padding: 4px; border: 1px solid #cbd5e1; white-space: nowrap;">${r.date}</td>
            <td class="center font-mono" style="padding: 4px; border: 1px solid #cbd5e1;">${r.accountKey}</td>
            <td class="center font-mono font-bold" style="padding: 4px; border: 1px solid #cbd5e1; color: #1d4ed8;">${r.voucherNo || '—'}</td>
            <td style="padding: 4px; border: 1px solid #cbd5e1; font-weight: bold;">${r.paidToBy || '—'}</td>
            <td style="padding: 4px; border: 1px solid #cbd5e1; font-size: 8px;">${r.accountHead || '—'}</td>
            <td style="padding: 4px; border: 1px solid #cbd5e1; font-size: 8px;">
              <div style="font-weight: 600; color: #0f172a;">${r.particulars || ''}</div>
              ${formatCashBookBillInfo(r.billNo, r.billDate) ? `<div style="font-family: monospace; font-size: 7px; color: #0284c7; margin-top: 1px;">${formatCashBookBillInfo(r.billNo, r.billDate)}</div>` : ''}
            </td>
            <td class="center font-mono" style="padding: 4px; border: 1px solid #cbd5e1;">${r.chequeNo || '—'}</td>
            <td class="right font-mono text-emerald" style="padding: 4px; border: 1px solid #cbd5e1;">${recText}</td>
            <td class="right font-mono text-rose" style="padding: 4px; border: 1px solid #cbd5e1;">${payText}</td>
            <td class="right font-mono font-bold" style="padding: 4px; border: 1px solid #cbd5e1;">${balText}</td>
          </tr>
        `;
      });
    }

    // Subtotal / Closing row for this head
    perHeadRowsHtml += `
      <tr class="subtotal-row">
        <td colspan="8" class="right font-bold uppercase" style="font-size: 8px; padding: 4px 8px; border: 1px solid #cbd5e1;">SUBTOTAL — ${headCode}:</td>
        <td class="right font-mono font-bold text-emerald" style="padding: 4px; border: 1px solid #cbd5e1;">Rs. ${formatCurrency2Decimals(hr.receiptsReappr)}</td>
        <td class="right font-mono font-bold text-rose" style="padding: 4px; border: 1px solid #cbd5e1;">Rs. ${formatCurrency2Decimals(hr.totalExpenditure)}</td>
        <td class="right font-mono font-bold text-navy" style="padding: 4px; border: 1px solid #cbd5e1;">Rs. ${formatCurrency2Decimals(hr.closingUnspentBalance)}</td>
      </tr>
      <tr class="closing-row">
        <td colspan="5" class="left font-bold uppercase" style="color: #1e40af; font-size: 8.5px; padding: 4px 8px; border: 1px solid #cbd5e1;">CLOSING UNSPENT BALANCE (C/D) — ${headCode}:</td>
        <td colspan="5" class="right italic" style="font-size: 8px; color: #475569; padding: 4px; border: 1px solid #cbd5e1;">[Allocation + Receipts - Expenditure]</td>
        <td class="right font-mono font-bold text-navy" style="font-size: 10px; padding: 4px; border: 1px solid #cbd5e1;">Rs. ${formatCurrency2Decimals(hr.closingUnspentBalance)}</td>
      </tr>
    `;

    return `
      <div class="head-section">
        <div class="head-top-block">
          <div class="head-title-bar">
            <div style="display: flex; align-items: center; gap: 6px;">
              <span style="background: #0b2545; color: #ffffff; font-size: 8.5px; font-weight: 900; font-family: monospace; padding: 1px 6px; border-radius: 3px;">#${idx + 1}</span>
              <strong style="font-size: 10.5px; color: #0f172a; text-transform: uppercase;">${headCode} — ${headTitle}</strong>
            </div>
            <div style="font-size: 8px; font-family: monospace; color: #64748b;">
              ${hr.allRows.length} Line Items • ${hr.headCodeText}
            </div>
          </div>

          ${perHeadKpiHtml}
        </div>

        <table>
          <thead>
            <tr>
              <th style="width: 3.5%;">Sr#</th>
              <th style="width: 6.5%;">Tx Date</th>
              <th style="width: 4.5%;">Bank</th>
              <th style="width: 8%;">Voucher #</th>
              <th style="width: 14%;">Paid To / By</th>
              <th style="width: 10%;">Head</th>
              <th style="width: 25.5%;">Particulars / Bill Details</th>
              <th style="width: 7.5%;">Cheque #</th>
              <th style="width: 6.5%;">Receipts (Rs.)</th>
              <th style="width: 7%;">Payments (Rs.)</th>
              <th style="width: 7%;">Balance (Rs.)</th>
            </tr>
          </thead>
          <tbody>
            ${perHeadRowsHtml}
          </tbody>
        </table>
      </div>
    `;
  }).join('');

  return `
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <title>Multi-Head Expenditure Statement - GVTI(W) Samanabad</title>
        <style>
          @page {
            size: A4 landscape;
            margin: 6mm 6mm;
          }
          @media print {
            body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            .head-section {
              break-inside: auto !important;
              page-break-inside: auto !important;
            }
          }
          * { box-sizing: border-box; }
          body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            color: #0f172a;
            background: #ffffff;
            margin: 0;
            padding: 0;
            font-size: 8px;
            line-height: 1.2;
          }
          .header-container {
            display: flex;
            align-items: center;
            justify-content: space-between;
            border-bottom: 2px solid #0b2545;
            padding-bottom: 5px;
            margin-bottom: 6px;
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .logo-box { width: 44px; height: 44px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; }
          .logo-box img { max-width: 44px; max-height: 44px; object-fit: contain; }
          .inst-center { text-align: center; flex: 1; margin: 0 8px; }
          .inst-h1 { font-size: 13px; font-weight: 900; letter-spacing: 0.5px; text-transform: uppercase; margin: 0; color: #0b2545; }
          .inst-sub { font-size: 8px; color: #475569; font-weight: 600; margin: 1px 0 0 0; }
          .statement-badge { display: inline-block; font-size: 9.5px; font-weight: 900; text-transform: uppercase; background: #0b2545; color: #ffffff; padding: 2px 8px; border-radius: 3px; margin-top: 2px; }
          .meta-side-box {
            font-size: 7.5px;
            font-family: monospace;
            color: #475569;
            text-align: right;
            border-left: 1px solid #cbd5e1;
            padding-left: 8px;
            line-height: 1.35;
            white-space: nowrap;
          }
          .badges-strip {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 4px;
            flex-wrap: wrap;
            margin-top: 2px;
          }
          .head-badge {
            background: #e2e8f0;
            color: #0f172a;
            padding: 1px 5px;
            border-radius: 3px;
            font-weight: 800;
            font-family: monospace;
            font-size: 7.5px;
            border: 1px solid #cbd5e1;
          }
          .grand-kpi-grid {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 6px;
            margin-bottom: 6px;
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .head-section {
            margin-top: 8px;
            border: 1px solid #cbd5e1;
            border-radius: 4px;
            padding: 6px 8px;
            background: #ffffff;
            break-inside: auto;
            page-break-inside: auto;
          }
          .head-section:first-of-type {
            margin-top: 2px;
          }
          .head-top-block {
            break-inside: avoid;
            page-break-inside: avoid;
            break-after: avoid;
            page-break-after: avoid;
          }
          .head-title-bar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            border-bottom: 1.5px solid #0b2545;
            padding-bottom: 4px;
            margin-bottom: 5px;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin-top: 2px;
            font-size: 7.8px;
            break-inside: auto;
            page-break-inside: auto;
          }
          thead {
            display: table-header-group;
            break-inside: avoid;
            page-break-inside: avoid;
            break-after: avoid;
          }
          tbody {
            break-inside: auto;
            page-break-inside: auto;
          }
          tfoot {
            display: table-footer-group;
          }
          tr {
            break-inside: avoid;
            page-break-inside: avoid;
          }
          th {
            background-color: #0b2545;
            color: #ffffff;
            font-weight: 800;
            text-transform: uppercase;
            letter-spacing: 0.3px;
            padding: 3.5px 3px;
            border: 1px solid #0b2545;
            font-size: 7.5px;
            text-align: center;
          }
          td {
            padding: 2.5px 3px;
            border: 1px solid #cbd5e1;
            vertical-align: middle;
          }
          tr:nth-child(even) { background-color: #f8fafc; }
          .center { text-align: center; }
          .right { text-align: right; }
          .font-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
          .font-bold { font-weight: 700; }
          .italic { font-style: italic; }
          .text-emerald { color: #15803d; font-weight: 700; }
          .text-rose { color: #b91c1c; font-weight: 700; }
          .text-navy { color: #0b2545; font-weight: 900; }
          .opening-row { background-color: #f1f5f9 !important; break-inside: avoid; page-break-inside: avoid; }
          .subtotal-row { background-color: #e2e8f0 !important; break-inside: avoid; page-break-inside: avoid; }
          .closing-row { background-color: #eff6ff !important; border-top: 1.5px solid #0b2545; break-inside: avoid; page-break-inside: avoid; }
          .bold-text { font-weight: 700; color: #0f172a; }
          .desc-text { color: #475569; font-size: 7.5px; }
          .bill-info-text { font-family: monospace; font-size: 7px; color: #0284c7; }
          .signatures-container {
            margin-top: 16px;
            padding-top: 6px;
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 20px;
            text-align: center;
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .sig-column {
            border-top: 1px solid #475569;
            padding-top: 4px;
            font-size: 8px;
          }
          .official-footer-strip {
            margin-top: 8px;
            padding-top: 4px;
            border-top: 1px solid #e2e8f0;
            display: flex;
            justify-content: space-between;
            font-size: 7px;
            font-family: monospace;
            color: #94a3b8;
            break-inside: avoid;
            page-break-inside: avoid;
          }
        </style>
      </head>
      <body>
        <!-- Header Strip -->
        <div class="header-container">
          <div class="logo-box">
            <img src="${gvtiwLogoSrc}" alt="GVTI(W) Logo" onerror="this.style.display='none'" />
          </div>

          <div class="inst-center">
            <div style="font-size: 7.5px; font-family: monospace; color: #475569; font-weight: 700; margin-bottom: 2px;">${sourceLabel}</div>
            <h1 class="inst-h1">GOVERNMENT VOCATIONAL TRAINING INSTITUTE (W)</h1>
            <p class="inst-sub">Samanabad, Faisalabad • Accounts & Finance Wing</p>
            <div class="statement-badge">MULTI-HEAD EXPENDITURE STATEMENT (CONSOLIDATED)</div>
            <div class="badges-strip">
              <span style="font-weight: 800; font-size: 8px; color: #475569;">${multiHeadData.headReports.length} Heads Selected:</span>
              ${multiHeadData.selectedHeadCodes.map((c) => `<span class="head-badge">${c}</span>`).join('')}
            </div>
          </div>

          <div class="logo-box">
            <img src="${tevtaLogoSrc}" alt="TEVTA Logo" onerror="this.style.display='none'" />
          </div>

          <div class="meta-side-box">
            <div>Generated: <strong>${generatedTimestamp}</strong></div>
            <div>Period: <strong>${periodLabel}</strong></div>
            <div>Total Heads: <strong>${multiHeadData.headReports.length}</strong></div>
            <div>Total Tx: <strong>${multiHeadData.grandTotal.totalTransactionsCount}</strong></div>
          </div>
        </div>

        <div style="font-size:7.5px;color:#475569;margin:2px 0 5px">${reportFaceLine({period:periodLabel,filters:multiHeadData.selectedHeadCodes.join(', '),rows:multiHeadData.grandTotal.totalTransactionsCount,basis:'Head expenditure — opening + reappropriation + receipts − payments',source:sourceLabel.replace(/^Source: /,'')})}</div>
        <!-- GRAND TOTAL CARD (4 KPI BOXES) -->
        <div class="grand-kpi-grid">
          ${grandKpiHtml}
        </div>

        <!-- PER-HEAD SECTIONS -->
        ${headSectionsHtml}

        <!-- SIGNATURES BLOCK -->
        <div class="signatures-container">
          ${OFFICIAL_SIGNATORIES.map((sig) => `
            <div class="sig-column">
              <strong style="text-transform: uppercase;">${sig.name}</strong>
              <span style="font-weight: 600; color: #334155; display: block;">${sig.role}</span>
              <span style="font-size: 7.5px; font-weight: 800; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px; display: block; margin-top: 1px;">${sig.label}</span>
            </div>
          `).join('')}
        </div>

        <!-- WATERMARK FOOTER -->
        <div class="official-footer-strip">
          <div>e-CashBook &amp; Voucher System developed by MKZ for institute 33028</div>
          <div>Government Vocational Training Institute (W) Samanabad, Faisalabad</div>
        </div>
      </body>
    </html>
  `;
}
