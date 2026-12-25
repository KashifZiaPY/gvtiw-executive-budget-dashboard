import {
  AccountHead,
  CategorySummary,
  CategoryType,
  DashboardResponse,
  GrandTotalSummary,
  VoucherTransaction,
  AuditLogEntry,
  AiInsightResponse,
} from '../types';
import {
  INITIAL_ACCOUNTS,
  INITIAL_VOUCHERS,
  INITIAL_AUDIT_LOGS,
  CATEGORY_DISPLAY_ORDER,
  CATEGORY_METADATA,
  INSTITUTE_NAME,
  REPORT_TITLE,
  FINANCIAL_YEAR,
  DEV_WATERMARK,
  SCRIPT_VERSION,
  SOURCE_SHEET_URL,
  WEB_APP_URL,
} from '../data/initialData';
import { syncLiveNsAndAaaHeadBudgets, getAaaHeadBudgetRows, isAaaBankAccount } from './headBalanceService';
import { INITIAL_MASTER_VOUCHERS, MasterVoucher } from '../data/cashBookData';
import { clearDataRefreshing, getDataHealth, hasCache, markDataRefreshing, overallDataHealth, recordDataProblem, recordDataSuccess } from './dataHealth';
import { stashHeadsSnapshot } from './privateShadow';
import { adaptCashbookOpening, adaptHeadOpeningsRows, adaptVisibleRows, invalidatePrivateMemo, newPrivateCycleId, peekPrivateMemo, privateMemoAgeMs, privateVisibleDataRowCount, readPrivateSource, SOURCE_ROUTE, type PrivateReadOptions } from './privateTransport';
import { getSessionPin } from './appsScriptApi';
import { activeVouchers as nonCancelledVouchers, isCancelledVoucher } from './voucherStatus';

const GOOGLE_SHEET_CSV_URL =
  'https://docs.google.com/spreadsheets/d/1wU3zS6BSrCJuFqio8Az7sKkCcwuTOSeJ8GRW7FhCRls/export?format=csv&gid=240736415';

export const NS_CASHBOOK_SPREADSHEET_ID = '1CJ-IW14fyHSIvux07kxn6HVomfNstYtbkNLPAaXvexY';
export const STORAGE_KEY_LIVE_HEAD_OPENINGS = 'gvtiw_live_head_openings_map_v1';

const STORAGE_KEY_ACCOUNTS = 'gvtiw_accounts_store_v32';
const STORAGE_KEY_VOUCHERS = 'gvtiw_vouchers_store_v32';
const STORAGE_KEY_AUDITS = 'gvtiw_audits_store_v32';
const STORAGE_KEY_SPOTLIGHT = 'gvtiw_spotlight_code_v32';
const STORAGE_KEY_LATEST_ACTIVITY_TS = 'gvtiw_latest_activity_ts_v32';

const VALID_ACCOUNT_CODES = new Set(INITIAL_ACCOUNTS.map((a) => a.code));

function calculateHash(acc: { opening: number; reappr: number; receipts: number; payments: number; balance: number }): string {
  return `${acc.opening.toFixed(2)}|${acc.reappr.toFixed(2)}|${acc.receipts.toFixed(2)}|${acc.payments.toFixed(2)}|${acc.balance.toFixed(2)}`;
}

// -------------------------------------------------------------
// PART 2: LIVE HEAD-WISE OPENING BALANCES FROM "Account Heads" TAB
// Queries NS Cash Book spreadsheet (ID: 1CJ-IW14fyHSIvux07kxn6HVomfNstYtbkNLPAaXvexY)
// Reads rows 3 through 44, columns B (Head Code) and D (Opening as on 01-07-2026)
// -------------------------------------------------------------

export async function fetchLiveHeadWiseOpeningBalances(options: PrivateReadOptions = {}): Promise<Record<string, number>> {
  const url = `https://docs.google.com/spreadsheets/d/${NS_CASHBOOK_SPREADSHEET_ID}/gviz/tq?tqx=out:json&sheet=Account%20Heads&range=B3:D44&headers=0&_t=${Date.now()}`;
  const liveMap: Record<string, number> = {};
  let rows: any = null;
  let fromMemo = false;

  if (SOURCE_ROUTE['head-openings'] === 'private') {
    // Build A: authenticated private read; the shadow-proven adapter
    // hands the parser below exactly the rows public gviz produced.
    const result = await readPrivateSource('head-openings', options);
    if (!result.ok) {
      // Discarded = locked mid-cycle: apply and record nothing.
      if (!result.discarded) recordDataProblem('head-openings', { hasCache: hasCache(STORAGE_KEY_LIVE_HEAD_OPENINGS), seed: true, error: 'Account Heads unavailable' });
      return liveMap;
    }
    fromMemo = result.fromMemo;
    rows = adaptHeadOpeningsRows(result.source);
    if (!Array.isArray(rows) || rows.length === 0) {
      invalidatePrivateMemo('head-openings');
      recordDataProblem('head-openings', { hasCache: hasCache(STORAGE_KEY_LIVE_HEAD_OPENINGS), seed: true, error: 'Account Heads unavailable' }); return liveMap;
    }
  } else {
  try {
    let res: Response | null = null;
    try {
      res = await fetch(url);
    } catch {
      await new Promise((r) => setTimeout(r, 400));
      try {
        res = await fetch(url);
      } catch {
        res = null;
      }
    }

    if (!res || !res.ok) {
      console.warn('Failed to fetch live Account Heads from Google Sheet (HTTP response not ok).');
      recordDataProblem('head-openings', { hasCache: hasCache(STORAGE_KEY_LIVE_HEAD_OPENINGS), seed: true, error: 'Account Heads unavailable' }); return liveMap;
    }

    const text = await res.text();
    const match = text.match(/setResponse\((.*)\);/s);
    if (!match || !match[1]) {
      console.warn('Invalid JSONP structure received for Account Heads tab.');
      recordDataProblem('head-openings', { hasCache: hasCache(STORAGE_KEY_LIVE_HEAD_OPENINGS), seed: true, error: 'Account Heads unavailable' }); return liveMap;
    }

    const parsed = JSON.parse(match[1]);
    rows = parsed?.table?.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
      console.warn('No rows found in Account Heads tab response.');
      recordDataProblem('head-openings', { hasCache: hasCache(STORAGE_KEY_LIVE_HEAD_OPENINGS), seed: true, error: 'Account Heads unavailable' }); return liveMap;
    }

  } catch (err) {
    console.warn('Error fetching live head-wise opening balances from Account Heads tab:', err);
    recordDataProblem('head-openings', { hasCache: hasCache(STORAGE_KEY_LIVE_HEAD_OPENINGS), seed: true, error: 'Account Heads unavailable' }); return liveMap;
  }
  }

  const parseNum = (val: any): number => {
    if (val === null || val === undefined) return 0;
    if (typeof val === 'number') return isNaN(val) ? 0 : val;
    const s = String(val).replace(/,/g, '').trim();
    if (s === '-' || s === '') return 0;
    if (s.startsWith('(') && s.endsWith(')')) {
      const n = parseFloat(s.slice(1, -1));
      return isNaN(n) ? 0 : -n;
    }
    const n = parseFloat(s);
    return isNaN(n) ? 0 : n;
  };

  for (const r of rows) {
    const c = r?.c || [];
    if (c.length === 0) continue;

    let code = '';
    let openingVal: any = null;

    // In range B3:D44: Column B is index 0, Column D is index 2
    // In full-sheet fallback: Column B is index 1, Column D is index 3
    if (c[0]?.v && String(c[0].v).trim().startsWith('A')) {
      code = String(c[0].v).trim();
      openingVal = c[2]?.v !== undefined ? c[2].v : c[2]?.f;
    } else if (c[1]?.v && String(c[1].v).trim().startsWith('A')) {
      code = String(c[1].v).trim();
      openingVal = c[3]?.v !== undefined ? c[3].v : c[3]?.f;
    }

    if (code) {
      liveMap[code] = parseNum(openingVal);
    }
  }
  // The shadow runs only on the public route; a memo hit is not a new
  // live load, so Data Health keeps the time of the actual read.
  if (SOURCE_ROUTE['head-openings'] === 'public' && Object.keys(liveMap).length) stashHeadsSnapshot('head-openings', rows, 'gviz');
  if (Object.keys(liveMap).length) { if (!fromMemo) recordDataSuccess('head-openings', Object.keys(liveMap).length); }
  else { if (SOURCE_ROUTE['head-openings'] === 'private') invalidatePrivateMemo('head-openings'); recordDataProblem('head-openings', { hasCache: hasCache(STORAGE_KEY_LIVE_HEAD_OPENINGS), seed: true, error: 'Account Heads unavailable' }); }
  return liveMap;
}

export function applyLiveOpeningBalancesToAccounts(
  accounts: AccountHead[],
  liveMap: Record<string, number>
): { updatedCount: number; missingCodes: string[] } {
  const missingCodes: string[] = [];
  let updatedCount = 0;

  // Identify any head code in INITIAL_ACCOUNTS that does not exist in liveMap
  for (const staticAcc of INITIAL_ACCOUNTS) {
    if (staticAcc.code && liveMap[staticAcc.code] === undefined) {
      missingCodes.push(staticAcc.code);
    }
  }

  if (missingCodes.length > 0) {
    console.warn(
      `[Head-wise Opening Balances] The following ${missingCodes.length} account head codes from initialData.ts were not found live in Account Heads tab: ${missingCodes.join(', ')}`
    );
  }

  // Override live opening values in target accounts array
  for (const acc of accounts) {
    if (acc.code && liveMap[acc.code] !== undefined) {
      acc.opening = liveMap[acc.code];
      acc.balance = acc.opening + acc.reappr + acc.receipts - acc.payments;
      const totalAlloc = acc.opening + acc.reappr + acc.receipts;
      acc.burnRate = totalAlloc > 0 ? acc.payments / totalAlloc : 0;
      acc.hash = calculateHash(acc);
      updatedCount++;
    }
  }

  // Also override INITIAL_ACCOUNTS in-memory so subsequent clones/references inherit live opening values
  for (const initAcc of INITIAL_ACCOUNTS) {
    if (initAcc.code && liveMap[initAcc.code] !== undefined) {
      initAcc.opening = liveMap[initAcc.code];
      initAcc.balance = initAcc.opening + initAcc.reappr + initAcc.receipts - initAcc.payments;
      const totalAlloc = initAcc.opening + initAcc.reappr + initAcc.receipts;
      initAcc.burnRate = totalAlloc > 0 ? initAcc.payments / totalAlloc : 0;
      initAcc.hash = calculateHash(initAcc);
    }
  }

  return { updatedCount, missingCodes };
}

function getAccountsStore(): AccountHead[] {
  // Clear any legacy polluted local storage keys
  try {
    localStorage.removeItem('gvtiw_accounts_store');
    localStorage.removeItem('gvtiw_spotlight_code');
  } catch {}

  // Prime INITIAL_ACCOUNTS with cached live head opening balances if available
  try {
    const cachedOpeningsRaw = localStorage.getItem(STORAGE_KEY_LIVE_HEAD_OPENINGS);
    if (cachedOpeningsRaw) {
      const cachedMap = JSON.parse(cachedOpeningsRaw);
      if (cachedMap && typeof cachedMap === 'object') {
        applyLiveOpeningBalancesToAccounts(INITIAL_ACCOUNTS, cachedMap);
      }
    }
  } catch {}

  const saved = localStorage.getItem(STORAGE_KEY_ACCOUNTS);
  if (saved) {
    try {
      const parsed: AccountHead[] = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        // Strictly filter to ensure only canonical 38 accounts are accepted
        const sanitized = parsed.filter(
          (a) =>
            a &&
            a.code &&
            VALID_ACCOUNT_CODES.has(a.code) &&
            !a.code.toUpperCase().includes('SUBTOTAL') &&
            !a.code.toUpperCase().includes('GRAND') &&
            !a.code.toUpperCase().includes('TOTAL')
        );
        if (sanitized.length === INITIAL_ACCOUNTS.length) {
          return sanitized;
        }
      }
    } catch {
      // ignore
    }
  }
  return JSON.parse(JSON.stringify(INITIAL_ACCOUNTS));
}

function saveAccountsStore(accounts: AccountHead[]) {
  // Never save corrupted non-head objects
  const sanitized = accounts.filter(
    (a) =>
      a &&
      a.code &&
      VALID_ACCOUNT_CODES.has(a.code) &&
      !a.code.toUpperCase().includes('SUBTOTAL') &&
      !a.code.toUpperCase().includes('GRAND') &&
      !a.code.toUpperCase().includes('TOTAL')
  );
  localStorage.setItem(STORAGE_KEY_ACCOUNTS, JSON.stringify(sanitized));
}

function getVouchersStore(): VoucherTransaction[] {
  const saved = localStorage.getItem(STORAGE_KEY_VOUCHERS);
  if (saved) {
    try {
      return JSON.parse(saved);
    } catch {
      // ignore
    }
  }
  return JSON.parse(JSON.stringify(INITIAL_VOUCHERS));
}

function saveVouchersStore(vouchers: VoucherTransaction[]) {
  localStorage.setItem(STORAGE_KEY_VOUCHERS, JSON.stringify(vouchers));
}

function getAuditsStore(): AuditLogEntry[] {
  const saved = localStorage.getItem(STORAGE_KEY_AUDITS);
  if (saved) {
    try {
      return JSON.parse(saved);
    } catch {
      // ignore
    }
  }
  return JSON.parse(JSON.stringify(INITIAL_AUDIT_LOGS));
}

function saveAuditsStore(audits: AuditLogEntry[]) {
  localStorage.setItem(STORAGE_KEY_AUDITS, JSON.stringify(audits));
}

export function computeAggregations(accounts: AccountHead[]) {
  const categoryMap: Record<CategoryType, AccountHead[]> = {
    Salary: [],
    'Non Salary': [],
    Placement: [],
    NAVTTC: [],
    CMSDI: [],
    'Own Fund': [],
    'Interest Income': [],
    'Other Income': [],
    AAA: [],
    Uncategorized: [],
  };

  accounts.forEach((acc) => {
    acc.balance = acc.opening + acc.reappr + acc.receipts - acc.payments;
    const totalAllocated = acc.opening + acc.reappr + acc.receipts;
    acc.burnRate = totalAllocated > 0 ? acc.payments / totalAllocated : 0;
    acc.hash = calculateHash(acc);

    if (!categoryMap[acc.category]) {
      categoryMap[acc.category] = [];
    }
    categoryMap[acc.category].push(acc);
  });

  const categories: CategorySummary[] = [];

  CATEGORY_DISPLAY_ORDER.forEach((cat) => {
    const list = categoryMap[cat] || [];
    const meta = CATEGORY_METADATA[cat] || CATEGORY_METADATA['Uncategorized'];

    let opening = 0;
    let reappr = 0;
    let receipts = 0;
    let payments = 0;
    let balance = 0;
    let latestActivity = '2026-08-01T00:00:00.000Z';

    list.forEach((item) => {
      opening += item.opening;
      reappr += item.reappr;
      receipts += item.receipts;
      payments += item.payments;
      balance += item.balance;
      if (new Date(item.lastActivity) > new Date(latestActivity)) {
        latestActivity = item.lastActivity;
      }
    });

    const totalAllocated = opening + reappr + receipts;
    const burnRate = totalAllocated > 0 ? payments / totalAllocated : 0;

    categories.push({
      category: cat,
      title: meta.title,
      shortName: meta.shortName,
      headCount: list.length,
      opening,
      reappr,
      receipts,
      payments,
      balance,
      burnRate,
      latestActivity: list.length > 0 ? latestActivity : new Date().toISOString(),
      themeColor: meta.theme,
      isMemo: cat === 'AAA',
    });
  });

  const nonAaaCategories = categories.filter((c) => c.category !== 'AAA');
  let gtOpening = 0;
  let gtReappr = 0;
  let gtReceipts = 0;
  let gtPayments = 0;
  let gtBalance = 0;
  let gtLatestActivity = '2026-08-01T00:00:00.000Z';
  let gtHeads = 0;

  nonAaaCategories.forEach((cat) => {
    gtOpening += cat.opening;
    gtReappr += cat.reappr;
    gtReceipts += cat.receipts;
    gtPayments += cat.payments;
    gtBalance += cat.balance;
    gtHeads += cat.headCount;
    if (new Date(cat.latestActivity) > new Date(gtLatestActivity)) {
      gtLatestActivity = cat.latestActivity;
    }
  });

  const gtAllocated = gtOpening + gtReappr + gtReceipts;
  const gtBurnRate = gtAllocated > 0 ? gtPayments / gtAllocated : 0;

  const grandTotal: GrandTotalSummary = {
    opening: gtOpening,
    reappr: gtReappr,
    receipts: gtReceipts,
    payments: gtPayments,
    balance: gtBalance,
    burnRate: gtBurnRate,
    latestActivity: gtLatestActivity,
    totalHeads: gtHeads,
  };

  const aaaMemo = categories.find((c) => c.category === 'AAA') || categories[0];

  return { categories, grandTotal, aaaMemo };
}


// The Dashboard sheet has ONE row per head code and combines NS + AAA
// payments for EVERY Non-Salary head, not only the utilities (the earlier
// three-head scope leaked AAA into the other heads, proven 2026-12-14).
// Audit rule: subtract the CURRENT exact AAA voucher gross per code on
// every sync — never a fixed historical amount (stale fixed sums leaked
// later AAA vouchers into NS, proven 2026-12-13).
export const NS_AAA_UTILITY_CODES = ['A03202', 'A03302', 'A03303'] as const;
const EXACT_AAA_BANKS = new Set(['AA', 'AAA', 'PAYMENT OF AAA FOR 2026-2027']);
const EXACT_NS_BANKS = new Set(['NS', 'NON SALARY', 'NON-SALARY', 'PAYMENT OF NON SALARY EXPENDITURES FOR 2026-2027']);
type SeparationVoucher = {
  bankAccount?: string; accountHead?: string; billAmountGross?: number;
  timestamp?: string; chequeDate?: string; billDate?: string; entryStatus?: string;
};
// Exact code token only: the code itself or code + "-...", Placement always
// excluded (PLACEMENT- prefix, a complete "-P" token; initial-style codes
// like A03807P never match). A03907-PUBLICITY / A03807-POL still count.
function exactSeparationCode(head: string | undefined, codes: string[]): string | null {
  const h = (head || '').replace(/[\u2013\u2014]/g, '-').replace(/\s*-\s*/g, '-').trim().toUpperCase();
  if (h.startsWith('PLACEMENT-')) return null;
  const code = [...codes].sort((a, b) => b.length - a.length).find((c) => h === c || h.startsWith(`${c}-`));
  if (!code || /^-P(?:-|$|\s)/.test(h.slice(code.length))) return null;
  return code;
}
/** Per-code exact AAA gross (integer paisa cents) and voucher count, plus
 *  the latest exact NS voucher activity. The combined sheet timestamp is
 *  never trusted for a Non-Salary head that has AAA vouchers. */
export function nsAaaVoucherSeparation(vouchers: SeparationVoucher[], codes: string[]): {
  aaaGross: Record<string, number>; aaaCounts: Record<string, number>; nsActivity: Record<string, string>;
  cancelledAaaCounts: Record<string, number>;
} {
  const unique = [...new Set(codes)];
  const cents: Record<string, number> = {}, aaaCounts: Record<string, number> = {}, cancelledAaaCounts: Record<string, number> = {};
  const nsActivity: Record<string, string> = {}, activityMs: Record<string, number> = {};
  for (const c of unique) { cents[c] = 0; aaaCounts[c] = 0; cancelledAaaCounts[c] = 0; }
  for (const v of vouchers) {
    const bank = (v.bankAccount || '').trim().toUpperCase().replace(/\s+/g, ' ');
    const isAaa = EXACT_AAA_BANKS.has(bank);
    if (!isAaa && !EXACT_NS_BANKS.has(bank)) continue;
    const code = exactSeparationCode(v.accountHead, unique);
    if (!code) continue;
    // CANCELLED spends nothing: never in the AAA gross/count subtracted
    // from the combined sheet, never NS activity. The cancelled AAA
    // count is kept only so a combined sheet timestamp that may be the
    // cancelled voucher is not trusted as NS activity. (If the sheet
    // formula itself still sums the retained row, NS would rise by
    // exactly that gross — the formula gate before the first
    // cancellation exists for this; no compensating subtraction here.)
    if (isCancelledVoucher(v)) { if (isAaa) cancelledAaaCounts[code]++; continue; }
    if (isAaa) {
      aaaCounts[code]++;
      if (Number.isFinite(v.billAmountGross)) cents[code] += Math.round((v.billAmountGross || 0) * 100);
    } else {
      // Same field precedence as the AAA overwrite below; first parseable.
      for (const raw of [v.timestamp, v.chequeDate, v.billDate]) {
        const ms = raw ? new Date(raw).getTime() : NaN;
        if (isNaN(ms)) continue;
        if (ms > (activityMs[code] || 0)) { activityMs[code] = ms; nsActivity[code] = new Date(ms).toISOString(); }
        break;
      }
    }
  }
  return { aaaGross: Object.fromEntries(Object.entries(cents).map(([k, v]) => [k, v / 100])), aaaCounts, nsActivity, cancelledAaaCounts };
}
export function aaaUtilityVoucherTotals(vouchers: SeparationVoucher[]): Record<string, number> {
  return nsAaaVoucherSeparation(vouchers, [...NS_AAA_UTILITY_CODES]).aaaGross;
}
/** Pure NS payments in integer paisa cents, or null when AAA exceeds the
 *  sheet (mismatch — never floored away). */
export function pureNsPayments(sheetCombined: number, aaaGross: number): number | null {
  const ns = Math.round(sheetCombined * 100) - Math.round(aaaGross * 100);
  return ns < 0 ? null : ns / 100;
}
export function nsUtilityPayments(sheetCombined: number, aaaGross: number): number | null {
  return pureNsPayments(sheetCombined, aaaGross);
}

// The Dashboard sheet's rows, fetched on their own so a cycle can
// start them beside the rest of the core instead of after it (load
// fix). Build B: the authenticated private readSources route; the
// shadow-proven adapter hands syncDirectFromGoogleSheet exactly the
// gviz-shaped rows the public feed produced, applied after vouchers,
// openings and budgets in the exact old order, with its existing loud
// guards (vouchers not live, AAA exceeding the sheet) keeping
// last-good heads rather than showing a wrong figure. A private
// failure throws into that same guard path — never a silent public
// fallback for a switched source.
async function fetchDashboardRows(privateOptions: PrivateReadOptions): Promise<{ rows: any[]; fromMemo: boolean; readAt?: number }> {
  if (SOURCE_ROUTE.dashboard === 'private') {
    const result = await readPrivateSource('dashboard', privateOptions);
    if (!result.ok) throw new Error(result.discarded ? 'locked' : 'Dashboard sheet unavailable');
    const rows = adaptVisibleRows(result.source);
    if (!rows || !rows.length) {
      invalidatePrivateMemo('dashboard');
      throw new Error('No dashboard rows');
    }
    return { rows, fromMemo: result.fromMemo, readAt: result.readAt };
  }
  const gvizUrl =
    'https://docs.google.com/spreadsheets/d/1wU3zS6BSrCJuFqio8Az7sKkCcwuTOSeJ8GRW7FhCRls/gviz/tq?tqx=out:json';
  const res = await fetch(`${gvizUrl}&_t=${Date.now()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const match = text.match(/setResponse\((.*)\);/s);
  if (!match || !match[1]) throw new Error('Invalid dashboard response');
  const rows = JSON.parse(match[1])?.table?.rows;
  if (!Array.isArray(rows) || !rows.length) throw new Error('No dashboard rows');
  return { rows, fromMemo: false };
}

export async function syncDirectFromGoogleSheet(accounts: AccountHead[], prefetched?: Promise<{ rows: any[]; fromMemo: boolean; readAt?: number }>): Promise<{
  changed: number;
  spotlight: string | null;
  latestTransactionTs: string | null;
  success: boolean;
  rowCount: number;
}> {
  try {
    const { rows, readAt } = await (prefetched ?? fetchDashboardRows({}));

    const cleanNum = (val: any): number => {
      if (val === null || val === undefined) return 0;
      const s = String(val).replace(/,/g, '').trim();
      if (s === '-' || s === '') return 0;
      if (s.startsWith('(') && s.endsWith(')')) {
        const n = parseFloat(s.slice(1, -1));
        return isNaN(n) ? 0 : -n;
      }
      const n = parseFloat(s);
      return isNaN(n) ? 0 : n;
    };

    // Vouchers sync before the Dashboard in fetchDashboardPayload. Only a
    // live voucher feed may separate AAA from NS; otherwise EVERY
    // Non-Salary head keeps its last-good values under the loud Data
    // Health warning (without vouchers no head can be proven AAA-free).
    let separation: ReturnType<typeof nsAaaVoucherSeparation> | null = null;
    let liveVouchers: MasterVoucher[] | null = null; // proven-live feed only, same list as the separation
    let utilityProblem = '';
    const mismatchCodes: string[] = [];
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY_LIVE_VOUCHERS) || 'null');
      if (getDataHealth().find((x) => x.id === 'vouchers')?.state === 'live' && Array.isArray(parsed)) {
        liveVouchers = parsed;
        separation = nsAaaVoucherSeparation(parsed, accounts.filter((a) => a.category === 'Non Salary').map((a) => a.code));
      } else utilityProblem = 'NS heads kept at last good data — vouchers not live';
    } catch { utilityProblem = 'NS heads kept at last good data — vouchers unreadable'; }

    let detectedChanges = 0;
    let matchedRows = 0;
    let mostRecentChangedHead: string | null = null;
    let changedHeadMaxDate = 0;
    let extractedLatestTx: string | null = null;
    let maxTsMs = 0;
    let latestActivityHeadCode: string | null = null;

    for (const r of rows) {
      const c = r?.c;
      if (!c || c.length < 8) continue;
      const codeRaw = c[1]?.v;
      if (!codeRaw || typeof codeRaw !== 'string') continue;
      const code = codeRaw.trim();
      if (!VALID_ACCOUNT_CODES.has(code) || code.includes('SUBTOTAL') || code.includes('GRAND')) continue;

      const acc = accounts.find((a) => a.code === code);
      if (!acc) continue;
      matchedRows++;

      const headDesc = c[2]?.v ? String(c[2].v).trim() : '';
      if (headDesc && headDesc.length > code.length) {
        if (acc.category === 'Non Salary' && !headDesc.endsWith('-NS')) {
          acc.head = `${headDesc}-NS`;
        } else if (acc.category === 'AAA' && !headDesc.endsWith('-AAA')) {
          acc.head = `${headDesc}-AAA`;
        } else {
          acc.head = headDesc;
        }
      }

      // Preserve live opening balance from "Account Heads" tab if present
      let authoritativeOpening: number | undefined = undefined;
      try {
        const cachedRaw = localStorage.getItem(STORAGE_KEY_LIVE_HEAD_OPENINGS);
        if (cachedRaw) {
          const cachedMap = JSON.parse(cachedRaw);
          if (cachedMap && cachedMap[code] !== undefined) {
            authoritativeOpening = cachedMap[code];
          }
        }
      } catch {}
      const newOpening = authoritativeOpening !== undefined ? authoritativeOpening : cleanNum(c[3]?.v);
      const newReappr = cleanNum(c[4]?.v);
      // If category is Non Salary, receipts in sheet column 5 represent AAA budget allocations (ceiling), not cash deposits into BOP NS Bank A/C.
      // AAA allocation is tracked under the dedicated AAA category heads.
      const rawReceipts = cleanNum(c[5]?.v);
      const newReceipts = acc.category === 'Non Salary' ? 0 : rawReceipts;
      let newPayments = cleanNum(c[6]?.v);
      const aaaPresent = acc.category === 'Non Salary' && !!separation && (separation.aaaCounts[code] || 0) > 0;
      const cancelledAaaPresent = acc.category === 'Non Salary' && !!separation && (separation.cancelledAaaCounts[code] || 0) > 0;
      if (acc.category === 'Non Salary') {
        // Sheet column G combines NS + AAA for every Non-Salary head.
        // Display correction only: `rows` stays the raw sheet inputs.
        // No AAA voucher = the sheet figure stands exactly as before.
        const ns = !separation ? null : aaaPresent ? pureNsPayments(newPayments, separation.aaaGross[code] || 0) : newPayments;
        if (ns === null) {
          if (separation) {
            mismatchCodes.push(code);
            utilityProblem = `AAA vouchers exceed Dashboard sheet (${mismatchCodes.join(', ')}) — heads kept at last good data`;
          }
          continue; // preserve last-good head; never fixed, zero or floored
        }
        newPayments = ns;
      }
      const newBalance = acc.category === 'Non Salary'
        ? (newOpening + newReappr + newReceipts - newPayments)
        : cleanNum(c[7]?.v);
      const sheetActivity = c[9]?.f || c[9]?.v ? String(c[9]?.f || c[9]?.v).trim() : '';
      // The sheet timestamp is combined too: for a Non-Salary head with
      // AAA vouchers it may be an AAA payment, so NS activity comes from
      // the latest exact NS voucher, or the last-good activity is kept
      // when there is none. No AAA voucher = the sheet timestamp is NS.
      // A cancelled AAA voucher makes the combined timestamp just as
      // untrustworthy as an active one: it may be the unpaid voucher.
      const rawActivity = (aaaPresent || cancelledAaaPresent) ? (separation!.nsActivity[code] || '') : sheetActivity;
      const targetHeadCodeForActivity = acc.code;

      if (rawActivity && rawActivity !== '-') {
        const d = new Date(rawActivity).getTime();
        if (!isNaN(d) && d > maxTsMs) {
          maxTsMs = d;
          extractedLatestTx = rawActivity;
          latestActivityHeadCode = targetHeadCodeForActivity;
        }
      }

      const isNumChanged =
        Math.abs(acc.opening - newOpening) > 0.001 ||
        Math.abs(acc.reappr - newReappr) > 0.001 ||
        Math.abs(acc.receipts - newReceipts) > 0.001 ||
        Math.abs(acc.payments - newPayments) > 0.001 ||
        Math.abs(acc.balance - newBalance) > 0.001;

      if (isNumChanged) {
        detectedChanges++;
        const d = rawActivity ? new Date(rawActivity).getTime() : 0;
        if (!isNaN(d) && d >= changedHeadMaxDate) {
          changedHeadMaxDate = d;
          mostRecentChangedHead = targetHeadCodeForActivity;
        } else if (!mostRecentChangedHead) {
          mostRecentChangedHead = targetHeadCodeForActivity;
        }
        acc.opening = newOpening;
        acc.reappr = newReappr;
        acc.receipts = newReceipts;
        acc.payments = newPayments;
        acc.balance = newBalance;
        const totalAlloc = newOpening + newReappr + newReceipts;
        acc.burnRate = totalAlloc > 0 ? newPayments / totalAlloc : 0;
        if (rawActivity) {
          acc.lastActivity = rawActivity;
        }
        acc.hash = calculateHash(acc);
      } else if (rawActivity && rawActivity !== '-') {
        acc.lastActivity = rawActivity;
      }
      // No active NS activity to derive and a cancelled AAA voucher on
      // the head: clear, never keep the cancelled voucher's cached date.
      if (cancelledAaaPresent && !rawActivity) acc.lastActivity = '';

      // Unchanged AAA routing for the two utility heads: their combined
      // sheet timestamp still reaches the AAA twin (the AAA overwrite
      // below then applies its own voucher dates as before). The NS head
      // itself is never given that timestamp or a fixed date.
      if (aaaPresent && (code === 'A03302' || code === 'A03202') && sheetActivity && sheetActivity !== '-') {
        const targetAaaAcc = accounts.find((a) => a.code === `${code}-AA`);
        if (targetAaaAcc) targetAaaAcc.lastActivity = sheetActivity;
      }
    }

    // Concurrently synchronize AAA heads from the dedicated AAA budget ceiling schedule and active vouchers
    try {
      const aaaRows = getAaaHeadBudgetRows();
      let currentVouchers: MasterVoucher[] = INITIAL_MASTER_VOUCHERS;
      if (liveVouchers) currentVouchers = liveVouchers;
      else try {
        const liveV = localStorage.getItem(STORAGE_KEY_LIVE_VOUCHERS);
        if (liveV) {
          const parsed = JSON.parse(liveV);
          if (Array.isArray(parsed) && parsed.length > 0) currentVouchers = parsed;
        }
      } catch {}
      const cancelledAaaHeads = currentVouchers
        .filter((v) => isAaaBankAccount(v.bankAccount) && isCancelledVoucher(v))
        .map((v) => (v.accountHead || '').replace(/-NS$|-AAA$/i, '').trim().toUpperCase());

      // Calculate head-wise expenditures from active AAA vouchers
      const aaaVoucherExpenses: Record<string, { total: number; latestDate: string }> = {};
      nonCancelledVouchers(currentVouchers)
        .filter((v) => isAaaBankAccount(v.bankAccount))
        .forEach((v) => {
          const norm = (v.accountHead || '').replace(/-NS$|-AAA$/i, '').trim().toUpperCase();
          if (!aaaVoucherExpenses[norm]) {
            aaaVoucherExpenses[norm] = { total: 0, latestDate: '' };
          }
          aaaVoucherExpenses[norm].total += (v.billAmountGross || v.chequeAmountNet || 0);
          const vDate = v.timestamp || v.chequeDate || v.billDate || '';
          if (vDate && (!aaaVoucherExpenses[norm].latestDate || new Date(vDate) > new Date(aaaVoucherExpenses[norm].latestDate))) {
            aaaVoucherExpenses[norm].latestDate = vDate;
          }
        });

      accounts.forEach((acc) => {
        if (acc.category === 'AAA') {
          const baseCode = acc.code.replace(/-AA$|-AAA$/i, '');
          const matched = aaaRows.find(
            (r) => r.code.toUpperCase() === baseCode.toUpperCase()
          );
          if (matched && matched.receipts > 0) {
            acc.receipts = matched.receipts;
          }

          // Match head expense from AAA vouchers
          const normHead = (acc.head || '').replace(/-NS$|-AAA$/i, '').trim().toUpperCase();
          const baseNorm = baseCode.toUpperCase();
          const expenseInfo = Object.entries(aaaVoucherExpenses).find(
            ([k]) => k.startsWith(baseNorm) || k === normHead
          )?.[1];
          if (expenseInfo) {
            acc.payments = expenseInfo.total;
            if (!expenseInfo.latestDate && cancelledAaaHeads.some((k) => k.startsWith(baseNorm) || k === normHead)) acc.lastActivity = '';
            if (expenseInfo.latestDate) {
              const dt = new Date(expenseInfo.latestDate).getTime();
              if (!isNaN(dt)) {
                acc.lastActivity = new Date(dt).toISOString();
              } else {
                acc.lastActivity = expenseInfo.latestDate;
              }
            }
          } else if (liveVouchers) {
            // Proven-live feed and no active AAA voucher on this head:
            // payments are 0, never the old (possibly cancelled) figure
            // left standing. Seed/cache failure never zeroes anything.
            acc.payments = 0;
            if (cancelledAaaHeads.some((k) => k.startsWith(baseNorm) || k === normHead)) acc.lastActivity = '';
          }

          acc.balance = acc.opening + acc.reappr + acc.receipts - acc.payments;
          const totalAlloc = acc.opening + acc.reappr + acc.receipts;
          acc.burnRate = totalAlloc > 0 ? acc.payments / totalAlloc : 0;
          acc.hash = calculateHash(acc);
        }
      });
    } catch (err) {
      console.warn('Error synchronizing AAA head rows:', err);
    }

    // Identify the account head with the most recent financial activity timestamp
    let newestCode: string | null = null;
    let newestDate = 0;
    accounts.forEach((a) => {
      if (a.code && VALID_ACCOUNT_CODES.has(a.code) && !a.code.includes('SUBTOTAL') && !a.code.includes('GRAND')) {
        const d = new Date(a.lastActivity).getTime();
        if (!isNaN(d) && d > newestDate) {
          newestDate = d;
          newestCode = a.code;
        }
      }
    });

    // Active Spotlight prioritizes newly modified transactions; otherwise spotlights the head with the newest activity across the ledger
    let spotlightCode = (detectedChanges > 0 && mostRecentChangedHead && changedHeadMaxDate >= newestDate)
      ? mostRecentChangedHead
      : (newestCode || latestActivityHeadCode || mostRecentChangedHead);

    // Ensure Water Charges highlight points to AAA head (A03302-AA), since recent WASA payment belongs to AAA
    if (spotlightCode === 'A03302') {
      spotlightCode = 'A03302-AA';
    }

    if (spotlightCode) {
      localStorage.setItem(STORAGE_KEY_SPOTLIGHT, spotlightCode);
      mostRecentChangedHead = spotlightCode;
    }

    if (extractedLatestTx) {
      localStorage.setItem(STORAGE_KEY_LATEST_ACTIVITY_TS, extractedLatestTx);
    }

    if (!matchedRows) throw new Error('No recognised dashboard heads');
    if (utilityProblem) recordDataProblem('dashboard', { hasCache: true, rowCount: matchedRows, error: utilityProblem });
    // Memo hit or fresh: Data Health keeps the actual private read
    // time, even though fresh vouchers may have moved the separation
    // applied to these rows.
    else recordDataSuccess('dashboard', matchedRows, readAt);
    return { changed: detectedChanges, spotlight: mostRecentChangedHead, latestTransactionTs: extractedLatestTx, success: true, rowCount: matchedRows };
  } catch (err) {
    // Locked mid-read: the old session records and applies nothing.
    if ((err as Error)?.message !== 'locked')
      recordDataProblem('dashboard', { hasCache: hasCache(STORAGE_KEY_ACCOUNTS, 'gvtiw_live_accounts_v3'), seed: true, error: err });
    return { changed: 0, spotlight: null, latestTransactionTs: null, success: false, rowCount: 0 };
  }
}

// -------------------------------------------------------------
// UNIVERSAL API CALLS (With Seamless Client-Side Ledger)
// -------------------------------------------------------------

// Apply a live head-openings map and store it exactly as the dashboard
// cycle always has. One home for the cycle, the CashBook fetch and the
// post-save refresh, so the three can never drift apart.
function storeLiveHeadOpenings(accounts: AccountHead[], headOpeningMap: Record<string, number>): void {
  applyLiveOpeningBalancesToAccounts(accounts, headOpeningMap);
  saveAccountsStore(accounts);
  try {
    localStorage.setItem(STORAGE_KEY_LIVE_HEAD_OPENINGS, JSON.stringify(headOpeningMap));
    localStorage.setItem('gvtiw_live_accounts_v3', JSON.stringify(accounts));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('gvtiw_accounts_updated'));
    }
  } catch {}
}

/** App listens for this and runs one silent fresh cycle at once. */
export const FRESH_SYNC_EVENT = 'gvtiw_request_fresh_sync';

/**
 * Post-save refresh (Build B): called un-awaited after a confirmed
 * voucher/bank-charge save, amend, delete or cancellation, so the
 * success message is never blocked on a slow read. It asks App for
 * one background fresh cycle — heads, Dashboard, vouchers and
 * CashBooks in their parallel private groups, memo/cooldown/backend
 * cache bypassed — because every one of those figures moves with a
 * voucher. If that read fails, Data Health goes loudly stale and the
 * confirmed save with its optimistic local voucher is never erased;
 * there is no retry loop (the failure retry, next poll or Sync Now
 * recovers). The event keeps the payload state where it lives: App.
 */
export function refreshAfterSave(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(FRESH_SYNC_EVENT));
}

/**
 * Returning-browser first load: the last-good dashboard, built
 * synchronously from the caches the last successful cycle stored, so
 * the app renders instantly under a refreshing label instead of a
 * splash. Null on a new browser (no stored accounts, or no successful
 * dashboard load ever recorded), where the honest loading splash stays
 * and no seed figures are presented as data. Health itself is demoted
 * to stale until this session's first success (dataHealth), so this
 * payload can never claim to be live.
 */
export function getLastGoodDashboardPayload(): DashboardResponse | null {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_ACCOUNTS);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed)
      || parsed.filter((a: any) => a && a.code && VALID_ACCOUNT_CODES.has(a.code)).length !== INITIAL_ACCOUNTS.length) return null;
    if (!getDataHealth().find((x) => x.id === 'dashboard')?.lastSuccessAt) return null;
  } catch { return null; }
  const accounts = getAccountsStore();
  const { categories, grandTotal, aaaMemo } = computeAggregations(accounts);
  return {
    instituteName: INSTITUTE_NAME,
    reportTitle: REPORT_TITLE,
    financialYear: FINANCIAL_YEAR,
    developerWatermark: DEV_WATERMARK,
    version: SCRIPT_VERSION,
    systemStatus: 'Some Data Not Live',
    autoSyncMinutes: 1,
    lastSyncedAt: overallDataHealth().lastSuccessAt || getDataHealth().find((x) => x.id === 'dashboard')?.lastSuccessAt || '',
    latestFinancialActivityTs: localStorage.getItem(STORAGE_KEY_LATEST_ACTIVITY_TS) || '30-Aug-2026 11:31 am',
    latestChangedCode: localStorage.getItem(STORAGE_KEY_SPOTLIGHT) || 'A03201',
    sourceSheetUrl: SOURCE_SHEET_URL,
    webAppUrl: WEB_APP_URL,
    syncSource: 'Institutional Baseline',
    accounts,
    categories,
    grandTotal,
    aaaMemo,
    recentAudits: getAuditsStore().slice(0, 15),
    recentVouchers: getVouchersStore().slice(0, 20),
  };
}

// The three switched head sources: one grouped private POST.
const HEAD_SOURCE_IDS = ['head-openings', 'ns-heads', 'aaa-heads'] as const;

// One dashboard cycle, exactly as Build A ran it, with two timing
// options for the load fix below: skipHeads paints from the core
// plus whatever head caches already exist, without asking the
// private heads at all; clearHeadsRefreshing ends the refreshing
// demotion once the landed heads have been applied here, before the
// payload's own status is computed. No figure, parser or apply order
// differs between the phases.
async function fetchDashboardCycle(cycle: {
  privateOptions: PrivateReadOptions;
  skipHeads?: boolean;
  clearHeadsRefreshing?: boolean;
}): Promise<DashboardResponse> {
  // Client-side autonomous ledger execution. The Dashboard private
  // read starts now, in parallel with the other workbook groups; it
  // is still applied last. (The dead /api/dashboard lead call is
  // removed: no silent second route can ever answer.)
  const dashboardRows = fetchDashboardRows(cycle.privateOptions);
  dashboardRows.catch(() => {}); // the rejection is handled where it is awaited
  const accounts = getAccountsStore();
  const vouchers = getVouchersStore();
  const audits = getAuditsStore();
  let spotlight = localStorage.getItem(STORAGE_KEY_SPOTLIGHT) || 'A03201';
  if (spotlight === 'A03302') {
    spotlight = 'A03302-AA';
    localStorage.setItem(STORAGE_KEY_SPOTLIGHT, 'A03302-AA');
  }

  // Ensure Water Charges-NS does not keep the AAA WASA payment timestamp from browser cache
  const nsWater = accounts.find((a) => a.code === 'A03302');
  if (nsWater && new Date(nsWater.lastActivity).getTime() > new Date('2026-08-30').getTime()) {
    nsWater.lastActivity = '2026-08-28T22:05:00.000Z';
  }
  const aaaWater = accounts.find((a) => a.code === 'A03302-AA');
  if (aaaWater && (!aaaWater.lastActivity || new Date(aaaWater.lastActivity).getTime() < new Date('2026-09-09').getTime())) {
    aaaWater.lastActivity = '2026-09-09T16:35:00.000Z';
  }

  // PART 2 & PART 1: Concurrently fetch live head-wise opening balances and bank cashbook data.
  // A fresh cycle (first load, Sync Now) shares one cycle id, so every
  // caller in it — openings is asked for twice — uses the one fresh
  // group read. The load fix's first phase skips the heads entirely
  // (the duplicate openings ask inside the CashBook fetch included);
  // its follow-up runs this same cycle whole, hitting the memo.
  const privateOptions = cycle.privateOptions;
  let headOpeningMap: Record<string, number> = {};
  try {
    const [liveHeadOpenings] = await Promise.all([
      cycle.skipHeads ? Promise.resolve({} as Record<string, number>) : fetchLiveHeadWiseOpeningBalances(privateOptions),
      fetchLiveCashBookFromGoogleSheet(privateOptions, { skipHeadOpenings: cycle.skipHeads }).catch((err) => {
        console.warn('Live voucher & cashbook sheet sync in fetchDashboardPayload:', err);
        return null;
      }),
      cycle.skipHeads ? Promise.resolve(null) : syncLiveNsAndAaaHeadBudgets(privateOptions).catch((err) => {
        console.warn('Live NS and AAA head budget sync in fetchDashboardPayload:', err);
        return null;
      }),
    ]);
    headOpeningMap = liveHeadOpenings;
  } catch (err) {
    console.warn('Error fetching live opening balances in fetchDashboardPayload:', err);
  }

  // Apply live head-wise opening balances to accounts and storage
  if (headOpeningMap && Object.keys(headOpeningMap).length > 0) {
    storeLiveHeadOpenings(accounts, headOpeningMap);
  }

  // Live Sheet Sync
  const syncResult = await syncDirectFromGoogleSheet(accounts, dashboardRows);
  if (syncResult.spotlight) {
    spotlight = syncResult.spotlight === 'A03302' ? 'A03302-AA' : syncResult.spotlight;
    localStorage.setItem(STORAGE_KEY_SPOTLIGHT, spotlight);
  }

  // Re-affirm live head-wise opening balances from Account Heads tab remain authoritative
  if (headOpeningMap && Object.keys(headOpeningMap).length > 0) {
    applyLiveOpeningBalancesToAccounts(accounts, headOpeningMap);
  }
  if (syncResult.success || Object.keys(headOpeningMap).length) saveAccountsStore(accounts);
  // The landed heads are applied now (or their failure is recorded):
  // end the refreshing demotion before this payload claims any status.
  if (cycle.clearHeadsRefreshing) clearDataRefreshing([...HEAD_SOURCE_IDS]);

  let liveMasterVouchers: MasterVoucher[] = [];
  try {
    const rawV = localStorage.getItem(STORAGE_KEY_LIVE_VOUCHERS);
    if (rawV) liveMasterVouchers = JSON.parse(rawV);
  } catch {}

  const { categories, grandTotal, aaaMemo } = computeAggregations(accounts);

  // Preserve real financial activity timestamp from Google Sheet (e.g. 30-Aug-2026 11:31 am)
  const storedActivityTs = localStorage.getItem(STORAGE_KEY_LATEST_ACTIVITY_TS);
  const latestFinancialActivityTs =
    syncResult.latestTransactionTs ||
    storedActivityTs ||
    '30-Aug-2026 11:31 am';

  return {
    instituteName: INSTITUTE_NAME,
    reportTitle: REPORT_TITLE,
    financialYear: FINANCIAL_YEAR,
    developerWatermark: DEV_WATERMARK,
    version: SCRIPT_VERSION,
    systemStatus: overallDataHealth().state === 'live' ? 'Live & Connected' : overallDataHealth().state === 'failed' ? 'Data Problem' : 'Some Data Not Live',
    autoSyncMinutes: 1,
    lastSyncedAt: overallDataHealth().lastSuccessAt || '',
    latestFinancialActivityTs, // authentic sheet transaction time
    latestChangedCode: spotlight,
    sourceSheetUrl: SOURCE_SHEET_URL,
    webAppUrl: WEB_APP_URL,
    syncSource: overallDataHealth().state === 'live' ? 'Google Sheet Live' : 'Institutional Baseline',
    accounts,
    categories,
    grandTotal,
    aaaMemo,
    recentAudits: audits.slice(0, 15),
    recentVouchers: vouchers.slice(0, 20),
  };
}

/**
 * Load fix (timing only, after Build A): a dashboard cycle used to
 * await the fresh private heads POST before anything could paint —
 * splash on a browser with no last-good, a long refreshing label
 * otherwise — and the Dashboard sheet only started after all of it.
 *
 * Now, when the caller can paint twice: the one grouped heads POST
 * starts in the background, the first phase paints from the core
 * and Dashboard plus the head caches already on the browser
 * (last-good, or the Dashboard sheet's own openings on a new browser)
 * without awaiting or re-asking the heads, and the moment the heads
 * settle one automatic follow-up runs the whole existing cycle again
 * with the same private options — memo, failure cycle or cooldown
 * answers the heads, so there is never a second POST — and its exact
 * payload is what this returns. The caller therefore stays in flight
 * (Syncing shown, polls held) until the heads are applied, and the
 * heads cannot claim live in between (dataHealth refreshing demotion,
 * so the first paint is honestly stale/seed, never Connected & Live).
 *
 * A routine cycle whose heads memo is still valid, a caller that
 * cannot paint twice, no session PIN, or heads routed public all keep
 * the single existing cycle. Lock or relogin mid-cycle paints and
 * fetches nothing further. A failed heads read still gets its
 * follow-up, so any source that did land is applied and the recorded
 * problem stays loud; last-good heads are never erased.
 */
export async function fetchDashboardPayload(options: {
  fresh?: boolean;
  // Routine cycles: cap private memo reuse (the 3-minute poll passes
  // 60 s so its tick re-reads; duplicate callers inside the cycle
  // still share the one group POST).
  maxAgeMs?: number;
  onFirstPaint?: (payload: DashboardResponse) => void;
} = {}): Promise<DashboardResponse> {
  const privateOptions: PrivateReadOptions = options.fresh
    ? { fresh: true, cycleId: newPrivateCycleId() }
    : { maxAgeMs: options.maxAgeMs };
  const pin = getSessionPin();
  if (!options.onFirstPaint || !pin
    || HEAD_SOURCE_IDS.some((id) => SOURCE_ROUTE[id] !== 'private')
    || (!options.fresh && HEAD_SOURCE_IDS.every((id) => peekPrivateMemo(id)))) {
    return fetchDashboardCycle({ privateOptions });
  }
  markDataRefreshing([...HEAD_SOURCE_IDS]);
  const heads = Promise.all([
    fetchLiveHeadWiseOpeningBalances(privateOptions).catch(() => ({} as Record<string, number>)),
    syncLiveNsAndAaaHeadBudgets(privateOptions).catch(() => null),
  ]);
  try {
    const first = await fetchDashboardCycle({ privateOptions, skipHeads: true });
    if (getSessionPin() === pin) options.onFirstPaint(first);
    await heads;
    if (getSessionPin() !== pin) return first; // locked mid-cycle: the caller drops it
    return await fetchDashboardCycle({ privateOptions, clearHeadsRefreshing: true });
  } finally {
    clearDataRefreshing([...HEAD_SOURCE_IDS]);
  }
}

export async function submitVoucher(payload: {
  headCode: string;
  type: 'Payment' | 'Receipt' | 'Reappropriation' | 'Adjustment';
  amount: number;
  payeeOrSource: string;
  description: string;
  operator: string;
}): Promise<void> {
  try {
    const res = await fetch('/api/vouchers/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) return;
  } catch {
    // client fallback
  }

  const accounts = getAccountsStore();
  const vouchers = getVouchersStore();
  const audits = getAuditsStore();

  const acc = accounts.find((a) => a.code === payload.headCode);
  if (!acc) throw new Error('Account head not found.');

  const prevBalance = acc.balance;
  const now = new Date().toISOString();

  if (payload.type === 'Payment') acc.payments += payload.amount;
  else if (payload.type === 'Receipt') acc.receipts += payload.amount;
  else if (payload.type === 'Reappropriation') acc.reappr += payload.amount;
  else if (payload.type === 'Adjustment') acc.opening += payload.amount;

  acc.lastActivity = now;
  acc.balance = acc.opening + acc.reappr + acc.receipts - acc.payments;
  const totalAlloc = acc.opening + acc.reappr + acc.receipts;
  acc.burnRate = totalAlloc > 0 ? acc.payments / totalAlloc : 0;
  acc.hash = calculateHash(acc);

  const voucherId = `VR-${new Date().getFullYear()}/${String(vouchers.length + 100).padStart(3, '0')}`;
  const newVoucher: VoucherTransaction = {
    id: `V-${Date.now()}`,
    voucherNo: voucherId,
    headCode: acc.code,
    headTitle: acc.head,
    category: acc.category,
    type: payload.type,
    amount: payload.amount,
    payeeOrSource: payload.payeeOrSource || 'Direct Payee',
    description: payload.description || `Transaction recorded under ${acc.code}`,
    date: new Date().toISOString().split('T')[0],
    timestamp: now,
    operator: payload.operator || 'Accounts Officer (MKZ)',
  };
  vouchers.unshift(newVoucher);

  const auditEntry: AuditLogEntry = {
    id: `AUD-${Date.now()}`,
    headCode: acc.code,
    headTitle: acc.head,
    action: 'VOUCHER_ADDED',
    deltaAmount: payload.amount,
    previousBalance: prevBalance,
    newBalance: acc.balance,
    timestamp: now,
    details: `Voucher ${voucherId} registered: ${payload.type} of Rs. ${payload.amount.toLocaleString()}. Spotlight moved to ${acc.code}.`,
  };
  audits.unshift(auditEntry);

  localStorage.setItem(STORAGE_KEY_SPOTLIGHT, acc.code);
  localStorage.setItem(STORAGE_KEY_LATEST_ACTIVITY_TS, now);
  saveAccountsStore(accounts);
  saveVouchersStore(vouchers);
  saveAuditsStore(audits);
}

export async function submitAccountEdit(code: string, payload: {
  head: string;
  opening: number;
  reappr: number;
  receipts: number;
  payments: number;
}): Promise<void> {
  try {
    const res = await fetch(`/api/accounts/${code}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) return;
  } catch {
    // client fallback
  }

  const accounts = getAccountsStore();
  const audits = getAuditsStore();
  const acc = accounts.find((a) => a.code === code);
  if (!acc) throw new Error('Account head not found.');

  const prevBalance = acc.balance;
  const now = new Date().toISOString();

  acc.head = payload.head;
  acc.opening = payload.opening;
  acc.reappr = payload.reappr;
  acc.receipts = payload.receipts;
  acc.payments = payload.payments;
  acc.balance = acc.opening + acc.reappr + acc.receipts - acc.payments;
  const totalAlloc = acc.opening + acc.reappr + acc.receipts;
  acc.burnRate = totalAlloc > 0 ? acc.payments / totalAlloc : 0;
  acc.lastActivity = now;
  acc.hash = calculateHash(acc);

  audits.unshift({
    id: `AUD-${Date.now()}`,
    headCode: acc.code,
    headTitle: acc.head,
    action: 'AMOUNT_EDITED',
    deltaAmount: Math.abs(acc.balance - prevBalance),
    previousBalance: prevBalance,
    newBalance: acc.balance,
    timestamp: now,
    details: `Head-level parameters updated for ${acc.code}. New balance: Rs. ${acc.balance.toLocaleString()}.`,
  });

  localStorage.setItem(STORAGE_KEY_SPOTLIGHT, acc.code);
  localStorage.setItem(STORAGE_KEY_LATEST_ACTIVITY_TS, now);
  saveAccountsStore(accounts);
  saveAuditsStore(audits);
}

export async function simulateReappr(fromCode: string, toCode: string, amount: number) {
  try {
    const res = await fetch('/api/reappropriation/simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromHeadCode: fromCode, toHeadCode: toCode, amount }),
    });
    if (res.ok) return await res.json();
  } catch {
    // client fallback
  }

  const accounts = getAccountsStore();
  const fromAcc = accounts.find((a) => a.code === fromCode);
  const toAcc = accounts.find((a) => a.code === toCode);
  if (!fromAcc || !toAcc) throw new Error('One or both account heads not found.');

  if (fromAcc.balance < amount) {
    throw new Error(`Insufficient funds in source ${fromAcc.code}. Available: Rs. ${fromAcc.balance.toLocaleString()}`);
  }

  const pFromReappr = fromAcc.reappr - amount;
  const pFromAlloc = fromAcc.opening + pFromReappr + fromAcc.receipts;
  const pFromBal = pFromAlloc - fromAcc.payments;
  const pFromBurn = pFromAlloc > 0 ? fromAcc.payments / pFromAlloc : 0;

  const pToReappr = toAcc.reappr + amount;
  const pToAlloc = toAcc.opening + pToReappr + toAcc.receipts;
  const pToBal = pToAlloc - toAcc.payments;
  const pToBurn = pToAlloc > 0 ? toAcc.payments / pToAlloc : 0;

  return {
    valid: true,
    amount,
    from: {
      code: fromAcc.code,
      head: fromAcc.head,
      currentBalance: fromAcc.balance,
      projectedBalance: pFromBal,
      currentBurnRate: fromAcc.burnRate,
      projectedBurnRate: pFromBurn,
    },
    to: {
      code: toAcc.code,
      head: toAcc.head,
      currentBalance: toAcc.balance,
      projectedBalance: pToBal,
      currentBurnRate: toAcc.burnRate,
      projectedBurnRate: pToBurn,
    },
  };
}

export async function executeReappr(fromCode: string, toCode: string, amount: number, reason: string) {
  try {
    const res = await fetch('/api/reappropriation/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromHeadCode: fromCode, toHeadCode: toCode, amount, reason }),
    });
    if (res.ok) return await res.json();
  } catch {
    // client fallback
  }

  const accounts = getAccountsStore();
  const audits = getAuditsStore();
  const fromAcc = accounts.find((a) => a.code === fromCode);
  const toAcc = accounts.find((a) => a.code === toCode);
  if (!fromAcc || !toAcc) throw new Error('Account heads not found.');

  const now = new Date().toISOString();
  fromAcc.reappr -= amount;
  fromAcc.lastActivity = now;
  toAcc.reappr += amount;
  toAcc.lastActivity = now;

  [fromAcc, toAcc].forEach((acc) => {
    acc.balance = acc.opening + acc.reappr + acc.receipts - acc.payments;
    const tot = acc.opening + acc.reappr + acc.receipts;
    acc.burnRate = tot > 0 ? acc.payments / tot : 0;
    acc.hash = calculateHash(acc);
  });

  audits.unshift({
    id: `AUD-${Date.now()}-1`,
    headCode: toAcc.code,
    headTitle: toAcc.head,
    action: 'REAPPROPRIATION',
    deltaAmount: amount,
    previousBalance: toAcc.balance - amount,
    newBalance: toAcc.balance,
    timestamp: now,
    details: `Reappropriation received: +Rs. ${amount.toLocaleString()} from ${fromAcc.code}. Reason: ${reason}`,
  });

  audits.unshift({
    id: `AUD-${Date.now()}-2`,
    headCode: fromAcc.code,
    headTitle: fromAcc.head,
    action: 'REAPPROPRIATION',
    deltaAmount: -amount,
    previousBalance: fromAcc.balance + amount,
    newBalance: fromAcc.balance,
    timestamp: now,
    details: `Reappropriation debited: -Rs. ${amount.toLocaleString()} transferred to ${toAcc.code}.`,
  });

  localStorage.setItem(STORAGE_KEY_SPOTLIGHT, toAcc.code);
  localStorage.setItem(STORAGE_KEY_LATEST_ACTIVITY_TS, now);
  saveAccountsStore(accounts);
  saveAuditsStore(audits);
  return { success: true };
}

export async function fetchAiAnalysis(): Promise<AiInsightResponse> {
  try {
    const res = await fetch('/api/ai/analysis', { method: 'POST' });
    if (res.ok) return await res.json();
  } catch {
    // client fallback
  }

  return {
    overview: `GVTIW Samanabad Faisalabad (Institute: 33028) manages a consolidated net operational budget with high capital stability across 38 institutional heads. Salary and OPEX constitute the primary operating framework, alongside specialized vocational training portfolios (NAVTTC, CMSDI, Own Fund).`,
    keyFindings: [
      {
        type: 'critical',
        title: 'Bank Charges Over-Burn Alert',
        description: 'A03101 (Bank Charges) has exceeded budget with Rs. 2,784 payments against Rs. 1,407 opening balance, creating a negative balance of (Rs. 1,377) and burn rate of 197.9%. Reappropriation required.',
        affectedCategory: 'Non Salary',
      },
      {
        type: 'warning',
        title: 'Pupil Welfare & Short Course Utilization',
        description: 'A00000PF (Pupil Fund) has recorded Rs. 362,079 in payments (88.6% burn rate) with Rs. 46,509 remaining, while Short Courses have reached 63.9% burn rate (Rs. 160,847 payments).',
        affectedCategory: 'Own Fund',
      },
      {
        type: 'positive',
        title: 'AAA Assignment Account Segregation',
        description: 'Assan Assignment Account (AAA) holds Rs. 385,521 net balance (Receipts: Rs. 508,831 against Payments: Rs. 123,310) and is properly isolated as memo reconciliation to prevent duplication.',
        affectedCategory: 'AAA',
      },
      {
        type: 'info',
        title: 'NAVTTC Training Program Velocity',
        description: 'NAVTTC Cook course accounts (Training Material Rs. 260,037, Teacher Remuneration Rs. 131,625, Overheads Rs. 125,495) are executing actively with cumulative available balance of Rs. 709,909.',
        affectedCategory: 'NAVTTC',
      },
    ],
    burnRateAnomalies: [
      {
        headCode: 'A03101',
        headTitle: 'A03101-BANK CHARGES-NS',
        burnRate: 1.9787,
        riskLevel: 'High',
        suggestion: 'Process immediate budget reappropriation from surplus heads (e.g. A03933 Service Charges or A13201 Repair of Furniture) to clear deficit.',
      },
      {
        headCode: 'A00000PF',
        headTitle: 'A00000PF-PUPIL FUND',
        burnRate: 0.8862,
        riskLevel: 'High',
        suggestion: 'Replenish pupil fund through upcoming student session admissions or adjust non-essential student kit disbursements.',
      },
      {
        headCode: 'A00000NTOH',
        headTitle: 'A00000NTOH-NAVTTC COOK-OVERHEADS',
        burnRate: 0.6602,
        riskLevel: 'Medium',
        suggestion: 'Monitor ongoing overheads to ensure the remaining Rs. 64,580 covers concluding certification phase.',
      },
    ],
    recommendations: [
      'Rebalance deficit utility heads (Water Charges A03302: -Rs. 7,684, Gas Charges A03301: -Rs. 36,746) via internal Non-Salary reallocation.',
      'Submit quarterly verified expenditure statements to TEVTA Faisalabad Regional Office ahead of next grant disbursement.',
      'Ensure NAVTTC batch completion vouchers and trainee stipends are reconciled with national portal attendance records.',
    ],
  };
}


// =====================================================================
// LIVE GOOGLE SHEET SYNCHRONIZATION ENGINE (v3.5 Enterprise)
// Source: 1c_3lBJVl74jPl0F5Dg9A_Jpjs1oBc2poDkC5SgfEE-w (Vouchers Tab)
// Automatically updates CashBooks in real-time as new entries occur
// =====================================================================
import {
  BankAccountKey,
  CashBookAccountState,
  CashBookEntry,
  INITIAL_CASHBOOK_STATES,
} from '../data/cashBookData';

export const MASTER_SPREADSHEET_ID = '1c_3lBJVl74jPl0F5Dg9A_Jpjs1oBc2poDkC5SgfEE-w';
export const LIVE_VOUCHERS_GVIZ_URL = `https://docs.google.com/spreadsheets/d/${MASTER_SPREADSHEET_ID}/gviz/tq?tqx=out:json&sheet=Vouchers`;

export const CASHBOOK_SPREADSHEET_IDS: Record<BankAccountKey, string> = {
  NS: '1CJ-IW14fyHSIvux07kxn6HVomfNstYtbkNLPAaXvexY',
  PF: '1RrWoa4_J5H6zPCEByNbGukj16t9N7u9idR-GOoQbvJM',
  FC: '1X_d5VGRZs-P-XPsHPPsKiDZ13u52-aNiFRud9-o4GSM',
  SEC: '1uYF8OS5iiYa_BzDttAg4ldqFaguG6zicFvPLHr7rFe4',
  SC: '1m19Ofu_0C5fI01tv9mO2ojNeiE7zeDG3WwOWI4i1kdk',
  AA: '1N00W6ol2-sjjJFiV-ss-8w8m8oaKtJ5ULh6WWH5UyEA',
};

export interface LiveReceiptEntry {
  id: string;
  date: string;
  month: string;
  particulars: string;
  paidToBy: string;
  head: string;
  chq: string;
  amount: number;
}

export interface LiveCashBookFetchResult {
  receipts: Record<BankAccountKey, LiveReceiptEntry[]>;
  openingBalances: Record<BankAccountKey, number | null>;
  failedBanks: BankAccountKey[];
  rowCounts: Record<BankAccountKey, number>;
  // Actual private read time per bank (memo hits keep their original
  // read time), so Data Health last-good stays honest.
  readAts: Partial<Record<BankAccountKey, number>>;
}

export async function fetchLiveReceiptsFromCashBooks(privateOptions: PrivateReadOptions = {}): Promise<LiveCashBookFetchResult> {
  const receiptsResult: Record<BankAccountKey, LiveReceiptEntry[]> = {
    NS: [],
    PF: [],
    FC: [],
    SEC: [],
    SC: [],
    AA: [],
  };

  const openingBalancesResult: Record<BankAccountKey, number | null> = {
    NS: null,
    PF: null,
    FC: null,
    SEC: null,
    SC: null,
    AA: null,
  };

  const getMonthName = (dtStr: string): string => {
    const lower = (dtStr || '').toLowerCase();
    if (lower.includes('sep') || lower.includes('-09-') || lower.includes('/09/')) return 'September';
    if (lower.includes('aug') || lower.includes('-08-') || lower.includes('/08/')) return 'August';
    if (lower.includes('jul') || lower.includes('-07-') || lower.includes('/07/')) return 'July';
    if (lower.includes('oct')) return 'October';
    if (lower.includes('nov')) return 'November';
    if (lower.includes('dec')) return 'December';
    return 'July';
  };

  const getVal = (c: any[], idx: number): string => {
    if (!c || idx >= c.length || !c[idx]) return '';
    if (c[idx].f !== undefined && c[idx].f !== null) return String(c[idx].f).trim();
    if (c[idx].v !== undefined && c[idx].v !== null) return String(c[idx].v).trim();
    return '';
  };

  const getNum = (c: any[], idx: number): number => {
    if (!c || idx >= c.length || !c[idx]) return 0;
    const val = c[idx].v;
    const num = typeof val === 'number' ? val : parseFloat(String(val).replace(/,/g, '').trim());
    return isNaN(num) ? 0 : num;
  };

  const bankKeys = Object.keys(CASHBOOK_SPREADSHEET_IDS) as BankAccountKey[];
  const failedBanks: BankAccountKey[] = [];
  const readAts: Partial<Record<BankAccountKey, number>> = {};
  const rowCounts = {} as Record<BankAccountKey, number>;

  // One bank's rows + K3 opening, by its route. Build B: the private
  // readSources route, shadow-proven adapters (visible rows for the
  // receipt parser, K3 from sheet row 3 by metadata). A private
  // failure returns null into the same last-good handling below —
  // never a silent public fallback for a switched source.
  const fetchBankRows = async (key: BankAccountKey): Promise<{ rows: any[]; opening: number | null; rowCount: number; readAt?: number } | null> => {
    const sourceId = `cashbook-${key}` as const;
    if (SOURCE_ROUTE[sourceId] === 'private') {
      const result = await readPrivateSource(sourceId, privateOptions);
      if (!result.ok) return null;
      const rows = adaptVisibleRows(result.source);
      if (!rows) { invalidatePrivateMemo(sourceId); return null; }
      return {
        rows,
        opening: adaptCashbookOpening(result.source),
        rowCount: privateVisibleDataRowCount(result.source) ?? rows.length,
        readAt: result.readAt,
      };
    }
    const spreadsheetId = CASHBOOK_SPREADSHEET_IDS[key];
    const gvizUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:json&sheet=CASH%20BOOK%2026-27&_t=${Date.now()}`;
    let res: Response | null = null;
    try {
      res = await fetch(gvizUrl);
    } catch {
      await new Promise((r) => setTimeout(r, 400));
      try { res = await fetch(gvizUrl); } catch { res = null; }
    }
    if (!res || !res.ok) return null;
    const text = await res.text();
    const match = text.match(/setResponse\((.*)\);/s);
    if (!match || !match[1]) return null;
    const rows = JSON.parse(match[1])?.table?.rows;
    if (!Array.isArray(rows)) return null;
    // Opening Balance from cell K3: sheet row 3 is gviz rows[1], column K index 10.
    let opening: number | null = null;
    if (rows.length > 1 && rows[1]?.c && rows[1].c.length > 10) {
      const cellK3 = rows[1].c[10];
      if (cellK3 !== null && cellK3 !== undefined) {
        const rawVal = cellK3.v;
        if (rawVal !== null && rawVal !== undefined && rawVal !== '' && rawVal !== '-') {
          const parsedNum = typeof rawVal === 'number' ? rawVal : parseFloat(String(rawVal).replace(/,/g, '').trim());
          if (!isNaN(parsedNum)) opening = parsedNum;
        } else if (rawVal === '-' || rawVal === 0) opening = 0;
      }
    }
    if (opening === null) {
      for (let r = 0; r < Math.min(5, rows.length); r++) {
        const c = rows[r]?.c;
        if (!c || c.length <= 10) continue;
        const jVal = String(c[9]?.v || c[9]?.f || '').toLowerCase();
        if (jVal.includes('opening balance') && c[10]) {
          const v = c[10].v;
          if (typeof v === 'number') { opening = v; break; }
          const p = parseFloat(String(v || '').replace(/,/g, '').trim());
          if (!isNaN(p)) { opening = p; break; }
        }
      }
    }
    return { rows, opening, rowCount: rows.length };
  };

  await Promise.all(
    bankKeys.map(async (key) => {
      try {
        const got = await fetchBankRows(key);
        if (!got) {
          // Gracefully fallback to initial receipt entries if any; the
          // caller replaces a failed bank with its last-good state.
          receiptsResult[key] = (INITIAL_CASHBOOK_STATES[key]?.entries || [])
            .filter((e) => (e.receipts || 0) > 0)
            .map((e) => ({
              id: e.id, date: e.date, month: e.month, particulars: e.particulars,
              paidToBy: e.paidToBy, head: e.accountHead, chq: e.chequeNo, amount: e.receipts,
            }));
          openingBalancesResult[key] = null;
          failedBanks.push(key);
          return;
        }
        const rows = got.rows;
        openingBalancesResult[key] = got.opening;
        if (got.readAt) readAts[key] = got.readAt;

        const entries: LiveReceiptEntry[] = [];
        let receiptCounter = 1;

        for (let rIdx = 0; rIdx < rows.length; rIdx++) {
          const r = rows[rIdx];
          const c = r?.c || [];
          if (!c || c.length === 0) continue;

          const date = getVal(c, 1);
          const receipts = getNum(c, 8);
          const accountHead = getVal(c, 6);

          // Skip row if it doesn't have BOTH a non-empty date and receipts > 0
          if (!date || receipts <= 0) continue;

          const particulars = getVal(c, 4);
          const paidToBy = getVal(c, 5);
          const chequeNo = getVal(c, 7);
          const month = getMonthName(date);

          entries.push({
            id: `${key}-R${receiptCounter++}`,
            date,
            month,
            particulars,
            paidToBy,
            head: accountHead,
            chq: chequeNo,
            amount: receipts,
          });
        }

        receiptsResult[key] = entries;
        rowCounts[key] = got.rowCount;
      } catch {
        // If any GViz request fails or fails to parse, gracefully fall back to initial receipt entries
        const fallbackReceipts = (INITIAL_CASHBOOK_STATES[key]?.entries || [])
          .filter((e) => (e.receipts || 0) > 0)
          .map((e) => ({
            id: e.id,
            date: e.date,
            month: e.month,
            particulars: e.particulars,
            paidToBy: e.paidToBy,
            head: e.accountHead,
            chq: e.chequeNo,
            amount: e.receipts,
          }));
        receiptsResult[key] = fallbackReceipts;
        openingBalancesResult[key] = null;
        if (!failedBanks.includes(key)) failedBanks.push(key);
      }
    })
  );

  return { receipts: receiptsResult, openingBalances: openingBalancesResult, failedBanks, rowCounts, readAts };
}

export const STORAGE_KEY_LIVE_CASHBOOKS = 'gvtiw_live_cashbook_states_v3';
export const STORAGE_KEY_LIVE_VOUCHERS = 'gvtiw_live_vouchers_v3';
export const STORAGE_KEY_LIVE_SYNC_TS = 'gvtiw_live_cashbook_sync_ts_v3';

export async function fetchLiveCashBookFromGoogleSheet(privateOptions: PrivateReadOptions = {}, options: { skipHeadOpenings?: boolean; freshIfOlderThanMs?: number } = {}): Promise<{
  success: boolean;
  cashBookStates: Record<BankAccountKey, CashBookAccountState>;
  vouchers: MasterVoucher[];
  totalVouchers: number;
  message: string;
  syncTimestamp: string;
  partial?: boolean;
}> {
  // Screen-open fresh check: older than the caller's limit (or never
  // read this session) means a fresh private read; younger reuses the
  // memo. Explicit fresh always wins.
  if (!privateOptions.fresh && options.freshIfOlderThanMs !== undefined) {
    const age = privateMemoAgeMs('vouchers');
    if (age === null || age > options.freshIfOlderThanMs) privateOptions = { ...privateOptions, fresh: true };
  }
  let vouchersReadAt: number | undefined;
  // CashBook groups start beside the voucher read, not after it: the
  // cycle wall time is the slowest parallel group. If the voucher
  // feed fails, these reads are discarded unapplied (Phase 2 rule)
  // and the catch below records the problem over them.
  const receiptsPromise = fetchLiveReceiptsFromCashBooks(privateOptions);
  receiptsPromise.catch(() => {}); // handled where awaited
  try {
    // Build B: vouchers on the authenticated private route (guest
    // identifier column already blanked server-side; cheque text gviz
    // dropped is preserved and safeguarded downstream). A private
    // failure throws into the last-good catch below — never a silent
    // public fallback, and CashBooks are not fetched on a dead
    // voucher feed, exactly as Phase 2 behaved.
    let rows: any[];
    if (SOURCE_ROUTE.vouchers === 'private') {
      const result = await readPrivateSource('vouchers', privateOptions);
      if (!result.ok) throw new Error(result.discarded ? 'locked' : 'Voucher sheet unavailable');
      const adapted = adaptVisibleRows(result.source);
      if (!adapted) { invalidatePrivateMemo('vouchers'); throw new Error('Voucher sheet unavailable'); }
      rows = adapted;
      vouchersReadAt = result.readAt;
    } else {
      const res = await fetch(`${LIVE_VOUCHERS_GVIZ_URL}&_t=${Date.now()}`);
      if (!res.ok) throw new Error(`Google Sheets responded with HTTP ${res.status}`);
      const text = await res.text();
      const match = text.match(/setResponse\((.*)\);/s);
      if (!match || !match[1]) throw new Error('Invalid response structure from Google Sheets');
      rows = JSON.parse(match[1])?.table?.rows || [];
    }

    const getVal = (c: any[], idx: number): string => {
      if (!c || idx >= c.length || !c[idx]) return '';
      if (c[idx].f !== undefined && c[idx].f !== null) return String(c[idx].f);
      if (c[idx].v !== undefined && c[idx].v !== null) return String(c[idx].v);
      return '';
    };

    const getNum = (c: any[], idx: number): number => {
      if (!c || idx >= c.length || !c[idx]) return 0;
      const val = c[idx].v;
      const num = parseFloat(val);
      return isNaN(num) ? 0 : num;
    };

    const parsedVouchers: MasterVoucher[] = [];
    for (const r of rows) {
      const c = r?.c || [];
      if (!c || c.length < 2) continue;
      const sr = getVal(c, 0);
      if (!sr) continue;
      const srNum = parseInt(sr, 10);
      if (isNaN(srNum) || srNum <= 0) continue;

      parsedVouchers.push({
        srNo: srNum,
        payeeName: getVal(c, 1).trim(),
        ntnCnic: getVal(c, 2).trim(),
        billNo: getVal(c, 3).trim(),
        billDate: getVal(c, 4).trim(),
        chequeNoNet: getVal(c, 5).trim(),
        chequeDate: getVal(c, 6).trim(),
        chequeAmountNet: getNum(c, 7),
        accountHead: getVal(c, 8).trim(),
        gstAmount: getNum(c, 9),
        praAmount: getNum(c, 10),
        chequeNoPra: getVal(c, 11).trim(),
        incomeTaxAmount: getNum(c, 12),
        chequeNoIncomeTax: getVal(c, 13).trim(),
        billAmountGross: getNum(c, 14),
        description: getVal(c, 15).trim(),
        entryStatus: getVal(c, 16).trim(),
        timestamp: getVal(c, 17).trim(),
        bankAccount: getVal(c, 18).trim(),
        billAmtExclTax: getNum(c, 19),
        praTaxOnBill: getNum(c, 20),
        voucherNo: getVal(c, 21).trim(),
        preEntryBalance: getNum(c, 22),
      });
    }

    if (parsedVouchers.length === 0) {
      if (SOURCE_ROUTE.vouchers === 'private') invalidatePrivateMemo('vouchers');
      throw new Error('No voucher entries found in Google Sheet response.');
    }

    // Filter out locally deleted vouchers pending Google Sheet backend sync
    let deletedSerials = new Set<number>();
    try {
      const delRaw = localStorage.getItem('gvtiw_deleted_serials_v3');
      if (delRaw) {
        const arr = JSON.parse(delRaw);
        if (Array.isArray(arr)) arr.forEach((s: any) => deletedSerials.add(Number(s)));
      }
    } catch {}

    const activeVouchers = parsedVouchers.filter((v) => !deletedSerials.has(v.srNo));
    activeVouchers.sort((a, b) => a.srNo - b.srNo);

    // If Google Sheet has permanently removed deleted rows, prune our local deleted serials list
    if (deletedSerials.size > 0) {
      const sheetSrNos = new Set(parsedVouchers.map((v) => v.srNo));
      const remainingDeleted = Array.from(deletedSerials).filter((sr) => sheetSrNos.has(sr));
      try {
        localStorage.setItem('gvtiw_deleted_serials_v3', JSON.stringify(remainingDeleted));
      } catch {}
    }

    recordDataSuccess('vouchers', activeVouchers.length, vouchersReadAt);
    // Persist live synchronized vouchers to local cache and notify active UI modules
    try {
      localStorage.setItem(STORAGE_KEY_LIVE_VOUCHERS, JSON.stringify(activeVouchers));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('gvtiw_vouchers_updated'));
      }
    } catch {}

    const BANK_NAME_TO_KEY: Record<string, BankAccountKey> = {
      'Payment of Non Salary Expenditures For 2026-2027': 'NS',
      'Payment of Pupil Funds For 2026-2027': 'PF',
      'Payment of TEVTA Fee Collection For 2026-2027': 'FC',
      'Payment of Securities For 2026-2027': 'SEC',
      'Payment of Short Course For 2026-2027': 'SC',
      'Payment of AAA For 2026-2027': 'AA',
    };

    const newStates: Record<BankAccountKey, CashBookAccountState> = JSON.parse(
      JSON.stringify(INITIAL_CASHBOOK_STATES)
    );

    // 1. Fetch authentic receipts & live K3 opening balances from all 6 bank cashbook sheets
    const { receipts: liveReceiptsMap, openingBalances: liveOpeningBalances, failedBanks, rowCounts, readAts } =
      await receiptsPromise;

    // Cache of last successfully-synced states for fallback
    let lastSyncedStates: Record<BankAccountKey, CashBookAccountState> | null = null;
    try {
      const cached =
        localStorage.getItem(STORAGE_KEY_LIVE_CASHBOOKS) ||
        localStorage.getItem('gvtiw_live_cashbooks_v3');
      if (cached) {
        lastSyncedStates = JSON.parse(cached);
      }
    } catch {}

    // PART 1: Apply live K3 opening balance for each bank account
    for (const key of Object.keys(newStates) as BankAccountKey[]) {
      const liveOpening = liveOpeningBalances[key];

      if (liveOpening !== null && liveOpening !== undefined && !isNaN(liveOpening)) {
        newStates[key].openingBalance = liveOpening;
        if (newStates[key].meta) {
          newStates[key].meta.openingBalance = liveOpening;
        }
        if (INITIAL_CASHBOOK_STATES[key]) {
          INITIAL_CASHBOOK_STATES[key].openingBalance = liveOpening;
          if (INITIAL_CASHBOOK_STATES[key].meta) {
            INITIAL_CASHBOOK_STATES[key].meta.openingBalance = liveOpening;
          }
        }
      } else {
        // Fall back to last successfully-synced value if available, or static value as last resort
        const lastSyncedOpening = lastSyncedStates?.[key]?.openingBalance;
        if (lastSyncedOpening !== undefined && lastSyncedOpening !== null && !isNaN(lastSyncedOpening)) {
          newStates[key].openingBalance = lastSyncedOpening;
          if (newStates[key].meta) {
            newStates[key].meta.openingBalance = lastSyncedOpening;
          }
          console.warn(
            `[Bank ${key}] Could not read live K3 opening balance from Google Sheet. Falling back to last successfully-synced value (${lastSyncedOpening}).`
          );
        } else {
          const staticOpening = INITIAL_CASHBOOK_STATES[key]?.openingBalance ?? 0;
          newStates[key].openingBalance = staticOpening;
          if (newStates[key].meta) {
            newStates[key].meta.openingBalance = staticOpening;
          }
          console.warn(
            `[Bank ${key}] Could not read live K3 opening balance and no cached sync available. Falling back to static initial value (${staticOpening}) as last resort.`
          );
        }
      }

      newStates[key].entries = [];
      newStates[key].totalReceipts = 0;
      newStates[key].totalPayments = 0;
      newStates[key].closingBalance = newStates[key].openingBalance;
      newStates[key].reconciledBankBalance = newStates[key].openingBalance;
    }

    // PART 2: Sync head-wise opening balances from "Account Heads" tab as well.
    // Skipped only in the load fix's first phase, whose whole point is
    // painting before that private read lands; the follow-up cycle and
    // every other caller run it exactly as before.
    if (!options.skipHeadOpenings) try {
      const liveHeadOpenings = await fetchLiveHeadWiseOpeningBalances(privateOptions);
      if (liveHeadOpenings && Object.keys(liveHeadOpenings).length > 0) {
        storeLiveHeadOpenings(getAccountsStore(), liveHeadOpenings);
      }
    } catch (err) {
      console.warn('Error syncing live head-wise opening balances in fetchLiveCashBookFromGoogleSheet:', err);
    }

    // Inject live receipts into each bank account
    for (const key of Object.keys(liveReceiptsMap) as BankAccountKey[]) {
      const recList = liveReceiptsMap[key] || [];
      for (const r of recList) {
        newStates[key].entries.push({
          id: r.id,
          srNo: 0,
          date: r.date,
          month: r.month,
          vNo: '',
          voucherSerial: '',
          particulars: r.particulars,
          paidToBy: r.paidToBy,
          accountHead: r.head,
          chequeNo: r.chq,
          receipts: r.amount,
          payments: 0,
          runningBalance: 0,
          entryType: 'RECEIPT',
        });
      }
    }

    // 2. Inject user-recorded custom receipts from local persistence
    const customReceipts = getStoredUserReceipts();
    for (const r of customReceipts) {
      if (newStates[r.bankKey]) {
        newStates[r.bankKey].entries.push({
          id: r.id,
          srNo: 0,
          date: r.date,
          month: r.month,
          vNo: r.vNo || '',
          voucherSerial: r.voucherSerial || '',
          particulars: r.particulars,
          paidToBy: r.paidToBy,
          accountHead: r.accountHead,
          chequeNo: r.chequeNo,
          receipts: r.receipts,
          payments: 0,
          runningBalance: 0,
          entryType: 'RECEIPT',
        });
      }
    }

    const getMonthName = (dtStr: string): string => {
      const lower = (dtStr || '').toLowerCase();
      if (lower.includes('sep') || lower.includes('-09-') || lower.includes('/09/')) return 'September';
      if (lower.includes('aug') || lower.includes('-08-') || lower.includes('/08/')) return 'August';
      if (lower.includes('jul') || lower.includes('-07-') || lower.includes('/07/')) return 'July';
      if (lower.includes('oct')) return 'October';
      if (lower.includes('nov')) return 'November';
      if (lower.includes('dec')) return 'December';
      return 'July';
    };

    // CANCELLED rows stay in the voucher cache/count above, but spend
    // nothing: no NET/IT/PRA leg is synthesised for them.
    for (const v of nonCancelledVouchers(activeVouchers)) {
      const bankKey = BANK_NAME_TO_KEY[v.bankAccount];
      if (!bankKey || !newStates[bankKey]) continue;

      const dateStr = v.chequeDate || v.billDate || '01-Jul-2026';
      const monthStr = getMonthName(dateStr);
      const srStr = String(v.srNo);
      const vSerial = v.voucherNo || '';

      if (v.chequeAmountNet > 0) {
        newStates[bankKey].entries.push({
          id: `${bankKey}-V${v.srNo}-NET`,
          srNo: 0,
          date: dateStr,
          month: monthStr,
          vNo: srStr,
          voucherSerial: vSerial,
          particulars: v.description,
          paidToBy: v.payeeName,
          accountHead: v.accountHead,
          chequeNo: v.chequeNoNet,
          receipts: 0,
          payments: v.chequeAmountNet,
          runningBalance: 0,
          entryType: 'PAYMENT',
        });
      }

      if (v.incomeTaxAmount > 0) {
        newStates[bankKey].entries.push({
          id: `${bankKey}-V${v.srNo}-IT`,
          srNo: 0,
          date: dateStr,
          month: monthStr,
          vNo: srStr,
          voucherSerial: vSerial,
          particulars: v.description,
          paidToBy: 'Income Tax',
          accountHead: v.accountHead,
          chequeNo: v.chequeNoIncomeTax || '0',
          receipts: 0,
          payments: v.incomeTaxAmount,
          runningBalance: 0,
          entryType: 'PAYMENT',
        });
      }

      if (v.praAmount > 0) {
        newStates[bankKey].entries.push({
          id: `${bankKey}-V${v.srNo}-PRA`,
          srNo: 0,
          date: dateStr,
          month: monthStr,
          vNo: srStr,
          voucherSerial: vSerial,
          particulars: v.description,
          paidToBy: 'PRA Tax',
          accountHead: v.accountHead,
          chequeNo: v.chequeNoPra || '0',
          receipts: 0,
          payments: v.praAmount,
          runningBalance: 0,
          entryType: 'PAYMENT',
        });
      }
    }

    // 4. Calculate accurate running balance and totals for all cashbooks
    for (const key of Object.keys(newStates) as BankAccountKey[]) {
      const state = newStates[key];
      let bal = state.openingBalance;
      let totPay = 0;
      let totRec = 0;

      for (let i = 0; i < state.entries.length; i++) {
        const e = state.entries[i];
        e.srNo = i + 1;
        if (e.entryType === 'RECEIPT') {
          totRec += e.receipts;
          bal += e.receipts;
        } else if (e.entryType === 'PAYMENT') {
          totPay += e.payments;
          bal -= e.payments;
        }
        e.runningBalance = Math.round(bal * 100) / 100;
      }

      state.totalReceipts = Math.round(totRec * 100) / 100;
      state.totalPayments = Math.round(totPay * 100) / 100;
      state.closingBalance = Math.round(bal * 100) / 100;
      state.reconciledBankBalance = Math.round(bal * 100) / 100;
    }

    for (const key of Object.keys(newStates) as BankAccountKey[]) {
      if (failedBanks.includes(key)) {
        if (lastSyncedStates?.[key]) newStates[key] = lastSyncedStates[key];
        recordDataProblem(`cashbook-${key}`, { hasCache: !!lastSyncedStates?.[key], seed: true, error: 'CashBook sheet unavailable' });
      } else recordDataSuccess(`cashbook-${key}`, rowCounts[key] ?? newStates[key].entries.length, readAts[key]);
    }
    const nowStr = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    try {
      localStorage.setItem(STORAGE_KEY_LIVE_CASHBOOKS, JSON.stringify(newStates));
      localStorage.setItem('gvtiw_live_cashbooks_v3', JSON.stringify(newStates));
      localStorage.setItem(STORAGE_KEY_LIVE_VOUCHERS, JSON.stringify(parsedVouchers));
      if (!failedBanks.length) localStorage.setItem(STORAGE_KEY_LIVE_SYNC_TS, nowStr);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('gvtiw_cashbooks_updated'));
      }
    } catch {}

    return {
      success: true,
      cashBookStates: newStates,
      vouchers: parsedVouchers,
      totalVouchers: parsedVouchers.length,
      message: failedBanks.length ? `Vouchers live; ${failedBanks.join(', ')} CashBook kept at last good data.` : `Successfully synchronized ${parsedVouchers.length} vouchers from live Google Sheet.`,
      syncTimestamp: failedBanks.length ? (localStorage.getItem(STORAGE_KEY_LIVE_SYNC_TS) || '') : nowStr,
      partial: failedBanks.length > 0,
    };
  } catch (err: any) {
    let cachedStates: any = null; let cachedVouchers: any = null;
    try { cachedStates = JSON.parse(localStorage.getItem(STORAGE_KEY_LIVE_CASHBOOKS) || 'null'); cachedVouchers = JSON.parse(localStorage.getItem(STORAGE_KEY_LIVE_VOUCHERS) || 'null'); } catch {}
    // Locked mid-read: the old session records and applies nothing.
    if (err?.message !== 'locked') {
      recordDataProblem('vouchers', { hasCache: Array.isArray(cachedVouchers), seed: true, error: err });
      (Object.keys(INITIAL_CASHBOOK_STATES) as BankAccountKey[]).forEach((key) => recordDataProblem(`cashbook-${key}`, { hasCache: !!cachedStates?.[key], seed: true, error: 'Voucher feed unavailable' }));
    }
    return { success: false, partial: true, cashBookStates: cachedStates || INITIAL_CASHBOOK_STATES, vouchers: Array.isArray(cachedVouchers) ? cachedVouchers : INITIAL_MASTER_VOUCHERS, totalVouchers: Array.isArray(cachedVouchers) ? cachedVouchers.length : INITIAL_MASTER_VOUCHERS.length, message: err?.message || 'Failed to fetch live Google Sheet data', syncTimestamp: localStorage.getItem(STORAGE_KEY_LIVE_SYNC_TS) || '' };
  }
}

// -------------------------------------------------------------
// USER CUSTOM CASHBOOK RECEIPTS PERSISTENCE
// -------------------------------------------------------------

export interface UserRecordedReceipt {
  id: string;
  bankKey: BankAccountKey;
  date: string;
  month: string;
  particulars: string;
  paidToBy: string;
  accountHead: string;
  chequeNo: string;
  receipts: number;
  vNo?: string;
  voucherSerial?: string;
}

const STORAGE_KEY_USER_RECEIPTS = 'gvtiw_custom_receipts_v29';

export function getStoredUserReceipts(): UserRecordedReceipt[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_USER_RECEIPTS);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveStoredUserReceipts(receipts: UserRecordedReceipt[]): void {
  try {
    localStorage.setItem(STORAGE_KEY_USER_RECEIPTS, JSON.stringify(receipts));
  } catch {}
}

export function recordCashBookReceipt(receipt: Omit<UserRecordedReceipt, 'id' | 'month'>): UserRecordedReceipt {
  const receipts = getStoredUserReceipts();
  const getMonthName = (dtStr: string): string => {
    const lower = (dtStr || '').toLowerCase();
    if (lower.includes('sep') || lower.includes('-09-') || lower.includes('/09/')) return 'September';
    if (lower.includes('aug') || lower.includes('-08-') || lower.includes('/08/')) return 'August';
    if (lower.includes('jul') || lower.includes('-07-') || lower.includes('/07/')) return 'July';
    if (lower.includes('oct')) return 'October';
    if (lower.includes('nov')) return 'November';
    if (lower.includes('dec')) return 'December';
    return 'July';
  };

  const newReceipt: UserRecordedReceipt = {
    ...receipt,
    id: `CUSTOM-REC-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    month: getMonthName(receipt.date),
  };
  receipts.push(newReceipt);
  saveStoredUserReceipts(receipts);
  return newReceipt;
}

export function deleteCashBookReceipt(id: string): void {
  const receipts = getStoredUserReceipts().filter((r) => r.id !== id);
  saveStoredUserReceipts(receipts);
}

export function sanitizeCashBookStates(
  states: Record<BankAccountKey, CashBookAccountState>
): Record<BankAccountKey, CashBookAccountState> {
  if (!states) return INITIAL_CASHBOOK_STATES;
  const sanitized: Record<BankAccountKey, CashBookAccountState> = JSON.parse(JSON.stringify(states));

  // Ensure Fee Collection (FC) has proper opening balance
  if (sanitized.FC) {
    if (!sanitized.FC.openingBalance || sanitized.FC.openingBalance === 0) {
      sanitized.FC.openingBalance = 77717.0;
    }
    if (sanitized.FC.meta) {
      sanitized.FC.meta.openingBalance = sanitized.FC.openingBalance;
    }
    let bal = sanitized.FC.openingBalance;
    let totPay = 0;
    let totRec = 0;
    for (let i = 0; i < sanitized.FC.entries.length; i++) {
      const e = sanitized.FC.entries[i];
      e.srNo = i + 1;
      if (e.entryType === 'RECEIPT') {
        totRec += e.receipts;
        bal += e.receipts;
      } else {
        totPay += e.payments;
        bal -= e.payments;
      }
      e.runningBalance = Math.round(bal * 100) / 100;
    }
    sanitized.FC.totalReceipts = Math.round(totRec * 100) / 100;
    sanitized.FC.totalPayments = Math.round(totPay * 100) / 100;
    sanitized.FC.closingBalance = Math.round(bal * 100) / 100;
    sanitized.FC.reconciledBankBalance = sanitized.FC.closingBalance;
  }

  return sanitized;
}

export function updateBankAccountOpeningBalance(
  bankKey: BankAccountKey,
  newOpening: number
): Record<BankAccountKey, CashBookAccountState> {
  let currentStates: Record<BankAccountKey, CashBookAccountState> = INITIAL_CASHBOOK_STATES;
  try {
    const cached = localStorage.getItem(STORAGE_KEY_LIVE_CASHBOOKS);
    if (cached) {
      currentStates = JSON.parse(cached);
    }
  } catch {}

  if (currentStates[bankKey]) {
    currentStates[bankKey].openingBalance = newOpening;
    if (currentStates[bankKey].meta) {
      currentStates[bankKey].meta.openingBalance = newOpening;
    }
    let bal = newOpening;
    let totPay = 0;
    let totRec = 0;
    for (const e of currentStates[bankKey].entries) {
      if (e.entryType === 'RECEIPT') {
        totRec += e.receipts;
        bal += e.receipts;
      } else {
        totPay += e.payments;
        bal -= e.payments;
      }
      e.runningBalance = Math.round(bal * 100) / 100;
    }
    currentStates[bankKey].totalReceipts = Math.round(totRec * 100) / 100;
    currentStates[bankKey].totalPayments = Math.round(totPay * 100) / 100;
    currentStates[bankKey].closingBalance = Math.round(bal * 100) / 100;
    currentStates[bankKey].reconciledBankBalance = Math.round(bal * 100) / 100;

    try {
      localStorage.setItem(STORAGE_KEY_LIVE_CASHBOOKS, JSON.stringify(currentStates));
      window.dispatchEvent(new Event('gvtiw_cashbooks_updated'));
    } catch {}
  }
  return currentStates;
}

