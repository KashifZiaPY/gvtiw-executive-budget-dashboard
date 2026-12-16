// Read-only Exceptions & Tie-Out engine (Enterprise Phase 3).
// Pure checks over data already loaded in the browser. It never fixes,
// edits, deletes or recalculates any official figure — it only reports.
// Tolerance is Rs. 1 so paisa rounding never becomes noise.
import type { BankAccountKey, CashBookAccountState, MasterVoucher } from '../data/cashBookData';
import { activeVouchers, isCancelledVoucher, isUnknownVoucherStatus } from './voucherStatus';

export type ExceptionSeverity = 'High' | 'Review' | 'Info';
export interface TieOutException {
  severity: ExceptionSeverity; check: string; source: string; reference: string;
  issue: string; expected: string; actual: string; difference: string;
}
export interface TieOutCheck {
  label: string; status: 'Passed' | 'Needs review' | 'Not checked'; detail: string;
}
export interface TieOutResult { checks: TieOutCheck[]; exceptions: TieOutException[]; voucherCount: number; activeCount: number; cancelledCount: number; cashBookRows: number; }

// Exact bank names the CashBook builder accepts (apiEngine BANK_NAME_TO_KEY).
// A voucher outside this list is silently skipped by the CashBooks, so this
// check is reliable — unlike fuzzy name matching.
export const EXACT_BANK_TO_KEY: Record<string, BankAccountKey> = {
  'Payment of Non Salary Expenditures For 2026-2027': 'NS',
  'Payment of Pupil Funds For 2026-2027': 'PF',
  'Payment of TEVTA Fee Collection For 2026-2027': 'FC',
  'Payment of Securities For 2026-2027': 'SEC',
  'Payment of Short Course For 2026-2027': 'SC',
  'Payment of AAA For 2026-2027': 'AA',
};
const TOL = 1;
const rs = (n: number) => `Rs. ${Math.round(n).toLocaleString('en-US')}`;
const num = (n?: number) => (typeof n === 'number' && isFinite(n) ? n : 0);

/** Exact AAA bank only (trim, then the exact list — never fuzzy matching). */
export function isExactAaaBank(bankAccount?: string | null): boolean {
  return EXACT_BANK_TO_KEY[(bankAccount || '').trim()] === 'AA';
}

/** The one shared real-cheque predicate (Payment Evidence, PAF cheque
 *  labels, Exceptions, shadow diagnostic). AAA payments are made by the
 *  Director Office with its own cheque numbers; the institute only makes
 *  the voucher/bill and the cheque field holds random undesigned text, so
 *  exact-AA cheque text is NEVER a real cheque here, whatever its digits
 *  or format (the text itself stays untouched in data, matrix, search and
 *  exports). Every other account has real cheque numbers: at least 4
 *  digits, named placeholders excluded. Digits with punctuation, leading
 *  zeros, spaces/hyphens and alphanumeric forms with >= 4 digits stay
 *  real, exactly as the Exceptions rule always allowed. */
export function isRealCheque(raw?: string | null, bankAccount?: string | null): boolean {
  if (isExactAaaBank(bankAccount)) return false;
  const s = (raw || '').trim();
  if (!s || /^(0+|direct\s*debit|debit|aaa|n\/?a|none|nil|bc|-+)$/i.test(s)) return false;
  return (s.match(/\d/g) || []).length >= 4;
}

export function parseVoucherDate(raw?: string): Date | null {
  const s = (raw || '').trim(); if (!s) return null;
  const months: Record<string, number> = { jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11 };
  let y=0,m=-1,d=0;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dmy = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3,})[-/ ](\d{4})$/);
  if (iso) { y=+iso[1]; m=+iso[2]-1; d=+iso[3]; }
  else if (dmy && months[dmy[2].slice(0,3).toLowerCase()] !== undefined) { d=+dmy[1]; m=months[dmy[2].slice(0,3).toLowerCase()]; y=+dmy[3]; }
  else return null;
  const date = new Date(y, m, d);
  return date.getFullYear()===y && date.getMonth()===m && date.getDate()===d ? date : null; // rejects 31-Sep etc.
}

export function runTieOut(
  vouchers: MasterVoucher[],
  states: Partial<Record<BankAccountKey, CashBookAccountState>> | null,
  today = new Date(),
): TieOutResult {
  const ex: TieOutException[] = []; const checks: TieOutCheck[] = [];
  const add = (severity: ExceptionSeverity, check: string, source: string, reference: string, issue: string, expected='—', actual='—', difference='—') =>
    ex.push({ severity, check, source, reference, issue, expected, actual, difference });
  const finish = (label: string, before: number, okDetail: string) => {
    const n = ex.length - before;
    checks.push({ label, status: n ? 'Needs review' : 'Passed', detail: n ? `${n} item(s) below` : okDetail });
  };
  const keys = Object.keys(states || {}) as BankAccountKey[];
  let cashBookRows = 0;

  // 1. CashBook arithmetic
  let b = ex.length;
  if (!states || !keys.length) checks.push({ label:'CashBook opening + receipts − payments = closing', status:'Not checked', detail:'No CashBook data loaded in this browser yet — open Digital CashBooks / Sync first.' });
  else {
    for (const k of keys) { const s = states[k]!; cashBookRows += s.entries?.length || 0;
      const rec = (s.entries||[]).reduce((a,e)=>a+num(e.receipts),0);
      const pay = (s.entries||[]).reduce((a,e)=>a+num(e.payments),0);
      const closing = num(s.openingBalance)+num(s.totalReceipts)-num(s.totalPayments);
      if (Math.abs(closing-num(s.closingBalance))>TOL) add('High','CashBook arithmetic',k,`${s.entries?.length||0} rows`,'Opening + receipts − payments does not equal closing',rs(closing),rs(s.closingBalance),rs(s.closingBalance-closing));
      if (Math.abs(rec-num(s.totalReceipts))>TOL) add('High','CashBook arithmetic',k,`${s.entries?.length||0} rows`,'Row receipts do not equal total receipts',rs(rec),rs(s.totalReceipts),rs(s.totalReceipts-rec));
      if (Math.abs(pay-num(s.totalPayments))>TOL) add('High','CashBook arithmetic',k,`${s.entries?.length||0} rows`,'Row payments do not equal total payments',rs(pay),rs(s.totalPayments),rs(s.totalPayments-pay));
    }
    finish('CashBook opening + receipts − payments = closing', b, `${keys.length} CashBooks, ${cashBookRows} rows, within Rs. 1`);
  }

  // CANCELLED split: every financial check is active-only; identity
  // integrity (duplicate number/Sr, status token) keeps every retained
  // row. A cancelled row must never raise a payment exception.
  const active = activeVouchers(vouchers);
  const cancelled = vouchers.filter(isCancelledVoucher);
  const ref = (v: MasterVoucher) => v.voucherNo || `Sr ${v.srNo}`;
  const bank = (v: MasterVoucher) => EXACT_BANK_TO_KEY[(v.bankAccount||'').trim()] || 'Unknown bank';

  // 2/3. Voucher arithmetic (blank excluding-tax is Info, never an error)
  b = ex.length; let blankExcl = 0;
  for (const v of active) {
    if (num(v.billAmtExclTax) > 0) {
      const exp = num(v.billAmtExclTax)+num(v.gstAmount)+num(v.praTaxOnBill);
      if (Math.abs(exp-num(v.billAmountGross))>TOL) add('Review','Voucher gross split',bank(v),ref(v),'Excluding tax + GST + PRA on bill does not equal gross',rs(exp),rs(v.billAmountGross),rs(v.billAmountGross-exp));
    } else if (num(v.billAmountGross) > 0) blankExcl++;
  }
  finish('Voucher gross = excluding tax + GST + PRA on bill', b, 'All vouchers with excluding-tax filled agree within Rs. 1');
  checks.push({ label:'Excluding-tax amount blank', status: blankExcl?'Needs review':'Passed', detail: blankExcl?`${blankExcl} voucher(s) — known old entries, information only, not an arithmetic error`:'None' });
  if (blankExcl) add('Info','Excluding-tax blank','Vouchers',`${blankExcl} vouchers`,'Excluding-tax amount is blank, so the gross split cannot be checked for these. Known old entries.');

  b = ex.length;
  for (const v of active) if (num(v.billAmountGross) > 0) {
    const exp = num(v.billAmountGross)-num(v.incomeTaxAmount)-num(v.praAmount);
    if (Math.abs(exp-num(v.chequeAmountNet))>TOL) add('High','Voucher net',bank(v),ref(v),'Gross − income tax − PRA paid does not equal net cheque',rs(exp),rs(v.chequeAmountNet),rs(v.chequeAmountNet-exp));
  }
  finish('Voucher net = gross − income tax − PRA paid', b, `${active.length} active vouchers within Rs. 1`);

  // 4. Duplicates
  b = ex.length; const byNo = new Map<string, MasterVoucher[]>();
  vouchers.forEach(v=>{ const k=(v.voucherNo||'').trim().toUpperCase(); if(k) byNo.set(k,[...(byNo.get(k)||[]),v]); });
  byNo.forEach((list,k)=>{ if(list.length>1) add('High','Duplicate voucher number',list.map(bank).join('/'),k,`Same voucher number on ${list.length} vouchers (Sr ${list.map(v=>v.srNo).join(', ')})`); });
  finish('Duplicate voucher numbers', b, 'None');

  b = ex.length; const bySr = new Map<number, MasterVoucher[]>();
  vouchers.forEach(v=>{ if(v.srNo) bySr.set(v.srNo,[...(bySr.get(v.srNo)||[]),v]); });
  bySr.forEach((list,sr)=>{ if(list.length>1) add('High','Duplicate Sr.#',list.map(bank).join('/'),`Sr ${sr}`,`Same Sr.# on ${list.length} vouchers (${list.map(ref).join(', ')})`); });
  finish('Duplicate Sr.# (cancelled rows included)', b, 'None');

  b = ex.length; const byChq = new Map<string,string[]>();
  for (const v of active) {
    const legs: [string,string][] = [['NET',v.chequeNoNet],['PRA',v.chequeNoPra],['IT',v.chequeNoIncomeTax]];
    for (const [leg,chq] of legs) if (isRealCheque(chq, v.bankAccount)) {
      const k = `${bank(v)}|${chq.trim().toUpperCase()}`; byChq.set(k,[...(byChq.get(k)||[]),`${ref(v)} ${leg}`]);
    }
  }
  byChq.forEach((list,k)=>{ if(list.length>1){ const [bk,chq]=k.split('|'); add('High','Duplicate cheque number',bk,chq,`Same real cheque used ${list.length} times: ${list.join('; ')}`); } });
  finish('Duplicate real cheque numbers (same bank)', b, 'None — AAA cheque text (Director Office payment) and blank / 0 / named placeholders ignored');

  // 5. Missing fields, dates, bank, amounts (active payment fields)
  b = ex.length;
  for (const v of active) {
    const missing = [!v.voucherNo?.trim()&&'voucher no', !(v.chequeDate||v.billDate)?.trim()&&'date', !v.payeeName?.trim()&&'payee', !v.accountHead?.trim()&&'account head', !v.bankAccount?.trim()&&'bank'].filter(Boolean);
    if (missing.length) add('Review','Missing fields',bank(v),ref(v),`Missing: ${missing.join(', ')}`);
  }
  finish('Missing voucher no / date / payee / head / bank', b, 'None missing');

  b = ex.length; const fyStart=new Date(2026,6,1), fyEnd=new Date(2027,5,30,23,59,59);
  for (const v of active) { const raw=(v.chequeDate||v.billDate||'').trim(); if(!raw) continue; const d=parseVoucherDate(raw);
    if (!d) add('High','Voucher dates',bank(v),ref(v),'Date does not exist or cannot be read','Real date',raw);
    else if (d<fyStart||d>fyEnd) add('Review','Voucher dates',bank(v),ref(v),'Date is outside FY 2026-27','01-Jul-2026 to 30-Jun-2027',raw);
    else if (d>today) add('Review','Voucher dates',bank(v),ref(v),'Date is in the future','Not after today',raw);
  }
  finish('Invalid / future / outside-FY dates', b, 'All dates real and inside FY 2026-27');

  b = ex.length;
  for (const v of active) if (v.bankAccount?.trim() && !EXACT_BANK_TO_KEY[v.bankAccount.trim()])
    add('High','Unknown bank','Vouchers',ref(v),'Bank name is not one of the six exact CashBook banks, so this voucher is skipped by the CashBooks','Exact bank name',v.bankAccount);
  finish('Unknown bank (exact CashBook names)', b, 'Every voucher bank is recognised');

  b = ex.length;
  for (const v of active) {
    const neg = [['gross',v.billAmountGross],['net',v.chequeAmountNet],['GST',v.gstAmount],['PRA paid',v.praAmount],['income tax',v.incomeTaxAmount]].filter(([,n])=>num(n as number)<0).map(([x])=>x);
    if (neg.length) add('High','Amounts',bank(v),ref(v),`Negative amount: ${neg.join(', ')}`);
    else if (num(v.billAmountGross)<=0) add('High','Amounts',bank(v),ref(v),'Gross amount is zero or blank','Above zero',rs(v.billAmountGross));
    else if (num(v.chequeAmountNet)===0) add('Review','Amounts',bank(v),ref(v),'Net cheque is zero although gross is above zero','Above zero',rs(0));
  }
  finish('Zero / negative amounts', b, 'None suspicious');

  // 6. Cache consistency — CashBook payments are built from voucher legs,
  // so this proves the loaded caches agree, NOT an independent sheet total.
  b = ex.length;
  if (!states || !keys.length) checks.push({ label:'CashBook payments vs voucher legs (cache consistency)', status:'Not checked', detail:'No CashBook data loaded yet.' });
  else {
    for (const k of keys) {
      // builder only adds legs above zero; mirror that exactly
      const exact = active.filter(v=>EXACT_BANK_TO_KEY[(v.bankAccount||'').trim()]===k)
        .reduce((a,v)=>a+(num(v.chequeAmountNet)>0?num(v.chequeAmountNet):0)+(num(v.incomeTaxAmount)>0?num(v.incomeTaxAmount):0)+(num(v.praAmount)>0?num(v.praAmount):0),0);
      if (Math.abs(exact-num(states[k]!.totalPayments))>TOL) add('Review','Cache consistency',k,'Payments','Loaded CashBook payments differ from loaded voucher NET+IT+PRA legs — usually one cache is older; Sync and recheck',rs(exact),rs(states[k]!.totalPayments),rs(states[k]!.totalPayments-exact));
    }
    finish('CashBook payments vs voucher legs (cache consistency)', b, 'Loaded caches agree. Note: CashBook payments are built from vouchers, so this is not an independent sheet proof.');
  }

  // 7. Cancelled rows and status tokens. Reason/audit presence is NOT
  // checked here: the Audit Log is not loaded inside Exceptions, and no
  // comparison is invented. The leg check is cache consistency only
  // (derived CashBooks are built from vouchers) — it cannot prove the
  // sheet legs were removed; the backend verified that at cancel time.
  b = ex.length;
  for (const v of vouchers) if (isUnknownVoucherStatus(v.entryStatus))
    add('Review','Unknown voucher status',bank(v),ref(v),'Status is not New / Updated / CANCELLED — figures keep it as active until a human decides','Known status',String(v.entryStatus));
  finish('Voucher status tokens known', b, 'Every status is blank, New, Updated or CANCELLED');

  b = ex.length;
  for (const v of cancelled) {
    const missing = [!v.voucherNo?.trim()&&'voucher no', !v.accountHead?.trim()&&'account head', !v.bankAccount?.trim()&&'bank'].filter(Boolean);
    if (missing.length) add('Review','Cancelled voucher identity',bank(v),ref(v),`Cancelled row missing: ${missing.join(', ')} — audit integrity, not a payment exception`);
    for (const k of keys) {
      const legs = (states![k]!.entries||[]).filter(e => e.entryType==='PAYMENT' && ((v.voucherNo && e.voucherSerial===v.voucherNo) || e.vNo===String(v.srNo)));
      if (legs.length) add('High','Cancelled voucher legs',k,ref(v),`${legs.length} payment leg(s) for a CANCELLED voucher in the loaded CashBook cache — Sync and recheck; if it stays, do not enter further until checked`,'No legs',`${legs.length} leg(s)`);
    }
  }
  finish('Cancelled vouchers retained, not paid', b, cancelled.length ? `${cancelled.length} cancelled row(s) retained with original values, no legs in the loaded caches, excluded from every financial check above` : 'None cancelled');

  checks.push(
    { label:'Account head in master list', status:'Not checked', detail:'Built-in head list can lag a new live head — flagging it would create false alarms.' },
    { label:'Dashboard / heads / reconciliation / TFC / Payment Evidence tie-out', status:'Not checked', detail:'Not loaded inside Admin, and some totals use different definitions. No invented comparison.' },
  );
  const order = { High:0, Review:1, Info:2 } as const;
  ex.sort((a,c)=>order[a.severity]-order[c.severity] || a.check.localeCompare(c.check));
  return { checks, exceptions: ex, voucherCount: vouchers.length, activeCount: active.length, cancelledCount: cancelled.length, cashBookRows };
}
