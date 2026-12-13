import React from 'react';
import {
  HeadExpenditureGroup,
  HeadExpenditureStatementData,
  MultiHeadReportResult,
  formatCurrency2Decimals,
  formatCashBookBillInfo,
} from '../lib/reportingEngine';
import { appBuildStamp, formatPakistaniDate } from '../lib/formatters';
import { InstituteEmblem, TevtaEmblem } from './Emblems';
import { Printer, Download, FileText } from 'lucide-react';
import { OFFICIAL_SIGNATORIES } from '../types';

/*
 * Head Expenditure — screen presentation only.
 * All figures, rows, running balances and callbacks come unchanged from
 * reportingEngine / the caller. Print and Excel keep their own layouts
 * (including the Account Head column this screen no longer repeats).
 */

const money = (v: number) => formatCurrency2Decimals(v);
const sum2 = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

function theme(darkMode: boolean) {
  return {
    card: darkMode ? 'bg-[#0a2b21] border-emerald-900 text-white' : 'bg-white border-slate-300 text-slate-900',
    embedded: darkMode ? 'bg-[#0d3327] border-emerald-900 text-white' : 'bg-[#f7fbf8] border-slate-200 text-slate-900',
    muted: darkMode ? 'text-emerald-100/70' : 'text-slate-500',
    body: darkMode ? 'text-emerald-50' : 'text-slate-800',
    strong: darkMode ? 'text-white' : 'text-slate-900',
    green: darkMode ? 'text-emerald-300' : 'text-[#065f46]',
    line: darkMode ? 'border-emerald-900' : 'border-slate-200',
    cell: darkMode ? 'border-emerald-900/70' : 'border-slate-200',
    groupRow: darkMode ? 'bg-[#11402f] text-emerald-50' : 'bg-[#e6f3ec] text-[#0b3d2e]',
    subtotalRow: darkMode ? 'bg-[#0e3629] text-white' : 'bg-[#f0f6f2] text-slate-900',
    openingRow: darkMode ? 'bg-[#0e3629] text-white' : 'bg-[#f7fbf8] text-slate-900',
    grandRow: darkMode ? 'bg-[#11402f] text-white' : 'bg-[#e6f3ec] text-slate-950',
    rowAlt: darkMode ? 'odd:bg-white/[0.03] even:bg-transparent' : 'odd:bg-[#fbfdfc] even:bg-white',
    summaryCard: darkMode ? 'bg-[#0d3327] border-emerald-900' : 'bg-white border-slate-200',
    red: darkMode ? 'text-red-300' : 'text-red-700',
    tag: darkMode ? 'bg-emerald-900 text-emerald-200' : 'bg-[#e6f3ec] text-[#065f46]',
  };
}
type Theme = ReturnType<typeof theme>;

const SummaryCards: React.FC<{
  t: Theme;
  allocation: number;
  receipts: number;
  expenditure: number;
  closing: number;
  grand?: boolean;
}> = ({ t, allocation, receipts, expenditure, closing, grand }) => {
  const cards = [
    { label: grand ? 'Grand budget allocation (b/d)' : 'Budget allocation (opening b/d)', value: allocation, cls: t.strong },
    { label: 'Total receipts / reappropriation (+)', value: receipts, cls: t.green },
    { label: 'Total expenditure (−)', value: expenditure, cls: t.red },
    { label: 'Net unspent closing (c/d)', value: closing, cls: closing < 0 ? t.red : t.green },
  ];
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
      {cards.map((c) => (
        <div key={c.label} className={`px-4 py-3 rounded-xl border border-t-4 border-t-[#065f46] text-center ${t.summaryCard}`}>
          <span className={`text-[10px] uppercase font-extrabold tracking-wider block ${t.muted}`}>{c.label}</span>
          <span className={`text-lg font-black tabular-nums block mt-1 ${c.cls}`}>Rs. {money(c.value)}</span>
        </div>
      ))}
    </div>
  );
};

const InstitutionHeader: React.FC<{
  t: Theme;
  sideLabel: string;
  generated: string;
  period: string;
  transactions: number;
  customGvtiwLogo?: string | null;
  customTevtaLogo?: string | null;
  children: React.ReactNode;
}> = ({ t, sideLabel, generated, period, transactions, customGvtiwLogo, customTevtaLogo, children }) => (
  <div className="pb-4 border-b-2 border-[#065f46]">
    <div className="flex items-center justify-between gap-4">
      <div className="flex items-center gap-3 shrink-0">
        <InstituteEmblem className="w-12 h-12" src={customGvtiwLogo || undefined} />
        <div className="hidden xl:block">
          <span className={`text-[10px] tracking-widest font-bold block uppercase ${t.muted}`}>Govt. of Punjab • TEVTA</span>
          <span className={`text-xs font-black uppercase ${t.strong}`}>{sideLabel}</span>
        </div>
      </div>
      <div className="text-center flex-1 px-2 min-w-0">
        <h1 className={`text-base sm:text-lg font-black tracking-wide uppercase ${t.green}`}>
          Government Vocational Training Institute (W)
        </h1>
        <p className={`text-[11px] font-bold ${t.muted}`}>Samanabad, Faisalabad • Accounts &amp; Finance Wing</p>
        {children}
      </div>
      <TevtaEmblem className="w-12 h-12 shrink-0" src={customTevtaLogo || undefined} />
    </div>
    <p className={`mt-2 text-center text-[11px] tabular-nums ${t.muted}`}>
      Generated <strong className={t.strong}>{generated}</strong>
      <span className="mx-2">•</span>
      Period <strong className={t.strong}>{period}</strong>
      <span className="mx-2">•</span>
      Transactions <strong className={t.strong}>{transactions}</strong>
    </p>
  </div>
);

const SignaturesAndFooter: React.FC<{ t: Theme }> = ({ t }) => (
  <>
    <div className="pt-8 pb-4 grid grid-cols-1 sm:grid-cols-3 gap-6 text-center">
      {OFFICIAL_SIGNATORIES.map((sig) => (
        <div key={sig.name} className={`border-t pt-2 ${t.line}`}>
          <strong className={`block text-xs font-black uppercase ${t.strong}`}>{sig.name}</strong>
          <span className={`text-[11px] font-semibold block ${t.body}`}>{sig.role}</span>
          <span className={`text-[9px] font-extrabold uppercase tracking-wider block mt-0.5 ${t.muted}`}>{sig.label}</span>
        </div>
      ))}
    </div>
    <div className={`pt-3 border-t flex flex-col sm:flex-row items-center justify-between gap-2 text-[10px] ${t.line} ${t.muted}`}>
      <div>Voucher / Cashbook Management System • Generated by Kashif Zia (Accounts Deptt.) • Build {appBuildStamp()}</div>
      <div>Government Vocational Training Institute (W) Samanabad, Faisalabad</div>
    </div>
  </>
);

const ActionRow: React.FC<{
  t: Theme;
  left: React.ReactNode;
  excelLabel?: string;
  onExportCSV?: () => void;
  onPrint?: () => void;
}> = ({ t, left, excelLabel = 'Export Excel', onExportCSV, onPrint }) => (
  <div className="flex items-center justify-between flex-wrap gap-2">
    <div className={`text-xs font-semibold ${t.muted}`}>{left}</div>
    <div className="flex items-center gap-2 flex-wrap">
      {onExportCSV && (
        <button
          onClick={onExportCSV}
          className={`px-3 py-1.5 text-xs font-bold rounded-lg border flex items-center gap-1.5 cursor-pointer ${t.summaryCard} ${t.body}`}
          title="Download structured Excel workbook (.xlsx) with formulas"
        >
          <Download className="w-3.5 h-3.5 text-[#065f46]" />
          <span>{excelLabel}</span>
        </button>
      )}
      {onPrint && (
        <button
          onClick={onPrint}
          className="px-4 py-1.5 text-xs font-black rounded-lg bg-[#065f46] hover:bg-[#0b3d2e] text-white flex items-center gap-1.5 cursor-pointer"
        >
          <Printer className="w-3.5 h-3.5" />
          <span>Print Official Report</span>
        </button>
      )}
    </div>
  </div>
);

interface SingleHeadExpenditureReportSectionProps {
  data: HeadExpenditureStatementData;
  darkMode: boolean;
  customGvtiwLogo?: string | null;
  customTevtaLogo?: string | null;
  onPrint?: () => void;
  onExportCSV?: () => void;
  onOpenPAF?: (voucherNo: string) => void;
  isEmbeddedInMultiHead?: boolean;
  headIndex?: number;
  totalHeads?: number;
}

export const SingleHeadExpenditureReportSection: React.FC<SingleHeadExpenditureReportSectionProps> = ({
  data,
  darkMode,
  customGvtiwLogo,
  customTevtaLogo,
  onPrint,
  onExportCSV,
  onOpenPAF,
  isEmbeddedInMultiHead = false,
  headIndex,
}) => {
  const t = theme(darkMode);
  let globalSr = 1;

  // Screen order only: active heads in existing order, then one compact
  // summary of heads with no in-period transactions. Nothing is hidden and
  // the summary subtotal reconciles back to the grand cards.
  const activeGroups = data.isGroupedAllHeads ? data.groups.filter((g) => g.rows.length > 0) : data.groups;
  const emptyGroups: HeadExpenditureGroup[] = data.isGroupedAllHeads
    ? data.groups.filter((g) => g.rows.length === 0)
    : [];
  const emptyAllocation = sum2(emptyGroups.map((g) => g.allocationOpening));
  const emptyClosing = sum2(emptyGroups.map((g) => g.closingUnspentBalance));
  const activeAllocation = sum2(activeGroups.map((g) => g.allocationOpening));
  const activeClosing = sum2(activeGroups.map((g) => g.closingUnspentBalance));

  const th = 'py-2.5 px-2 sticky top-0 bg-[#0b3d2e]';
  const td = `py-2 px-2 align-top border-r ${t.cell}`;
  const tdMoney = `${td} text-right tabular-nums whitespace-nowrap`;

  return (
    <div
      className={
        isEmbeddedInMultiHead
          ? `p-4 sm:p-5 rounded-xl border space-y-4 ${t.embedded}`
          : `rounded-2xl border p-5 md:p-6 space-y-4 ${t.card}`
      }
    >
      {!isEmbeddedInMultiHead ? (
        <InstitutionHeader
          t={t}
          sideLabel="Head Expenditure Audit"
          generated={data.generatedTimestamp}
          period={data.periodLabel}
          transactions={data.totalTransactionsCount}
          customGvtiwLogo={customGvtiwLogo}
          customTevtaLogo={customTevtaLogo}
        >
          <span className={`mt-1 text-sm sm:text-base font-black tracking-wide uppercase block ${t.strong}`}>
            {!data.isGroupedAllHeads && data.subtitle ? data.subtitle : data.title}
          </span>
          <span className={`text-xs font-bold mt-0.5 block ${t.green}`}>{data.headCodeText}</span>
        </InstitutionHeader>
      ) : (
        <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 p-3 rounded-xl border ${t.summaryCard}`}>
          <div className="flex items-center gap-2.5 flex-wrap">
            {headIndex !== undefined && (
              <span className="w-6 h-6 rounded-full bg-[#065f46] text-white font-black text-xs flex items-center justify-center shrink-0">
                {headIndex}
              </span>
            )}
            <span className={`text-xs font-black ${t.green}`}>{data.groups[0]?.headCode || data.title.split(' — ')[0]}</span>
            <span className={t.muted}>—</span>
            <span className={`text-xs sm:text-sm font-black ${t.strong}`}>
              {data.subtitle ? data.subtitle : data.title}
            </span>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className={`font-semibold ${t.muted}`}>{data.allRows.length} Line Items</span>
            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${t.tag}`}>{data.headCodeText}</span>
          </div>
        </div>
      )}

      {(data.matchWarnings || []).map((w) => (
        <div key={w} className="border-2 border-amber-600 bg-amber-50 text-amber-950 rounded-xl p-3 text-xs font-bold">
          ⚠ {w}
        </div>
      ))}

      <SummaryCards
        t={t}
        allocation={data.budgetAllocationOpening}
        receipts={data.receiptsReappr}
        expenditure={data.totalExpenditure}
        closing={data.closingUnspentBalance}
      />

      <ActionRow
        t={t}
        left={<>Head-wise Sanctioned Budget Audit Statement • {data.allRows.length} Line Items</>}
        onExportCSV={!isEmbeddedInMultiHead ? onExportCSV : undefined}
        onPrint={!isEmbeddedInMultiHead ? onPrint : undefined}
      />

      {/* Fit-width table: fixed layout, money and PAF always visible on a
          desktop; only a genuinely narrow window scrolls sideways. */}
      <div className={`overflow-auto max-h-[72vh] rounded-xl border relative ${t.line}`}>
        <table className="w-full min-w-[960px] table-fixed text-[12px] leading-snug text-left border-collapse">
          <colgroup>
            <col style={{ width: '3%' }} />
            <col style={{ width: '8%' }} />
            <col style={{ width: '10%' }} />
            <col style={{ width: '11.5%' }} />
            <col style={{ width: '20.5%' }} />
            <col style={{ width: '7.5%' }} />
            <col style={{ width: '9.5%' }} />
            <col style={{ width: '10%' }} />
            <col style={{ width: '11.5%' }} />
            <col style={{ width: '8.5%' }} />
          </colgroup>
          <thead className="bg-[#0b3d2e] text-white font-extrabold text-[10px] uppercase tracking-wide sticky top-0 z-20">
            <tr>
              <th className={`${th} text-center`}>Sr#</th>
              <th className={th}>Date</th>
              <th className={th}>Voucher #</th>
              <th className={th}>Paid To / By</th>
              <th className={th}>Particular / Narration</th>
              <th className={`${th} text-center`}>Cheque #</th>
              <th className={`${th} text-right`}>Receipts (Rs.)</th>
              <th className={`${th} text-right`}>Expenditure (Rs.)</th>
              <th className={`${th} text-right`}>Unspent Budget (Rs.)</th>
              <th className={`${th} text-center`}>PAF</th>
            </tr>
          </thead>

          <tbody>
            <tr className={`font-bold ${t.openingRow}`}>
              <td className={`${td} text-center ${t.muted}`}>—</td>
              <td className={`${td} tabular-nums whitespace-nowrap`}>
                {data.fromDate ? formatPakistaniDate(data.fromDate) : '01-Jul-2026'}
              </td>
              <td className={`${td} text-center`}>
                <span className={`px-2 py-0.5 text-[9px] font-bold rounded ${t.tag}`}>
                  {data.isGroupedAllHeads ? 'ALL' : 'HEAD'}
                </span>
              </td>
              <td colSpan={3} className={`${td} font-extrabold uppercase ${t.green}`}>
                {data.isGroupedAllHeads
                  ? 'Consolidated Budget Allocation Brought Forward (b/d)'
                  : 'Sanctioned Budget Allocation Brought Forward (b/d)'}
              </td>
              <td className={`${tdMoney} ${t.muted}`}>—</td>
              <td className={`${tdMoney} ${t.muted}`}>—</td>
              <td className={`${tdMoney} font-black ${t.strong}`}>{money(data.budgetAllocationOpening)}</td>
              <td className={`py-2 px-2 align-top text-center ${t.muted}`}>—</td>
            </tr>

            {!data.isGroupedAllHeads && data.allRows.length === 0 && (
              <tr>
                <td colSpan={10} className={`py-8 text-center text-xs ${t.muted}`}>
                  <span className={`font-semibold block ${t.body}`}>No In-Period Transactions Registered for this Head</span>
                  <span className="text-[11px]">
                    Expenditure: Rs. 0.00 • Receipts / Reappropriation: Rs. 0.00 • Closing Balance remains at Brought Forward figure.
                  </span>
                </td>
              </tr>
            )}

            {activeGroups.map((group) => (
              <React.Fragment key={group.headCode}>
                {data.isGroupedAllHeads && (
                  <tr className={`font-extrabold ${t.groupRow}`}>
                    <td colSpan={10} className={`py-2 px-3 text-xs border-y ${t.line}`}>
                      <div className="flex items-center justify-between flex-wrap gap-x-4 gap-y-1">
                        <span className="flex items-center gap-1.5 flex-wrap min-w-0">
                          <span>{group.headCode} —</span>
                          <span>{group.headName}</span>
                        </span>
                        <span className="tabular-nums text-[11px] whitespace-nowrap">
                          Sanctioned Allocation: Rs. {money(group.allocationOpening)}
                        </span>
                      </div>
                    </td>
                  </tr>
                )}

                {group.rows.map((r) => {
                  const isReceipt = Boolean(
                    r.entryType === 'RECEIPT' ||
                    r.receipts > 0 ||
                    (r.voucherNo && r.voucherNo.trim().toUpperCase().startsWith('REC-')) ||
                    (r.id && r.id.trim().toUpperCase().startsWith('REC-')) ||
                    (r.id && r.id.trim().toUpperCase().startsWith('CUSTOM-REC-'))
                  );
                  const isBankCharge = Boolean(
                    (r.voucherNo && (r.voucherNo.trim().toUpperCase().startsWith('BC-') || r.voucherNo.trim().toUpperCase().startsWith('BC/'))) ||
                    (r.voucherNo && r.voucherNo.trim().toUpperCase() === 'BC') ||
                    (r.billNo && r.billNo.trim().toUpperCase() === 'BC') ||
                    (r.billNo && r.billNo.trim().toUpperCase() === 'DIRECT DEBIT') ||
                    (r.chequeNo && r.chequeNo.trim().toLowerCase().includes('direct debit')) ||
                    (r.chequeNo && r.chequeNo.trim().toLowerCase().includes('bank debit')) ||
                    (r.paidToBy && r.paidToBy.trim().toLowerCase().includes('bank charge')) ||
                    (r.accountHead && (r.accountHead.trim().toUpperCase().includes('A03101') || r.accountHead.trim().toUpperCase().includes('BANK CHARGES'))) ||
                    (r.particulars && r.particulars.trim().toLowerCase().includes('bank charge'))
                  );
                  const canShowPAF = Boolean(
                    !isReceipt &&
                    !isBankCharge &&
                    r.voucherNo &&
                    r.voucherNo !== '—' &&
                    r.voucherNo.trim() !== '' &&
                    !r.isOpening &&
                    !r.isSubtotal &&
                    !r.isGrandTotal &&
                    !r.isClosing
                  );

                  return (
                    <tr key={r.id} className={`${t.rowAlt} border-b ${t.cell}`}>
                      <td className={`${td} text-center font-bold tabular-nums ${t.muted}`}>{globalSr++}</td>
                      <td className={`${td} tabular-nums whitespace-nowrap ${t.body}`}>{r.date}</td>
                      <td className={`${td} font-extrabold break-words`}>
                        {canShowPAF && onOpenPAF ? (
                          <button
                            type="button"
                            onClick={() => onOpenPAF(r.voucherNo)}
                            className={`${t.green} hover:underline cursor-pointer font-extrabold text-left break-words`}
                            title={`Click to view linked PAF for ${r.voucherNo}`}
                          >
                            {r.voucherNo}
                          </button>
                        ) : (
                          <span className={t.green}>{r.voucherNo}</span>
                        )}
                        <span className={`mt-0.5 block w-fit px-1.5 py-px text-[9px] font-bold rounded ${t.tag}`}>{r.accountKey}</span>
                      </td>
                      <td className={`${td} font-bold break-words ${t.strong}`}>{r.paidToBy}</td>
                      <td className={td}>
                        <div className={`font-semibold break-words ${t.strong}`}>{r.particulars}</div>
                        <div className={`text-[10px] mt-0.5 break-words ${t.muted}`}>{formatCashBookBillInfo(r.billNo, r.billDate)}</div>
                      </td>
                      <td className={`${td} text-center font-bold tabular-nums break-all ${t.body}`}>{r.chequeNo}</td>
                      <td className={`${tdMoney} font-bold ${t.green}`}>{r.receipts > 0 ? money(r.receipts) : '—'}</td>
                      <td className={`${tdMoney} font-bold ${t.red}`}>{r.payments > 0 ? money(r.payments) : '—'}</td>
                      <td className={`${tdMoney} font-black ${r.balance < 0 ? t.red : t.strong}`}>
                        {money(r.balance)}
                      </td>
                      <td className="py-2 px-2 align-top text-center whitespace-nowrap">
                        {canShowPAF ? (
                          <button
                            type="button"
                            onClick={() => onOpenPAF?.(r.voucherNo)}
                            className="px-2 py-1 text-[10px] font-bold rounded bg-[#065f46] hover:bg-[#0b3d2e] text-white cursor-pointer inline-flex items-center justify-center gap-1"
                            title={`View Payment Approval Form (PAF) for ${r.voucherNo}`}
                          >
                            <FileText className="w-3 h-3" />
                            <span>PAF</span>
                          </button>
                        ) : (
                          <span className={`${t.muted} text-[10px]`}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}

                {data.isGroupedAllHeads && (
                  <tr className={`font-black border-t ${t.line} ${t.subtotalRow}`}>
                    <td colSpan={6} className={`${td} text-right uppercase tracking-wide text-[11px]`}>
                      Subtotal — {group.headCode}:
                    </td>
                    <td className={`${tdMoney} ${t.green}`}>{money(group.receiptsReappr)}</td>
                    <td className={`${tdMoney} ${t.red}`}>{money(group.totalExpenditure)}</td>
                    <td className={`${tdMoney} ${group.closingUnspentBalance < 0 ? t.red : t.strong}`}>
                      {money(group.closingUnspentBalance)}
                    </td>
                    <td className={`py-2 px-2 align-top text-center ${t.muted}`}>—</td>
                  </tr>
                )}
              </React.Fragment>
            ))}

            <tr className={`font-black border-t-2 border-[#0b3d2e] ${t.grandRow}`}>
              <td colSpan={6} className={`${td} text-right uppercase tracking-wide`}>Grand Totals (Rs.):</td>
              <td className={`${tdMoney} ${t.green}`}>{money(data.receiptsReappr)}</td>
              <td className={`${tdMoney} ${t.red}`}>{money(data.totalExpenditure)}</td>
              <td className={`${tdMoney} text-center ${t.muted}`}>—</td>
              <td className={`py-2 px-2 align-top text-center ${t.muted}`}>—</td>
            </tr>

            <tr className={`font-black border-b-2 border-[#0b3d2e] ${t.grandRow}`}>
              <td colSpan={4} className={`${td} uppercase tracking-wide ${t.green}`}>
                Closing Unspent Budget Carried Forward (c/d):
              </td>
              <td colSpan={4} className={`${td} text-right text-[11px] font-normal italic ${t.muted}`}>
                [Allocation + Receipts − Expenditure]
              </td>
              <td className={`${tdMoney} text-[13px] ${data.closingUnspentBalance < 0 ? t.red : t.green}`}>
                {money(data.closingUnspentBalance)}
              </td>
              <td className={`py-2 px-2 align-top text-center ${t.muted}`}>—</td>
            </tr>
          </tbody>
        </table>
      </div>

      {emptyGroups.length > 0 && (
        <div className={`rounded-xl border overflow-hidden ${t.line}`}>
          <div className={`px-3 py-2 text-xs font-extrabold ${t.groupRow}`}>
            Heads with no transactions in this period ({emptyGroups.length})
            <span className="font-semibold"> — included in the totals above</span>
          </div>
          <table className="w-full table-fixed text-[12px] leading-snug text-left border-collapse">
            <colgroup>
              <col style={{ width: '52%' }} />
              <col style={{ width: '14%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '14%' }} />
            </colgroup>
            <thead className="bg-[#0b3d2e] text-white font-extrabold text-[10px] uppercase tracking-wide">
              <tr>
                <th className="py-2 px-3">Head</th>
                <th className="py-2 px-2 text-right">Allocation (b/d)</th>
                <th className="py-2 px-2 text-right">Receipts</th>
                <th className="py-2 px-2 text-right">Expenditure</th>
                <th className="py-2 px-2 text-right">Closing (c/d)</th>
              </tr>
            </thead>
            <tbody>
              {emptyGroups.map((g) => (
                <tr key={g.headCode} className={`${t.rowAlt} border-b ${t.cell}`}>
                  <td className={`${td} px-3 font-semibold`}>
                    <span className="flex items-center gap-1.5 flex-wrap">
                      <span>{g.headCode} —</span>
                      <span>{g.headName}</span>
                    </span>
                  </td>
                  <td className={`${tdMoney} ${g.allocationOpening < 0 ? t.red : t.body}`}>{money(g.allocationOpening)}</td>
                  <td className={`${tdMoney} ${t.muted}`}>{money(g.receiptsReappr)}</td>
                  <td className={`${tdMoney} ${t.muted}`}>{money(g.totalExpenditure)}</td>
                  <td className={`py-2 px-2 align-top text-right tabular-nums whitespace-nowrap font-bold ${g.closingUnspentBalance < 0 ? t.red : t.strong}`}>
                    {money(g.closingUnspentBalance)}
                  </td>
                </tr>
              ))}
              <tr className={`font-black ${t.subtotalRow}`}>
                <td className={`${td} px-3 text-right uppercase tracking-wide text-[11px]`}>No-transaction heads subtotal:</td>
                <td className={tdMoney}>{money(emptyAllocation)}</td>
                <td className={tdMoney}>{money(sum2(emptyGroups.map((g) => g.receiptsReappr)))}</td>
                <td className={tdMoney}>{money(sum2(emptyGroups.map((g) => g.totalExpenditure)))}</td>
                <td className="py-2 px-2 align-top text-right tabular-nums whitespace-nowrap">{money(emptyClosing)}</td>
              </tr>
            </tbody>
          </table>
          <p className={`px-3 py-2 text-[11px] tabular-nums border-t ${t.line} ${t.muted}`}>
            Reconciliation — Allocation: active heads Rs. {money(activeAllocation)} + no-transaction heads Rs. {money(emptyAllocation)} = Rs.{' '}
            {money(data.budgetAllocationOpening)} • Closing: active heads Rs. {money(activeClosing)} + no-transaction heads Rs. {money(emptyClosing)} = Rs.{' '}
            {money(data.closingUnspentBalance)}
          </p>
        </div>
      )}

      {!isEmbeddedInMultiHead && <SignaturesAndFooter t={t} />}
    </div>
  );
};

export interface HeadExpenditureStatementViewProps {
  data: HeadExpenditureStatementData;
  multiHeadData?: MultiHeadReportResult | null;
  darkMode: boolean;
  customGvtiwLogo?: string | null;
  customTevtaLogo?: string | null;
  onPrint: () => void;
  onExportCSV: () => void;
  onOpenPAF?: (voucherNo: string) => void;
}

export const HeadExpenditureStatementView: React.FC<HeadExpenditureStatementViewProps> = ({
  data,
  multiHeadData,
  darkMode,
  customGvtiwLogo,
  customTevtaLogo,
  onPrint,
  onExportCSV,
  onOpenPAF,
}) => {
  if (!multiHeadData || !multiHeadData.isMultiHead) {
    return (
      <SingleHeadExpenditureReportSection
        data={data}
        darkMode={darkMode}
        customGvtiwLogo={customGvtiwLogo}
        customTevtaLogo={customTevtaLogo}
        onPrint={onPrint}
        onExportCSV={onExportCSV}
        onOpenPAF={onOpenPAF}
        isEmbeddedInMultiHead={false}
      />
    );
  }

  const t = theme(darkMode);
  return (
    <div className={`rounded-2xl border p-5 md:p-6 space-y-5 ${t.card}`}>
      <div className="space-y-4">
        <InstitutionHeader
          t={t}
          sideLabel="Consolidated Audit"
          generated={data.generatedTimestamp}
          period={data.periodLabel}
          transactions={multiHeadData.grandTotal.totalTransactionsCount}
          customGvtiwLogo={customGvtiwLogo}
          customTevtaLogo={customTevtaLogo}
        >
          <span className={`mt-1 text-sm sm:text-base font-black tracking-wide uppercase block ${t.strong}`}>
            Multi-Head Expenditure Statement (Consolidated)
          </span>
          <span className="mt-1.5 flex items-center justify-center gap-1.5 flex-wrap">
            <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-[#065f46] text-white">
              {multiHeadData.headReports.length} Heads Selected
            </span>
            {multiHeadData.selectedHeadCodes.map((code) => (
              <span key={code} className={`px-2 py-0.5 text-[10px] font-black uppercase rounded ${t.tag}`}>
                {code}
              </span>
            ))}
          </span>
        </InstitutionHeader>

        <SummaryCards
          t={t}
          grand
          allocation={multiHeadData.grandTotal.budgetAllocationOpening}
          receipts={multiHeadData.grandTotal.receiptsReappr}
          expenditure={multiHeadData.grandTotal.totalExpenditure}
          closing={multiHeadData.grandTotal.closingUnspentBalance}
        />

        <ActionRow
          t={t}
          left={
            <>
              <strong>Consolidated Statement</strong> • {multiHeadData.headReports.length} Heads •{' '}
              {multiHeadData.grandTotal.totalTransactionsCount} Total Transactions
            </>
          }
          excelLabel="Export Excel (All Selected Heads)"
          onExportCSV={onExportCSV}
          onPrint={onPrint}
        />
      </div>

      <div className={`border-b-2 ${t.line}`} />

      <div className="space-y-6">
        {multiHeadData.headReports.map((singleReport, idx) => (
          <SingleHeadExpenditureReportSection
            key={singleReport.groups[0]?.headCode || idx}
            data={singleReport}
            darkMode={darkMode}
            onOpenPAF={onOpenPAF}
            isEmbeddedInMultiHead={true}
            headIndex={idx + 1}
            totalHeads={multiHeadData.headReports.length}
          />
        ))}
      </div>

      <SignaturesAndFooter t={t} />
    </div>
  );
};
