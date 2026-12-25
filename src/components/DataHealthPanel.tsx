import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, RefreshCw, X } from 'lucide-react';
import { DATA_HEALTH_EVENT, getDataHealth, syncPresentation } from '../lib/dataHealth';

export function useDataHealth() {
  const [all, setAll] = useState(getDataHealth);
  // Events, plus a slow tick and tab return so age can cross the
  // old/hung thresholds while nothing else is happening.
  useEffect(() => { const fn = () => setAll(getDataHealth()); window.addEventListener(DATA_HEALTH_EVENT, fn); document.addEventListener('visibilitychange', fn); const tick = setInterval(fn, 15000); return () => { window.removeEventListener(DATA_HEALTH_EVENT, fn); document.removeEventListener('visibilitychange', fn); clearInterval(tick); }; }, []);
  return all;
}
const style = { live: 'bg-emerald-100 text-emerald-800 border-emerald-300', stale: 'bg-amber-100 text-amber-900 border-amber-400', seed: 'bg-amber-100 text-amber-900 border-amber-400', failed: 'bg-rose-100 text-rose-800 border-rose-400' };
export const DataHealthBanner: React.FC<{ ids?: string[] }> = ({ ids }) => {
  // Alarm only: a routine sync in flight is the header chip's subtle
  // "Syncing…", never this bar. Red when a source failed outright,
  // amber for seed / failed-refresh / hung / genuinely old data.
  const { alerts } = syncPresentation(useDataHealth(), ids);
  if (!alerts.length) return null;
  const error = alerts.some((i) => i.level === 'error');
  const hung = alerts.some((i) => i.hung);
  return <div role="alert" className={`mx-4 mt-3 rounded-xl border-2 px-4 py-3 text-sm font-bold print:block ${error ? 'border-rose-600 bg-rose-50 text-rose-950' : 'border-amber-500 bg-amber-50 text-amber-950'}`}>
    <span className="inline-flex items-center gap-2"><AlertTriangle size={18}/> {hung ? 'Sync is taking longer than usual — showing last good data:' : 'DATA WARNING — not fully live:'}</span>{' '}
    {alerts.map(({ source: s, old }) => `${s.label} (${s.state === 'live' && old ? 'OLD' : s.state.toUpperCase()}${s.lastSuccessAt ? `, last good ${new Date(s.lastSuccessAt).toLocaleString('en-GB')}` : ''})`).join('; ')}
  </div>;
};
export const DataHealthPanel: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const all = useDataHealth();
  // Close on Escape key
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);
  if (!open) return null; const overall = syncPresentation(all); const levelOf = new Map(overall.items.map((i) => [i.source.id, i.level]));
  return createPortal(<div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-label="Data health" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-2xl bg-white p-5 text-slate-900 shadow-2xl">
      <div className="mb-4 flex items-start justify-between gap-4"><div><h3 className="text-lg font-extrabold text-emerald-800">Data Health</h3><p className="text-sm font-semibold">{overall.label}. Required sources must be live before the app says Connected &amp; Live.</p></div>
      <button onClick={onClose} aria-label="Close data health" className="rounded-lg border p-2"><X size={18}/></button></div>
      <div className="space-y-2">{all.map((s) => <div key={s.id} className="grid grid-cols-[1fr_auto] gap-3 rounded-xl border border-slate-200 px-3 py-2 sm:grid-cols-[1.7fr_.55fr_.85fr_.4fr] sm:items-center">
        <div><strong>{s.label}</strong><div className="text-xs text-slate-600">{s.required ? 'Required' : 'Optional'} · {s.message}</div>{s.routeDetail ? <div className="mt-1 break-words text-xs font-semibold text-slate-700">{s.routeDetail}{s.routeCheckedAt ? ` · checked ${new Date(s.routeCheckedAt).toLocaleString('en-GB')}` : ''}</div> : s.shadowDetail && <div className="mt-1 break-words text-xs font-semibold text-slate-700">{s.shadowDetail}{s.shadowCheckedAt ? ` · checked ${new Date(s.shadowCheckedAt).toLocaleString('en-GB')}` : ''}</div>}</div>
        <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-1 text-xs font-extrabold ${s.id === 'tfc' && !s.lastAttemptAt ? 'bg-slate-100 text-slate-700 border-slate-300' : levelOf.get(s.id) === 'syncing' ? 'bg-emerald-50 text-emerald-800 border-emerald-300' : style[s.state]}`}>{levelOf.get(s.id) === 'syncing' ? <RefreshCw size={14} className="animate-spin"/> : s.state === 'live' ? <CheckCircle2 size={14}/> : <AlertTriangle size={14}/>} {s.id === 'tfc' && !s.lastAttemptAt ? 'NOT CHECKED' : levelOf.get(s.id) === 'syncing' ? 'SYNCING' : s.id === 'tfc' && s.state === 'live' ? 'LOADED' : s.state.toUpperCase()}</span>
        <span className="text-xs">{s.lastSuccessAt ? `${s.id === 'tfc' ? 'Last loaded' : 'Last good'}: ${new Date(s.lastSuccessAt).toLocaleString('en-GB')}` : s.id === 'tfc' ? 'No sheet load recorded' : 'No live load recorded'}</span>
        <span className="text-xs font-bold">{s.rowCount == null ? '—' : `${s.rowCount} rows`}</span>
      </div>)}</div>
    </div></div>, document.body);
};
