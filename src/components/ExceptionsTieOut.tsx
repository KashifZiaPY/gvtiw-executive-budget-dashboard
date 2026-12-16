import React, { useMemo, useState } from 'react';
import { ShieldCheck, AlertTriangle, Download, RefreshCw, Search } from 'lucide-react';
import type { BankAccountKey, CashBookAccountState, MasterVoucher } from '../data/cashBookData';
import { runTieOut } from '../lib/exceptionsTieOut';
import { dataHealthWarning } from '../lib/dataHealth';
import { downloadCSVContent } from '../lib/formatters';

function loadStates(): Partial<Record<BankAccountKey, CashBookAccountState>> | null {
  try {
    return JSON.parse(localStorage.getItem('gvtiw_live_cashbook_states_v3') || localStorage.getItem('gvtiw_live_cashbooks_v3') || 'null');
  } catch { return null; }
}
const q = (s: string) => `"${String(s).replace(/"/g, '""')}"`;

/** Admin-only, read-only. Uses vouchers already in Admin and the CashBook
 *  cache already in this browser — no new network call, no auto-fix. */
export const ExceptionsTieOut: React.FC<{ darkMode: boolean; vouchers: MasterVoucher[] }> = ({ darkMode, vouchers }) => {
  const [tick, setTick] = useState(0);
  const [severity, setSeverity] = useState('All');
  const [search, setSearch] = useState('');
  const result = useMemo(() => { void tick; return runTieOut(vouchers, loadStates()); }, [vouchers, tick]);
  const warning = dataHealthWarning();
  const shown = result.exceptions.filter(e =>
    (severity === 'All' || e.severity === severity) &&
    (!search || JSON.stringify(e).toLowerCase().includes(search.toLowerCase())));
  const count = (s: string) => result.checks.filter(c => c.status === s).length;
  const card = darkMode ? 'bg-[#0a2b21] border-slate-800 text-white' : 'bg-white border-slate-200 text-slate-800 shadow-xs';
  const badge = (s: string) => s === 'High' || s === 'Needs review'
    ? 'bg-red-100 text-red-800 border-red-300' : s === 'Passed'
    ? 'bg-emerald-100 text-emerald-800 border-emerald-300' : s === 'Info' || s === 'Not checked'
    ? 'bg-slate-200 text-slate-700 border-slate-300' : 'bg-amber-100 text-amber-900 border-amber-300';

  const exportCsv = () => {
    const lines = [
      q('GVTIW 33028 — Exceptions & Tie-Out (read-only)'),
      q(`Vouchers: ${result.voucherCount} retained (${result.activeCount} active, ${result.cancelledCount} cancelled) | CashBook rows: ${result.cashBookRows} | Passed: ${count('Passed')} | Needs review: ${count('Needs review')} | Not checked: ${count('Not checked')}`),
      '', ['CHECK','STATUS','DETAIL'].map(q).join(','),
      ...result.checks.map(c => [c.label, c.status, c.detail].map(q).join(',')),
      '', ['SEVERITY','CHECK','SOURCE','REFERENCE','ISSUE','EXPECTED','ACTUAL','DIFFERENCE'].map(q).join(','),
      ...result.exceptions.map(e => [e.severity,e.check,e.source,e.reference,e.issue,e.expected,e.actual,e.difference].map(q).join(',')),
    ];
    downloadCSVContent(lines.join('\n'), 'GVTIW-Exceptions-TieOut.csv');
  };

  return (
    <div className="space-y-4 animate-in fade-in duration-150">
      <div className={`rounded-2xl border p-5 ${card}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-black text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
              <ShieldCheck className="w-5 h-5" /> Exceptions &amp; Tie-Out
            </h3>
            <p className="text-xs text-slate-500 mt-1">Read-only control check. Nothing is fixed, edited or recalculated. {result.voucherCount} vouchers retained ({result.activeCount} active, {result.cancelledCount} cancelled) · {result.cashBookRows} CashBook rows · tolerance Rs. 1.</p>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => setTick(t => t + 1)} className="px-3 py-2 rounded-xl border border-emerald-700 text-emerald-800 dark:text-emerald-300 text-xs font-bold flex items-center gap-1 cursor-pointer"><RefreshCw className="w-3.5 h-3.5" /> Recheck</button>
            <button type="button" onClick={exportCsv} className="px-3 py-2 rounded-xl bg-emerald-700 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"><Download className="w-3.5 h-3.5" /> Export CSV</button>
          </div>
        </div>
        {warning && <div className="mt-4 border-2 border-amber-600 bg-amber-50 text-amber-950 rounded-xl p-3 text-xs font-bold flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0" />{warning}</div>}
        <div className="grid grid-cols-3 gap-3 mt-4 text-center">
          {[['Passed', count('Passed'), 'text-emerald-700'], ['Needs review', count('Needs review'), 'text-red-700'], ['Not checked', count('Not checked'), 'text-slate-600']].map(([l,n,c]) => (
            <div key={l as string} className="rounded-xl border border-slate-200 dark:border-slate-700 p-3">
              <div className={`text-3xl font-black ${c}`}>{n}</div><div className="text-[11px] font-bold uppercase tracking-wide">{l}</div>
            </div>))}
        </div>
      </div>

      <div className={`rounded-2xl border overflow-hidden ${card}`}>
        <table className="w-full text-xs"><thead><tr className="bg-emerald-800 text-white text-left">
          <th className="p-3">Check</th><th className="p-3 w-36">Status</th><th className="p-3">Plain result</th></tr></thead>
          <tbody>{result.checks.map(c => (
            <tr key={c.label} className="border-t border-slate-100 dark:border-slate-800">
              <td className="p-3 font-bold">{c.label}</td>
              <td className="p-3"><span className={`px-2 py-1 rounded-full border text-[10px] font-black ${badge(c.status)}`}>{c.status.toUpperCase()}</span></td>
              <td className="p-3 text-slate-500">{c.detail}</td></tr>))}
          </tbody></table>
      </div>

      <div className={`rounded-2xl border p-4 ${card}`}>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <strong className="text-sm mr-auto">Exceptions ({shown.length} shown / {result.exceptions.length})</strong>
          {['All','High','Review','Info'].map(s => (
            <button key={s} type="button" onClick={() => setSeverity(s)} className={`px-3 py-1.5 rounded-full text-xs font-bold cursor-pointer ${severity===s?'bg-emerald-700 text-white':'border border-slate-300'}`}>{s}</button>))}
          <label className="relative"><Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
            <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search voucher / bank…" className="pl-8 pr-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent text-xs w-56" /></label>
        </div>
        {shown.length === 0 ? <p className="text-sm font-bold text-emerald-700 py-6 text-center">No exceptions in this view. ✅</p> : (
          <div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="bg-emerald-800 text-white text-left">
            {['Severity','Source','Reference','Issue','Expected','Actual','Difference'].map(h=><th key={h} className="p-2.5">{h}</th>)}</tr></thead>
            <tbody>{shown.map((e,i)=>(
              <tr key={i} className="border-t border-slate-100 dark:border-slate-800 align-top">
                <td className="p-2.5"><span className={`px-2 py-1 rounded-full border text-[10px] font-black ${badge(e.severity)}`}>{e.severity.toUpperCase()}</span></td>
                <td className="p-2.5 font-bold">{e.source}</td><td className="p-2.5 font-mono">{e.reference}</td>
                <td className="p-2.5"><b>{e.check}:</b> {e.issue}</td>
                <td className="p-2.5 whitespace-nowrap">{e.expected}</td><td className="p-2.5 whitespace-nowrap">{e.actual}</td><td className="p-2.5 whitespace-nowrap font-bold">{e.difference}</td>
              </tr>))}</tbody></table></div>)}
      </div>
    </div>
  );
};
