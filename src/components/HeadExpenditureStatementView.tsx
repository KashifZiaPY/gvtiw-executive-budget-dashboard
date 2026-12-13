import React, { useRef, useEffect, useState } from 'react';
import {
  HeadExpenditureStatementData,
  MultiHeadReportResult,
  formatCurrency2Decimals,
  formatCashBookBillInfo,
} from '../lib/reportingEngine';
import { formatPakistaniDate } from '../lib/formatters';
import { InstituteEmblem, TevtaEmblem } from './Emblems';
import {
  Printer,
  Download,
  BookOpen,
  Layers,
  FileText,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  MoveHorizontal,
} from 'lucide-react';
import { OFFICIAL_SIGNATORIES } from '../types';
import { AccountHeadDisplay } from './AccountHeadTag';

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
  totalHeads,
}) => {
  let globalSr = 1;
  const tableRef = useRef<HTMLDivElement>(null);
  const topScrollRef = useRef<HTMLDivElement>(null);
  const [isCompactView, setIsCompactView] = useState(true);

  // Synchronize Top Scrollbar with Table Scrollbar
  useEffect(() => {
    const tableEl = tableRef.current;
    const topEl = topScrollRef.current;
    if (!tableEl || !topEl) return;

    let isSyncingTop = false;
    let isSyncingTable = false;

    const handleTableScroll = () => {
      if (isSyncingTable) {
        isSyncingTable = false;
        return;
      }
      isSyncingTop = true;
      topEl.scrollLeft = tableEl.scrollLeft;
    };

    const handleTopScroll = () => {
      if (isSyncingTop) {
        isSyncingTop = false;
        return;
      }
      isSyncingTable = true;
      tableEl.scrollLeft = topEl.scrollLeft;
    };

    tableEl.addEventListener('scroll', handleTableScroll, { passive: true });
    topEl.addEventListener('scroll', handleTopScroll, { passive: true });

    return () => {
      tableEl.removeEventListener('scroll', handleTableScroll);
      topEl.removeEventListener('scroll', handleTopScroll);
    };
  }, []);

  const scrollToLeft = () => {
    if (tableRef.current) {
      tableRef.current.scrollTo({ left: 0, behavior: 'smooth' });
    }
  };

  const scrollToRight = () => {
    if (tableRef.current) {
      tableRef.current.scrollTo({ left: tableRef.current.scrollWidth, behavior: 'smooth' });
    }
  };

  return (
    <div
      className={
        isEmbeddedInMultiHead
          ? `p-4 sm:p-5 rounded-xl border space-y-4 shadow-sm transition-all ${
              darkMode ? 'bg-slate-900/60 border-slate-700/80 text-white' : 'bg-slate-50/70 border-slate-200 text-slate-900'
            }`
          : `rounded-2xl border transition-all shadow-xl p-5 md:p-7 space-y-6 ${
              darkMode ? 'bg-[#0a2b21] border-slate-700/80 text-white' : 'bg-white border-slate-300 text-slate-900'
            }`
      }
    >
      {/* ------------------------------------------------------------- */}
      {/* 1. HEADER AREA                                                */}
      {/* ------------------------------------------------------------- */}
      {!isEmbeddedInMultiHead ? (
        <div className="flex flex-col md:flex-row items-center justify-between gap-4 pb-5 border-b-2 border-[#065f46] dark:border-blue-500">
          {/* Left Emblem: GVTI(W) */}
          <div className="flex items-center gap-3">
            <div className="w-14 h-14 rounded-full bg-slate-100 dark:bg-slate-800 p-1 flex items-center justify-center shadow-sm border border-slate-200 dark:border-slate-700">
              <InstituteEmblem className="w-12 h-12" src={customGvtiwLogo || undefined} />
            </div>
            <div className="hidden sm:block">
              <span className="text-[10px] font-mono tracking-widest text-slate-400 dark:text-slate-400 font-bold block uppercase">
                Govt. of Punjab • TEVTA
              </span>
              <span className="text-xs font-black text-slate-800 dark:text-slate-200 uppercase">
                Head Expenditure Audit
              </span>
            </div>
          </div>

          {/* Center Title Block */}
          <div className="text-center flex-1 px-2">
            <h1 className="text-base sm:text-lg font-black tracking-wide uppercase text-[#065f46] dark:text-blue-300">
              GOVERNMENT VOCATIONAL TRAINING INSTITUTE (W)
            </h1>
            <p className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
              Samanabad, Faisalabad • Accounts & Finance Wing
            </p>
            <div className="mt-1 flex flex-col items-center justify-center">
              <span className="text-sm sm:text-base font-black tracking-wide uppercase text-slate-900 dark:text-white block">
                {!data.isGroupedAllHeads && data.subtitle ? (
                  <AccountHeadDisplay head={data.subtitle} badgeSize="md" />
                ) : (
                  data.title
                )}
              </span>
              <span className="text-xs font-mono font-bold text-blue-700 dark:text-blue-400 mt-0.5">
                {data.headCodeText}
              </span>
            </div>
          </div>

          {/* Right Emblem: TEVTA & Meta Details */}
          <div className="flex items-center gap-3">
            <div className="text-right text-[11px] font-mono leading-tight text-slate-600 dark:text-slate-300">
              <div>
                <span className="text-slate-400">Generated: </span>
                <strong className="font-bold text-slate-900 dark:text-white">{data.generatedTimestamp}</strong>
              </div>
              <div>
                <span className="text-slate-400">Period: </span>
                <strong className="font-bold text-slate-900 dark:text-white">{data.periodLabel}</strong>
              </div>
              <div>
                <span className="text-slate-400">Total Tx: </span>
                <strong className="font-bold text-blue-600 dark:text-blue-400">{data.totalTransactionsCount}</strong>
              </div>
            </div>
            <div className="w-14 h-14 rounded-full bg-slate-100 dark:bg-slate-800 p-1 flex items-center justify-center shadow-sm border border-slate-200 dark:border-slate-700">
              <TevtaEmblem className="w-12 h-12" src={customTevtaLogo || undefined} />
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 p-3 bg-white dark:bg-slate-800/90 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xs">
          <div className="flex items-center gap-2.5 flex-wrap">
            {headIndex !== undefined && (
              <span className="w-6 h-6 rounded-full bg-blue-600 text-white font-mono font-black text-xs flex items-center justify-center shrink-0 shadow-xs">
                {headIndex}
              </span>
            )}
            <span className="font-mono text-xs font-black text-blue-700 dark:text-blue-400">
              {data.groups[0]?.headCode || data.title.split(' — ')[0]}
            </span>
            <span className="text-slate-300 dark:text-slate-600">—</span>
            <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-white">
              {data.subtitle ? (
                <AccountHeadDisplay head={data.subtitle} badgeSize="md" />
              ) : (
                data.title
              )}
            </span>
          </div>

          <div className="flex items-center gap-3 text-xs font-mono">
            <span className="text-slate-500 dark:text-slate-400 font-semibold">
              {data.allRows.length} Line Items
            </span>
            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
              {data.headCodeText}
            </span>
          </div>
        </div>
      )}

      {(data.matchWarnings||[]).map(w=><div key={w} className="border-2 border-amber-600 bg-amber-50 text-amber-950 rounded-xl p-3 text-xs font-bold">⚠ {w}</div>)}
      {/* ------------------------------------------------------------- */}
      {/* 2. 4 FINANCIAL KPI METRIC CARDS                                */}
      {/* ------------------------------------------------------------- */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {/* Budget Allocation Opening Card */}
        <div
          className={`p-3.5 rounded-xl border text-center transition-all ${
            darkMode
              ? 'bg-blue-950/30 border-blue-800/80 text-white'
              : 'bg-blue-50/70 border-blue-300 text-blue-950'
          }`}
        >
          <span className="text-[10px] uppercase font-extrabold tracking-wider text-slate-500 dark:text-slate-400 block">
            BUDGET ALLOCATION (OPENING B/D)
          </span>
          <span className="text-base sm:text-lg font-black font-mono text-blue-700 dark:text-blue-300 block mt-1">
            Rs. {formatCurrency2Decimals(data.budgetAllocationOpening)}
          </span>
        </div>

        {/* Total Receipts / Reappropriation Card */}
        <div
          className={`p-3.5 rounded-xl border text-center transition-all ${
            darkMode
              ? 'bg-emerald-950/30 border-emerald-800/80 text-white'
              : 'bg-emerald-50/70 border-emerald-300 text-emerald-950'
          }`}
        >
          <span className="text-[10px] uppercase font-extrabold tracking-wider text-emerald-700 dark:text-emerald-400 block">
            TOTAL RECEIPTS / REAPPR (+)
          </span>
          <span className="text-base sm:text-lg font-black font-mono text-emerald-600 dark:text-emerald-400 block mt-1">
            Rs. {formatCurrency2Decimals(data.receiptsReappr)}
          </span>
        </div>

        {/* Total Expenditure Card */}
        <div
          className={`p-3.5 rounded-xl border text-center transition-all ${
            darkMode
              ? 'bg-rose-950/30 border-rose-800/80 text-white'
              : 'bg-rose-50/70 border-rose-300 text-rose-950'
          }`}
        >
          <span className="text-[10px] uppercase font-extrabold tracking-wider text-rose-700 dark:text-rose-400 block">
            TOTAL EXPENDITURE (-)
          </span>
          <span className="text-base sm:text-lg font-black font-mono text-rose-600 dark:text-rose-400 block mt-1">
            Rs. {formatCurrency2Decimals(data.totalExpenditure)}
          </span>
        </div>

        {/* Net Closing Unspent Budget Balance Card */}
        <div
          className={`p-3.5 rounded-xl border text-center transition-all ${
            darkMode
              ? 'bg-slate-900 border-slate-600 text-white shadow-md ring-1 ring-blue-400/40'
              : 'bg-slate-100 border-slate-400 text-slate-900 shadow-sm'
          }`}
        >
          <span className="text-[10px] uppercase font-extrabold tracking-wider text-slate-700 dark:text-slate-300 block">
            NET UNSPENT CLOSING (C/D)
          </span>
          <span className="text-base sm:text-lg font-black font-mono text-[#065f46] dark:text-blue-300 block mt-1">
            Rs. {formatCurrency2Decimals(data.closingUnspentBalance)}
          </span>
        </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* 3. REPORT ACTION CONTROLS & HORIZONTAL SCROLL NAVIGATOR       */}
      {/* ------------------------------------------------------------- */}
      <div className="flex items-center justify-between flex-wrap gap-2 pt-1 pb-1">
        <div className="flex items-center gap-2 text-xs font-mono text-slate-500 dark:text-slate-400">
          <BookOpen className="w-4 h-4 text-blue-500" />
          <span>Head-wise Sanctioned Budget Audit Statement</span>
          <span>•</span>
          <span>{data.allRows.length} Line Items</span>
        </div>

        {/* Quick Horizontal Scroll & Viewport Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 rounded-lg p-0.5 border border-slate-300 dark:border-slate-700">
            <button
              type="button"
              onClick={scrollToLeft}
              title="Scroll table to left columns (Date, Voucher, Payee)"
              className="px-2.5 py-1 text-xs font-bold text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-white dark:hover:bg-slate-700 rounded-md transition-all flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Left (Date/Sr)</span>
            </button>
            <div className="w-px h-4 bg-slate-300 dark:bg-slate-700 mx-0.5" />
            <button
              type="button"
              onClick={scrollToRight}
              title="Scroll table to right columns (Receipts, Expenditure, Unspent Budget, PAF)"
              className="px-2.5 py-1 text-xs font-bold text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-white dark:hover:bg-slate-700 rounded-md transition-all flex items-center gap-1 cursor-pointer"
            >
              <span>Right (Budget/PAF)</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsCompactView((prev) => !prev)}
            title={isCompactView ? 'Expand to view all rows without vertical viewport scroll' : 'Enable compact viewport with sticky scrollbar'}
            className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border flex items-center gap-1.5 cursor-pointer transition-colors ${
              isCompactView
                ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800'
                : 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
            }`}
          >
            {isCompactView ? <Minimize2 className="w-3.5 h-3.5 text-blue-500" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{isCompactView ? 'Sticky Viewport' : 'Full Page'}</span>
          </button>

          {!isEmbeddedInMultiHead && onExportCSV && (
            <button
              onClick={onExportCSV}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg border flex items-center gap-1.5 cursor-pointer transition-colors ${
                darkMode
                  ? 'bg-slate-800 hover:bg-slate-700 border-slate-600 text-slate-200'
                  : 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
              }`}
              title="Download structured Excel workbook (.xlsx) with formulas"
            >
              <Download className="w-3.5 h-3.5 text-emerald-500" />
              <span>Export Excel</span>
            </button>
          )}
          {!isEmbeddedInMultiHead && onPrint && (
            <button
              onClick={onPrint}
              className="px-4 py-1.5 text-xs font-black rounded-lg bg-blue-600 hover:bg-blue-500 text-white shadow-md flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Printer className="w-3.5 h-3.5 text-amber-300" />
              <span>Print Official Report</span>
            </button>
          )}
        </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* 3.1 TOP SYNCHRONIZED SCROLLBAR (INSTANT ACCESSIBILITY)        */}
      {/* ------------------------------------------------------------- */}
      <div className="bg-slate-100 dark:bg-slate-900/90 rounded-t-xl border-x border-t border-slate-300 dark:border-slate-700 px-3 py-1.5 flex items-center gap-2">
        <div className="flex items-center gap-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 select-none whitespace-nowrap">
          <MoveHorizontal className="w-3.5 h-3.5 text-blue-500 animate-pulse" />
          <span className="hidden sm:inline">Top Scroll Bar:</span>
        </div>
        <div
          ref={topScrollRef}
          className="flex-1 overflow-x-auto table-scrollbar-always-visible h-4"
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          {/* Inner spacer matching the exact minimum table width */}
          <div className="min-w-[1250px] h-1" />
        </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* 4. OFFICIAL HEAD EXPENDITURE DATA TABLE                       */}
      {/* ------------------------------------------------------------- */}
      <div
        ref={tableRef}
        className={`overflow-auto rounded-b-xl border-x border-b border-slate-300 dark:border-slate-700 shadow-sm table-scrollbar-always-visible relative ${
          isCompactView ? 'max-h-[calc(100vh-280px)] min-h-[420px]' : ''
        }`}
      >
        <table className="w-full text-xs text-left border-collapse min-w-[1250px]">
          {/* Table Header with Sticky Pinned Positioning */}
          <thead className="bg-[#0b3d2e] text-white font-extrabold text-[10px] uppercase tracking-wider sticky top-0 z-20 shadow-sm">
            <tr>
              <th className="py-2.5 px-2 text-center w-10 border-r border-slate-700 sticky top-0 bg-[#0b3d2e]">SR#</th>
              <th className="py-2.5 px-3 border-r border-slate-700 w-24 sticky top-0 bg-[#0b3d2e]">DATE</th>
              <th className="py-2.5 px-2 text-center border-r border-slate-700 w-16 sticky top-0 bg-[#0b3d2e]">ACCT</th>
              <th className="py-2.5 px-3 border-r border-slate-700 w-32 sticky top-0 bg-[#0b3d2e]">VOUCHER #</th>
              <th className="py-2.5 px-3 border-r border-slate-700 min-w-[140px] sticky top-0 bg-[#0b3d2e]">PAID TO / BY</th>
              <th className="py-2.5 px-3 border-r border-slate-700 min-w-[180px] sticky top-0 bg-[#0b3d2e]">ACCOUNT HEAD</th>
              <th className="py-2.5 px-3 border-r border-slate-700 min-w-[220px] sticky top-0 bg-[#0b3d2e]">PARTICULAR / NARRATION</th>
              <th className="py-2.5 px-2 text-center border-r border-slate-700 w-24 sticky top-0 bg-[#0b3d2e]">CHEQUE #</th>
              <th className="py-2.5 px-3 text-right border-r border-slate-700 w-28 sticky top-0 bg-[#0b3d2e]">RECEIPTS (RS.)</th>
              <th className="py-2.5 px-3 text-right border-r border-slate-700 w-28 sticky top-0 bg-[#0b3d2e]">EXPENDITURE (RS.)</th>
              <th className="py-2.5 px-3 text-right border-r border-slate-700 w-32 sticky top-0 bg-[#0b3d2e]">UNSPENT BUDGET (RS.)</th>
              <th className="py-2.5 px-2 text-center w-16 whitespace-nowrap sticky top-0 bg-[#0b3d2e]">PAF</th>
            </tr>
          </thead>

          <tbody className={`divide-y ${darkMode ? 'divide-slate-800' : 'divide-slate-200'}`}>
            {/* ROW 1: BUDGET ALLOCATION OPENING ROW */}
            <tr
              className={`font-bold ${
                darkMode ? 'bg-slate-900/90 text-white' : 'bg-slate-50 text-slate-900'
              }`}
            >
              <td className="py-2 px-2 text-center font-mono text-slate-400 border-r border-slate-200 dark:border-slate-800">
                —
              </td>
              <td className="py-2 px-3 font-mono border-r border-slate-200 dark:border-slate-800">
                {data.fromDate ? formatPakistaniDate(data.fromDate) : '01-Jul-2026'}
              </td>
              <td className="py-2 px-2 text-center border-r border-slate-200 dark:border-slate-800">
                <span className="px-2 py-0.5 text-[9px] font-mono font-bold rounded bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200">
                  {data.isGroupedAllHeads ? 'ALL' : 'HEAD'}
                </span>
              </td>
              <td className="py-2 px-3 font-mono text-center text-slate-400 border-r border-slate-200 dark:border-slate-800">
                —
              </td>
              <td
                colSpan={4}
                className="py-2 px-3 font-extrabold uppercase text-blue-700 dark:text-blue-300 border-r border-slate-200 dark:border-slate-800"
              >
                {data.isGroupedAllHeads
                  ? 'CONSOLIDATED BUDGET ALLOCATION BROUGHT FORWARD (b/d)'
                  : 'SANCTIONED BUDGET ALLOCATION BROUGHT FORWARD (b/d)'}
              </td>
              <td className="py-2 px-3 text-right font-mono text-slate-400 border-r border-slate-200 dark:border-slate-800">
                —
              </td>
              <td className="py-2 px-3 text-right font-mono text-slate-400 border-r border-slate-200 dark:border-slate-800">
                —
              </td>
              <td className="py-2 px-3 text-right font-mono font-black text-slate-900 dark:text-white border-r border-slate-200 dark:border-slate-800">
                {formatCurrency2Decimals(data.budgetAllocationOpening)}
              </td>
              <td className="py-2 px-2 text-center font-mono text-slate-400">
                —
              </td>
            </tr>

            {/* TRANSACTIONS: GROUPED BY HEAD OR SINGLE HEAD */}
            {!data.isGroupedAllHeads && data.allRows.length === 0 && (
              <tr>
                <td
                  colSpan={12}
                  className="py-8 text-center font-mono text-xs text-slate-500 dark:text-slate-400 bg-slate-50/60 dark:bg-slate-900/40 border-b border-slate-200 dark:border-slate-800"
                >
                  <div className="flex flex-col items-center justify-center gap-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      No In-Period Transactions Registered for this Head
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Expenditure: Rs. 0.00 • Receipts / Reappropriation: Rs. 0.00 • Closing Balance remains at Brought Forward figure.
                    </span>
                  </div>
                </td>
              </tr>
            )}
            {data.groups.map((group) => {
              return (
                <React.Fragment key={group.headCode}>
                  {/* Group Header Bar (When Grouped by Head) */}
                  {data.isGroupedAllHeads && (
                    <tr className="bg-[#0f172a] text-white font-extrabold">
                      <td
                        colSpan={12}
                        className="py-2 px-3 text-xs tracking-wider border-y border-slate-700"
                      >
                        <div className="flex items-center justify-between flex-wrap gap-2">
                          <span className="flex items-center gap-2">
                            <span>📋</span>
                            <span className="flex items-center gap-1.5 flex-wrap">
                              <span>{group.headCode} —</span>
                              <AccountHeadDisplay head={group.headName} />
                            </span>
                          </span>
                          <span className="font-mono text-blue-300 text-[11px]">
                            Sanctioned Allocation: Rs. {formatCurrency2Decimals(group.allocationOpening)}
                          </span>
                        </div>
                      </td>
                    </tr>
                  )}

                  {/* Transactions under this head */}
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
                      <tr
                        key={r.id}
                        className={`hover:bg-blue-500/10 transition-colors ${
                          darkMode ? 'odd:bg-slate-950/40 even:bg-transparent' : 'odd:bg-slate-50/50 even:bg-white'
                        }`}
                      >
                        <td className="py-2 px-2 text-center font-mono font-bold text-slate-700 dark:text-slate-400 border-r border-slate-200 dark:border-slate-800/60">
                          {globalSr++}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap border-r border-slate-200 dark:border-slate-800/60">
                          {r.date}
                        </td>
                        <td className="py-2 px-2 text-center border-r border-slate-200 dark:border-slate-800/60">
                          <span className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">
                            {r.accountKey}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-mono font-extrabold whitespace-nowrap border-r border-slate-200 dark:border-slate-800/60">
                          {canShowPAF && onOpenPAF ? (
                            <button
                              type="button"
                              onClick={() => onOpenPAF(r.voucherNo)}
                              className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 hover:underline cursor-pointer font-mono font-extrabold text-left"
                              title={`Click to view linked PAF for ${r.voucherNo}`}
                            >
                              {r.voucherNo}
                            </button>
                          ) : (
                            <span className="text-blue-600 dark:text-blue-400">{r.voucherNo}</span>
                          )}
                        </td>
                        <td className="py-2 px-3 font-bold text-slate-900 dark:text-slate-100 border-r border-slate-200 dark:border-slate-800/60">
                          {r.paidToBy}
                        </td>
                        <td className="py-2 px-3 text-[11px] font-mono text-slate-600 dark:text-slate-300 border-r border-slate-200 dark:border-slate-800/60">
                          <AccountHeadDisplay head={r.accountHead} />
                        </td>
                        <td className="py-2 px-3 border-r border-slate-200 dark:border-slate-800/60 min-w-[200px]">
                          <div className="font-semibold text-slate-900 dark:text-slate-100 text-[11px] leading-tight">
                            {r.particulars}
                          </div>
                          <div className="text-[10px] text-slate-900 dark:text-slate-100 font-mono font-normal leading-normal mt-0.5">
                            {formatCashBookBillInfo(r.billNo, r.billDate)}
                          </div>
                        </td>
                        <td className="py-2 px-2 text-center font-mono font-bold text-slate-950 dark:text-slate-200 text-[11px] border-r border-slate-200 dark:border-slate-800/60">
                          {r.chequeNo}
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400 border-r border-slate-200 dark:border-slate-800/60">
                          {r.receipts > 0 ? formatCurrency2Decimals(r.receipts) : '—'}
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-bold text-rose-600 dark:text-rose-400 border-r border-slate-200 dark:border-slate-800/60">
                          {r.payments > 0 ? formatCurrency2Decimals(r.payments) : '—'}
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-black text-[#0b3d2e] dark:text-blue-200 border-r border-slate-200 dark:border-slate-800/60">
                          {formatCurrency2Decimals(r.balance)}
                        </td>
                        <td className="py-2 px-2 text-center whitespace-nowrap">
                          {canShowPAF ? (
                            <button
                              type="button"
                              onClick={() => onOpenPAF?.(r.voucherNo)}
                              className="px-2 py-1 text-[10px] font-bold rounded bg-blue-600 hover:bg-blue-500 text-white cursor-pointer shadow-xs transition-colors flex items-center justify-center gap-1 mx-auto"
                              title={`View Payment Approval Form (PAF) for ${r.voucherNo}`}
                            >
                              <FileText className="w-3 h-3" />
                              <span>PAF</span>
                            </button>
                          ) : (
                            <span className="text-slate-400 font-mono text-[10px]">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}

                  {/* Subtotal Row (When Grouped by Head) */}
                  {data.isGroupedAllHeads && (
                    <tr
                      className={`font-black border-t border-slate-300 dark:border-slate-700 ${
                        darkMode ? 'bg-slate-900/80 text-white' : 'bg-slate-100/90 text-slate-900'
                      }`}
                    >
                      <td
                        colSpan={8}
                        className="py-2 px-3 text-right uppercase tracking-wider text-[11px] border-r border-slate-200 dark:border-slate-800"
                      >
                        SUBTOTAL — {group.headCode}:
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-emerald-600 dark:text-emerald-400 border-r border-slate-200 dark:border-slate-800">
                        {formatCurrency2Decimals(group.receiptsReappr)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-rose-600 dark:text-rose-400 border-r border-slate-200 dark:border-slate-800">
                        {formatCurrency2Decimals(group.totalExpenditure)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-blue-700 dark:text-blue-300 border-r border-slate-200 dark:border-slate-800">
                        {formatCurrency2Decimals(group.closingUnspentBalance)}
                      </td>
                      <td className="py-2 px-2 text-center font-mono text-slate-400 text-xs">
                        —
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}

            {/* GRAND TOTALS ROW */}
            <tr
              className={`font-black border-t-2 border-[#0b3d2e] dark:border-blue-500 ${
                darkMode ? 'bg-slate-900 text-white' : 'bg-slate-200 text-slate-950'
              }`}
            >
              <td
                colSpan={8}
                className="py-2.5 px-3 text-right uppercase tracking-wider text-xs border-r border-slate-300 dark:border-slate-700"
              >
                GRAND TOTALS (RS.):
              </td>
              <td className="py-2.5 px-3 text-right font-mono text-xs text-emerald-600 dark:text-emerald-400 border-r border-slate-300 dark:border-slate-700">
                {formatCurrency2Decimals(data.receiptsReappr)}
              </td>
              <td className="py-2.5 px-3 text-right font-mono text-xs text-rose-600 dark:text-rose-400 border-r border-slate-300 dark:border-slate-700">
                {formatCurrency2Decimals(data.totalExpenditure)}
              </td>
              <td className="py-2.5 px-3 text-center text-slate-400 font-mono text-xs border-r border-slate-300 dark:border-slate-700">
                —
              </td>
              <td className="py-2.5 px-2 text-center font-mono text-slate-400 text-xs">
                —
              </td>
            </tr>

            {/* CLOSING UNSPENT BUDGET CARRIED FORWARD ROW */}
            <tr
              className={`font-black border-t border-b-2 border-[#0b3d2e] dark:border-blue-500 ${
                darkMode ? 'bg-blue-950/60 text-white' : 'bg-blue-50 text-blue-950'
              }`}
            >
              <td
                colSpan={5}
                className="py-2.5 px-3 text-left uppercase tracking-wider text-xs text-blue-800 dark:text-blue-300 border-r border-slate-300 dark:border-slate-700"
              >
                CLOSING UNSPENT BUDGET CARRIED FORWARD (c/d):
              </td>
              <td
                colSpan={5}
                className="py-2.5 px-3 text-right text-[11px] font-normal italic text-slate-500 dark:text-slate-400 border-r border-slate-300 dark:border-slate-700"
              >
                [Allocation + Receipts - Expenditure]
              </td>
              <td className="py-2.5 px-3 text-right font-mono text-sm font-black text-[#065f46] dark:text-blue-300 border-r border-slate-300 dark:border-slate-700">
                {formatCurrency2Decimals(data.closingUnspentBalance)}
              </td>
              <td className="py-2.5 px-2 text-center font-mono text-slate-400 text-xs">
                —
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* 5. OFFICIAL SIGNATURES BLOCK                                  */}
      {/* ------------------------------------------------------------- */}
      {!isEmbeddedInMultiHead && (
        <>
          <div className="pt-8 pb-4 grid grid-cols-1 sm:grid-cols-3 gap-6 text-center">
            {OFFICIAL_SIGNATORIES.map((sig) => (
              <div key={sig.name} className="border-t border-slate-400 dark:border-slate-600 pt-2">
                <strong className="block text-xs font-black text-slate-900 dark:text-white uppercase">
                  {sig.name}
                </strong>
                <span className="text-[11px] text-slate-700 dark:text-slate-300 font-semibold block">
                  {sig.role}
                </span>
                <span className="text-[9px] text-slate-500 dark:text-slate-400 font-extrabold uppercase tracking-wider block mt-0.5">
                  {sig.label}
                </span>
              </div>
            ))}
          </div>

          {/* ------------------------------------------------------------- */}
          {/* 6. INSTITUTIONAL WATERMARK FOOTER                             */}
          {/* ------------------------------------------------------------- */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
            <div>
              Voucher / Cashbook Management System • Generated by Kashif Zia (Accounts Deptt.) • Version 3.14
            </div>
            <div>
              Government Vocational Training Institute (W) Samanabad, Faisalabad
            </div>
          </div>
        </>
      )}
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
  // If not in multi-head mode (single head selected or ALL), render exactly as today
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

  // TWO OR MORE HEADS SELECTED:
  // Render Grand Total Card at very top, followed by each head's report in a loop,
  // then the signatures block and footer watermark at the end.
  return (
    <div
      className={`rounded-2xl border transition-all shadow-xl p-5 md:p-7 space-y-8 ${
        darkMode ? 'bg-[#0a2b21] border-slate-700/80 text-white' : 'bg-white border-slate-300 text-slate-900'
      }`}
    >
      {/* ------------------------------------------------------------- */}
      {/* 1. GRAND TOTAL CARD (AT THE VERY TOP)                         */}
      {/* ------------------------------------------------------------- */}
      <div className="space-y-6">
        {/* Dual Institutional Logos Header */}
        <div className="flex flex-col md:flex-row items-center justify-between gap-4 pb-5 border-b-2 border-[#065f46] dark:border-blue-500">
          {/* Left Emblem */}
          <div className="flex items-center gap-3">
            <div className="w-14 h-14 rounded-full bg-slate-100 dark:bg-slate-800 p-1 flex items-center justify-center shadow-sm border border-slate-200 dark:border-slate-700">
              <InstituteEmblem className="w-12 h-12" src={customGvtiwLogo || undefined} />
            </div>
            <div className="hidden sm:block">
              <span className="text-[10px] font-mono tracking-widest text-slate-400 dark:text-slate-400 font-bold block uppercase">
                Govt. of Punjab • TEVTA
              </span>
              <span className="text-xs font-black text-slate-800 dark:text-slate-200 uppercase">
                Consolidated Audit
              </span>
            </div>
          </div>

          {/* Center Title & Head Badges */}
          <div className="text-center flex-1 px-2">
            <h1 className="text-base sm:text-lg font-black tracking-wide uppercase text-[#065f46] dark:text-blue-300">
              GOVERNMENT VOCATIONAL TRAINING INSTITUTE (W)
            </h1>
            <p className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
              Samanabad, Faisalabad • Accounts & Finance Wing
            </p>
            <div className="mt-1.5 flex flex-col items-center justify-center">
              <span className="text-sm sm:text-base font-black tracking-wide uppercase text-slate-900 dark:text-white">
                MULTI-HEAD EXPENDITURE STATEMENT (CONSOLIDATED)
              </span>
              <div className="mt-1.5 flex items-center justify-center gap-1.5 flex-wrap">
                <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-blue-600 text-white font-mono shadow-xs">
                  {multiHeadData.headReports.length} Heads Selected
                </span>
                {multiHeadData.selectedHeadCodes.map((code) => (
                  <span
                    key={code}
                    className="px-2 py-0.5 text-[10px] font-mono font-black uppercase rounded bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-600 shadow-xs"
                  >
                    {code}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Right Emblem & Meta Details */}
          <div className="flex items-center gap-3">
            <div className="text-right text-[11px] font-mono leading-tight text-slate-600 dark:text-slate-300">
              <div>
                <span className="text-slate-400">Generated: </span>
                <strong className="font-bold text-slate-900 dark:text-white">{data.generatedTimestamp}</strong>
              </div>
              <div>
                <span className="text-slate-400">Period: </span>
                <strong className="font-bold text-slate-900 dark:text-white">{data.periodLabel}</strong>
              </div>
              <div>
                <span className="text-slate-400">Total Tx: </span>
                <strong className="font-bold text-blue-600 dark:text-blue-400">
                  {multiHeadData.grandTotal.totalTransactionsCount}
                </strong>
              </div>
            </div>
            <div className="w-14 h-14 rounded-full bg-slate-100 dark:bg-slate-800 p-1 flex items-center justify-center shadow-sm border border-slate-200 dark:border-slate-700">
              <TevtaEmblem className="w-12 h-12" src={customTevtaLogo || undefined} />
            </div>
          </div>
        </div>

        {/* 4 Grand Total KPI Boxes (SUM across all selected heads) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Budget Allocation Opening Card */}
          <div
            className={`p-3.5 rounded-xl border text-center transition-all ${
              darkMode
                ? 'bg-blue-950/30 border-blue-800/80 text-white'
                : 'bg-blue-50/70 border-blue-300 text-blue-950'
            }`}
          >
            <span className="text-[10px] uppercase font-extrabold tracking-wider text-slate-500 dark:text-slate-400 block">
              GRAND BUDGET ALLOCATION (B/D)
            </span>
            <span className="text-base sm:text-lg font-black font-mono text-blue-700 dark:text-blue-300 block mt-1">
              Rs. {formatCurrency2Decimals(multiHeadData.grandTotal.budgetAllocationOpening)}
            </span>
          </div>

          {/* Total Receipts / Reappropriation Card */}
          <div
            className={`p-3.5 rounded-xl border text-center transition-all ${
              darkMode
                ? 'bg-emerald-950/30 border-emerald-800/80 text-white'
                : 'bg-emerald-50/70 border-emerald-300 text-emerald-950'
            }`}
          >
            <span className="text-[10px] uppercase font-extrabold tracking-wider text-emerald-700 dark:text-emerald-400 block">
              TOTAL RECEIPTS / REAPPR (+)
            </span>
            <span className="text-base sm:text-lg font-black font-mono text-emerald-600 dark:text-emerald-400 block mt-1">
              Rs. {formatCurrency2Decimals(multiHeadData.grandTotal.receiptsReappr)}
            </span>
          </div>

          {/* Total Expenditure Card */}
          <div
            className={`p-3.5 rounded-xl border text-center transition-all ${
              darkMode
                ? 'bg-rose-950/30 border-rose-800/80 text-white'
                : 'bg-rose-50/70 border-rose-300 text-rose-950'
            }`}
          >
            <span className="text-[10px] uppercase font-extrabold tracking-wider text-rose-700 dark:text-rose-400 block">
              TOTAL EXPENDITURE (-)
            </span>
            <span className="text-base sm:text-lg font-black font-mono text-rose-600 dark:text-rose-400 block mt-1">
              Rs. {formatCurrency2Decimals(multiHeadData.grandTotal.totalExpenditure)}
            </span>
          </div>

          {/* Net Closing Unspent Budget Balance Card */}
          <div
            className={`p-3.5 rounded-xl border text-center transition-all ${
              darkMode
                ? 'bg-slate-900 border-slate-600 text-white shadow-md ring-1 ring-blue-400/40'
                : 'bg-slate-100 border-slate-400 text-slate-900 shadow-sm'
            }`}
          >
            <span className="text-[10px] uppercase font-extrabold tracking-wider text-slate-700 dark:text-slate-300 block">
              NET UNSPENT CLOSING (C/D)
            </span>
            <span className="text-base sm:text-lg font-black font-mono text-[#065f46] dark:text-blue-300 block mt-1">
              Rs. {formatCurrency2Decimals(multiHeadData.grandTotal.closingUnspentBalance)}
            </span>
          </div>
        </div>

        {/* Action Controls for Multi-Head Report */}
        <div className="flex items-center justify-between flex-wrap gap-2 pt-1 pb-1">
          <div className="flex items-center gap-2 text-xs font-mono text-slate-500 dark:text-slate-400">
            <BookOpen className="w-4 h-4 text-blue-500" />
            <span className="font-bold">Consolidated Statement</span>
            <span>•</span>
            <span>{multiHeadData.headReports.length} Heads</span>
            <span>•</span>
            <span>{multiHeadData.grandTotal.totalTransactionsCount} Total Transactions</span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={onExportCSV}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg border flex items-center gap-1.5 cursor-pointer transition-colors ${
                darkMode
                  ? 'bg-slate-800 hover:bg-slate-700 border-slate-600 text-slate-200'
                  : 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
              }`}
              title="Download structured Excel workbook (.xlsx) with formulas"
            >
              <Download className="w-3.5 h-3.5 text-emerald-500" />
              <span>Export Excel (All Selected Heads)</span>
            </button>
            <button
              onClick={onPrint}
              className="px-4 py-1.5 text-xs font-black rounded-lg bg-blue-600 hover:bg-blue-500 text-white shadow-md flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Printer className="w-3.5 h-3.5 text-amber-300" />
              <span>Print Official Report</span>
            </button>
          </div>
        </div>
      </div>

      {/* Subtle Divider between Grand Total Card and Per-Head Sections */}
      <div className="border-b-2 border-slate-300 dark:border-slate-700" />

      {/* ------------------------------------------------------------- */}
      {/* 2. PER-HEAD SECTIONS (REUSED IN A LOOP)                       */}
      {/* ------------------------------------------------------------- */}
      <div className="space-y-8">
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

      {/* ------------------------------------------------------------- */}
      {/* 3. OFFICIAL SIGNATURES BLOCK & WATERMARK FOOTER               */}
      {/* ------------------------------------------------------------- */}
      <div className="pt-8 pb-4 grid grid-cols-1 sm:grid-cols-3 gap-6 text-center">
        {OFFICIAL_SIGNATORIES.map((sig) => (
          <div key={sig.name} className="border-t border-slate-400 dark:border-slate-600 pt-2">
            <strong className="block text-xs font-black text-slate-900 dark:text-white uppercase">
              {sig.name}
            </strong>
            <span className="text-[11px] text-slate-700 dark:text-slate-300 font-semibold block">
              {sig.role}
            </span>
            <span className="text-[9px] text-slate-500 dark:text-slate-400 font-extrabold uppercase tracking-wider block mt-0.5">
              {sig.label}
            </span>
          </div>
        ))}
      </div>

      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
        <div>
          Voucher / Cashbook Management System • Generated by Kashif Zia (Accounts Deptt.) • Version 3.14
        </div>
        <div>
          Government Vocational Training Institute (W) Samanabad, Faisalabad
        </div>
      </div>
    </div>
  );
};
