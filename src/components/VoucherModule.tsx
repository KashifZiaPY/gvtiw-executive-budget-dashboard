import React, { useState, useEffect, useMemo } from 'react';
import { MasterVoucher, INITIAL_MASTER_VOUCHERS, INSTITUTIONAL_BANK_ACCOUNTS, BankAccountKey } from '../data/cashBookData';
import { PaymentApprovalForm } from './PaymentApprovalForm';
import { VoucherEntryModal } from './VoucherEntryModal';
import { CorporateDeleteVoucherModal } from './CorporateDeleteVoucherModal';
import { BankChargeModal, isBankChargeVoucher, BankChargeSavePayload } from './BankChargeModal';
import { formatPKR, toIsoDate, formatPakistaniDate, downloadCSVContent } from '../lib/formatters';
import { notifySyncStatus, formatDeleteErrorMessage } from '../lib/voucherSync';
import { appsScriptPost } from '../lib/appsScriptApi';
import { refreshSwitchedHeadsAfterSave } from '../lib/apiEngine';
import {
  Search,
  Filter,
  FileText,
  Printer,
  Download,
  Eye,
  CreditCard,
  Building2,
  Calendar,
  Layers,
  ArrowUpDown,
  FileSpreadsheet,
  PlusCircle,
  Edit3,
  Trash2,
  Landmark,
  AlertTriangle,
} from 'lucide-react';
import { AccountHeadDisplay } from './AccountHeadTag';
import { PaymentEvidenceButton } from './PaymentEvidenceButton';
import { usePaymentEvidenceIndex, getVoucherEvidenceState } from '../lib/paymentEvidence';
import { activeVouchers, cancelledOriginalAmount, isCancelledVoucher } from '../lib/voucherStatus';

interface VoucherModuleProps {
  darkMode: boolean;
  customGvtiwLogo?: string | null;
  customTevtaLogo?: string | null;
  customGopLogo?: string | null;
  storedPin?: string;
}

export const VoucherModule: React.FC<VoucherModuleProps> = ({
  darkMode,
  customGvtiwLogo,
  customTevtaLogo,
  customGopLogo,
  storedPin,
}) => {
  const getResolvedPin = (): string => {
    if (storedPin && storedPin.trim()) return storedPin.trim();
    try {
      const sessionPin = sessionStorage.getItem('gvtiw_active_session_pin');
      if (sessionPin && sessionPin.trim()) return sessionPin.trim();
    } catch {
      // Safe fallback
    }
    return '';
  };
  const [vouchers, setVouchers] = useState<MasterVoucher[]>(() => {
    try {
      const cached = localStorage.getItem('gvtiw_live_vouchers_v3');
      if (cached) return JSON.parse(cached);
    } catch {}
    return INITIAL_MASTER_VOUCHERS;
  });

  useEffect(() => {
    const handleVoucherUpdate = () => {
      try {
        const cached = localStorage.getItem('gvtiw_live_vouchers_v3');
        if (cached) setVouchers(JSON.parse(cached));
      } catch {}
    };
    window.addEventListener('gvtiw_vouchers_updated', handleVoucherUpdate);
    window.addEventListener('storage', handleVoucherUpdate);
    return () => {
      window.removeEventListener('gvtiw_vouchers_updated', handleVoucherUpdate);
      window.removeEventListener('storage', handleVoucherUpdate);
    };
  }, []);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedAccountFilter, setSelectedAccountFilter] = useState<string>('ALL');
  const [selectedVoucherForPAF, setSelectedVoucherForPAF] = useState<MasterVoucher | null>(null);
  const [showMissingEvidenceOnly, setShowMissingEvidenceOnly] = useState(false);
  const evidenceIndex = usePaymentEvidenceIndex();

  // New & Amend Voucher Modal States
  const [isEntryModalOpen, setIsEntryModalOpen] = useState(false);
  const [voucherToAmend, setVoucherToAmend] = useState<MasterVoucher | null>(null);

  // Bank Charge Modal States
  const [isBankChargeModalOpen, setIsBankChargeModalOpen] = useState(false);
  const [bcVoucherToAmend, setBcVoucherToAmend] = useState<MasterVoucher | null>(null);

  // Corporate Delete Modal States
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [voucherToDelete, setVoucherToDelete] = useState<MasterVoucher | null>(null);
  const [isDeletingVoucher, setIsDeletingVoucher] = useState(false);
  const [deleteErrorMsg, setDeleteErrorMsg] = useState<string | null>(null);

  const handleOpenNewEntry = () => {
    setVoucherToAmend(null);
    setIsEntryModalOpen(true);
  };

  const handleOpenNewBankCharge = () => {
    setBcVoucherToAmend(null);
    setIsBankChargeModalOpen(true);
  };

  const handleInitiateAmend = (v: MasterVoucher) => {
    if (isCancelledVoucher(v)) { alert(`${v.voucherNo} is CANCELLED — Not Paid and cannot be amended.`); return; }
    if (isBankChargeVoucher(v)) {
      setBcVoucherToAmend(v);
      setVoucherToAmend(null);
      setIsEntryModalOpen(false);
      setIsBankChargeModalOpen(true);
    } else {
      setBcVoucherToAmend(null);
      setVoucherToAmend(v);
      setIsBankChargeModalOpen(false);
      setIsEntryModalOpen(true);
    }
  };

  const handleOpenAmend = (v: MasterVoucher) => {
    handleInitiateAmend(v);
  };

  // Strict LIFO Rule: Max Sr No
  const maxExistingSrNo = useMemo(() => {
    return vouchers.reduce((m, v) => (v.srNo > m ? v.srNo : m), 0);
  }, [vouchers]);

  const handleDeleteVoucher = (srNo: number) => {
    if (srNo !== maxExistingSrNo) {
      alert(
        `⚠️ STRICT LIFO CASH BOOK SEQUENCE INTEGRITY RULE:\n\nOnly the latest voucher (Sr. #${maxExistingSrNo}) can be deleted first as per Google Sheet Cash Book sequential rules.\n\nVoucher #${srNo} cannot be deleted out of sequence.`
      );
      return;
    }

    const targetVoucher = vouchers.find((v) => v.srNo === srNo);
    if (!targetVoucher) return;
    if (isCancelledVoucher(targetVoucher)) {
      alert(`${targetVoucher.voucherNo} is CANCELLED — Not Paid: a permanent audit record. It cannot be deleted, and a cancelled latest voucher locks LIFO deletion beneath it.`);
      return;
    }

    setDeleteErrorMsg(null);
    setVoucherToDelete(targetVoucher);
    setIsDeleteModalOpen(true);
  };

  const executeCorporateDelete = async () => {
    if (!voucherToDelete) return;
    const targetSrNo = voucherToDelete.srNo;
    const targetVoucher = voucherToDelete;

    setIsDeletingVoucher(true);
    setDeleteErrorMsg(null);

    // 1. Dispatch deleteLastVoucher to Google Apps Script Web App FIRST
    try {
      // Parameters nest inside `data`, so the server now receives srNo
      // and its strict-LIFO check on the latest voucher actually runs
      // (the old flat body arrived blank server-side).
      const response = await appsScriptPost(
        'deleteLastVoucher',
        {
          srNo: targetSrNo,
          voucherNo: targetVoucher.voucherNo,
          bankAccount: targetVoucher.bankAccount,
          accountHead: targetVoucher.accountHead,
          chequeAmountNet: targetVoucher.chequeAmountNet,
        },
        { pin: getResolvedPin() }
      );

      if (!response.ok) {
        setIsDeletingVoucher(false);
        setDeleteErrorMsg('❌ Not deleted — server error: Network response was not ok');
        notifySyncStatus('failed');
        return;
      }

      const json = response.json;

      if (!json?.success) {
        setIsDeletingVoucher(false);
        const errMsg = json?.message || json?.error || 'Server rejected deletion request.';
        const lower = errMsg.toLowerCase();
        let code = json?.code;
        if (!code) {
          if (lower.includes('unauthorized') || lower.includes('pin') || lower.includes('password')) {
            code = 'AUTH_FAILED';
          } else if (lower.includes('quota') || lower.includes('rate limit')) {
            code = 'QUOTA_EXCEEDED';
          } else {
            code = 'SERVER_ERROR';
          }
        }
        setDeleteErrorMsg(formatDeleteErrorMessage({ success: false, code, message: errMsg }));
        notifySyncStatus('failed');
        return;
      }

      // 2. Success: Only mutate local state if Google Apps Script returned success: true
      const updated = vouchers.filter((v) => v.srNo !== targetSrNo);
      setVouchers(updated);
      try {
        localStorage.setItem('gvtiw_live_vouchers_v3', JSON.stringify(updated));
        let deletedSerials: number[] = [];
        const delRaw = localStorage.getItem('gvtiw_deleted_serials_v3');
        if (delRaw) {
          try {
            const parsed = JSON.parse(delRaw);
            if (Array.isArray(parsed)) deletedSerials = parsed;
          } catch {}
        }
        if (!deletedSerials.includes(targetSrNo)) {
          deletedSerials.push(targetSrNo);
        }
        localStorage.setItem('gvtiw_deleted_serials_v3', JSON.stringify(deletedSerials));

        // Reverse expenditure on account head in local store if present
        try {
          const accRaw = localStorage.getItem('gvtiw_accounts_store_v30');
          if (accRaw) {
            const accList = JSON.parse(accRaw);
            if (Array.isArray(accList)) {
              const headCode = targetVoucher.accountHead.split('-')[0].trim();
              const acc = accList.find((a: any) => a.code === headCode || targetVoucher.accountHead.includes(a.code));
              if (acc) {
                const amtToDeduct = targetVoucher.billAmtExclTax || targetVoucher.billAmountGross || targetVoucher.chequeAmountNet || 0;
                acc.payments = Math.max(0, acc.payments - amtToDeduct);
                acc.balance = acc.opening + (acc.reappr || 0) + (acc.receipts || 0) - acc.payments;
                localStorage.setItem('gvtiw_accounts_store_v30', JSON.stringify(accList));
              }
            }
          }
        } catch {}

        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('gvtiw_vouchers_updated'));
          window.dispatchEvent(new Event('storage'));
        }
      } catch {}

      if (voucherToAmend?.srNo === targetSrNo) {
        setVoucherToAmend(null);
        setIsEntryModalOpen(false);
      }

      notifySyncStatus('connected');
      // Background fresh heads read; never blocks or undoes the delete.
      void refreshSwitchedHeadsAfterSave();
      setIsDeletingVoucher(false);
      setIsDeleteModalOpen(false);
      setVoucherToDelete(null);
      setDeleteErrorMsg(null);
    } catch (err: any) {
      setIsDeletingVoucher(false);
      setDeleteErrorMsg(formatDeleteErrorMessage(null, true));
      notifySyncStatus('failed');
    }
  };

  const handleSaveVoucher = async (
    savedVoucher: MasterVoucher,
    isAmend: boolean
  ): Promise<{ success: boolean; code?: string; message?: string }> => {
    try {
      const activePin = getResolvedPin();

      const todayISO = new Date().toISOString().split('T')[0];
      const isoBillDate = toIsoDate(savedVoucher.billDate) || toIsoDate(savedVoucher.chequeDate) || todayISO;
      const pakBillDate = formatPakistaniDate(savedVoucher.billDate) || formatPakistaniDate(isoBillDate);
      const isoChequeDate = toIsoDate(savedVoucher.chequeDate) || isoBillDate;
      const pakChequeDate = formatPakistaniDate(savedVoucher.chequeDate) || pakBillDate;

      const params: Record<string, any> = {
        mode: isAmend ? 'amend' : 'new',
        srNo: isAmend ? savedVoucher.srNo : null,
        bankHead: savedVoucher.bankAccount,
        bankAccount: savedVoucher.bankAccount,
        payeeName: savedVoucher.payeeName,
        billNo: savedVoucher.billNo,
        billDate: isoBillDate,
        billDateIso: isoBillDate,
        billDatePak: pakBillDate,
        billDateFormatted: pakBillDate,
        billAmtExclTax: savedVoucher.billAmtExclTax ?? savedVoucher.billAmountGross,
        billAmount: savedVoucher.billAmtExclTax ?? savedVoucher.billAmountGross,
        billAmountGross: savedVoucher.billAmountGross,
        saleTax: savedVoucher.gstAmount || 0,
        gstAmount: savedVoucher.gstAmount || 0,
        praTaxOnBill: savedVoucher.praTaxOnBill || 0,
        praTax: savedVoucher.praTaxOnBill || 0,
        chequeNo: savedVoucher.chequeNoNet,
        chequeNoNet: savedVoucher.chequeNoNet,
        chequeDate: isoChequeDate,
        chequeDateNet: isoChequeDate,
        chequeDateIso: isoChequeDate,
        chequeDatePak: pakChequeDate,
        chequeDateFormatted: pakChequeDate,
        chqDate: isoChequeDate,
        date: isoChequeDate,
        chequeAmt: savedVoucher.chequeAmountNet,
        chequeAmtNet: savedVoucher.chequeAmountNet,
        chequeNoIncomeTax: savedVoucher.chequeNoIncomeTax || '0',
        incomeTaxAmt: savedVoucher.incomeTaxAmount || 0,
        incomeTax: savedVoucher.incomeTaxAmount || 0,
        chequeNoPRATax: savedVoucher.chequeNoPra || '0',
        praTaxAmt: savedVoucher.praAmount || 0,
        accountHead: savedVoucher.accountHead,
        narration: savedVoucher.description,
        description: savedVoucher.description,
      };

      // Single POST, parameters nested in `data`; no GET, no retry —
      // a save whose outcome is unknown is never sent twice.
      const postRes = await appsScriptPost('submitNewVoucher', params, { pin: activePin });

      if (!postRes.ok) {
        notifySyncStatus('failed');
        return { success: false, code: 'NETWORK_ERROR', message: 'Network response was not ok' };
      }

      const json: any = postRes.json;
      if (json?.success) {
        setVouchers((prev) => {
          let updated: MasterVoucher[];
          if (isAmend) {
            updated = prev.map((v) => (v.srNo === savedVoucher.srNo ? savedVoucher : v));
          } else {
            updated = [savedVoucher, ...prev];
          }
          try {
            localStorage.setItem('gvtiw_live_vouchers_v3', JSON.stringify(updated));
            if (typeof window !== 'undefined') window.dispatchEvent(new Event('gvtiw_vouchers_updated'));
          } catch {}
          return updated;
        });

        notifySyncStatus('connected');
        // Background fresh heads read; the confirmed save stands even
        // if that read fails (Data Health goes loudly stale instead).
        void refreshSwitchedHeadsAfterSave();
        return { success: true, message: json.message };
      } else {
        const errMsg = json?.message || json?.error || 'Server rejected save.';
        const lower = errMsg.toLowerCase();
        let code = json?.code;
        if (!code) {
          if (lower.includes('unauthorized') || lower.includes('pin') || lower.includes('password')) code = 'AUTH_FAILED';
          else if (lower.includes('quota')) code = 'QUOTA_EXCEEDED';
          else code = 'SERVER_ERROR';
        }
        notifySyncStatus('failed');
        return { success: false, code, message: errMsg };
      }
    } catch (err: any) {
      notifySyncStatus('failed');
      return { success: false, code: 'NETWORK_ERROR', message: err.message || 'Network error' };
    }
  };

  const handleSaveBankCharge = async (
    payload: BankChargeSavePayload
  ): Promise<{ success: boolean; code?: string; message?: string }> => {
    const { accountKey, bankFullName, amount, date, memo, accountHead, isAmend, srNo, voucherNo } = payload;
    const targetSrNo = isAmend && srNo ? srNo : maxExistingSrNo + 1;
    const targetDateIso = toIsoDate(date) || new Date().toISOString().split('T')[0];
    const year = new Date(targetDateIso).getFullYear();
    const targetVoucherNo =
      isAmend && (voucherNo || bcVoucherToAmend?.voucherNo)
        ? (voucherNo || bcVoucherToAmend?.voucherNo!)
        : `BC-${year}/${targetSrNo}`;

    const newVoucherObj: MasterVoucher = {
      srNo: targetSrNo,
      voucherNo: targetVoucherNo,
      payeeName: 'BANK CHARGES',
      ntnCnic: 'N/A',
      billNo: 'DIRECT DEBIT',
      billDate: date,
      accountHead: accountHead,
      billAmountGross: amount,
      billAmtExclTax: amount,
      chequeNoNet: 'DIRECT DEBIT',
      chequeDate: date,
      chequeAmountNet: amount,
      gstAmount: 0,
      praAmount: 0,
      chequeNoPra: '0',
      incomeTaxAmount: 0,
      chequeNoIncomeTax: '0',
      description: memo ? memo.trim() : 'Bank Service Charges & Govt Taxes (Direct Debit)',
      entryStatus: 'ACTIVE',
      timestamp: new Date().toISOString(),
      bankAccount: bankFullName || `Bank Account (${accountKey})`,
      preEntryBalance: 0,
    };

    try {
      const activePin = getResolvedPin();

      const isoBcDate = toIsoDate(date) || date;
      const pakBcDate = formatPakistaniDate(date);

      const params: Record<string, any> = isAmend
        ? {
            mode: 'amend',
            srNo: targetSrNo,
            bankHead: bankFullName,
            bankAccount: bankFullName,
            payeeName: 'Bank Charges',
            billNo: 'BC',
            billDate: isoBcDate,
            billDateIso: isoBcDate,
            billDatePak: pakBcDate,
            billDateFormatted: pakBcDate,
            billAmtExclTax: amount,
            billAmount: amount,
            billAmountGross: amount,
            saleTax: 0,
            gstAmount: 0,
            praTaxOnBill: 0,
            praTax: 0,
            chequeNo: 'Direct Debit',
            chequeNoNet: 'Direct Debit',
            chequeDate: isoBcDate,
            chequeDateNet: isoBcDate,
            chequeDateIso: isoBcDate,
            chequeDatePak: pakBcDate,
            chequeDateFormatted: pakBcDate,
            chqDate: isoBcDate,
            date: isoBcDate,
            chequeAmt: amount,
            chequeAmtNet: amount,
            chequeNoIncomeTax: '0',
            incomeTaxAmt: 0,
            incomeTax: 0,
            chequeNoPRATax: '0',
            praTaxAmt: 0,
            accountHead: accountHead,
            narration: memo,
            description: memo,
          }
        : {
            mode: 'new',
            srNo: targetSrNo,
            bank: bankFullName,
            bankAccount: bankFullName,
            date: isoBcDate,
            amt: amount,
            amount: amount,
            narr: memo || 'Bank Charges / SMS / FED Charges',
            memo: memo || 'Bank Charges / SMS / FED Charges',
            accountHead: accountHead,
          };

      const actionName = isAmend ? 'submitNewVoucher' : 'recordDirectBankCharge';

      // Single POST, parameters nested in `data`; no GET, no retry.
      const postRes = await appsScriptPost(actionName, params, { pin: activePin });

      if (!postRes.ok) {
        notifySyncStatus('failed');
        return { success: false, code: 'NETWORK_ERROR', message: 'Network response was not ok' };
      }

      const json: any = postRes.json;
      if (json?.success) {
        setVouchers((prev) => {
          let updated: MasterVoucher[];
          if (isAmend) {
            updated = prev.map((v) => (v.srNo === targetSrNo ? newVoucherObj : v));
          } else {
            updated = [newVoucherObj, ...prev];
          }
          try {
            localStorage.setItem('gvtiw_live_vouchers_v3', JSON.stringify(updated));
            if (typeof window !== 'undefined') window.dispatchEvent(new Event('gvtiw_vouchers_updated'));
          } catch {}
          return updated;
        });

        setIsBankChargeModalOpen(false);
        setBcVoucherToAmend(null);
        notifySyncStatus('connected');
        // Background fresh heads read; the confirmed save stands even
        // if that read fails (Data Health goes loudly stale instead).
        void refreshSwitchedHeadsAfterSave();
        return { success: true, message: json.message };
      } else {
        const errMsg = json?.message || json?.error || 'Server rejected bank charge save.';
        const lower = errMsg.toLowerCase();
        let code = json?.code;
        if (!code) {
          if (lower.includes('unauthorized') || lower.includes('pin') || lower.includes('password')) code = 'AUTH_FAILED';
          else if (lower.includes('quota')) code = 'QUOTA_EXCEEDED';
          else code = 'SERVER_ERROR';
        }
        notifySyncStatus('failed');
        return { success: false, code, message: errMsg };
      }
    } catch (err: any) {
      notifySyncStatus('failed');
      return { success: false, code: 'NETWORK_ERROR', message: err.message || 'Network error' };
    }
  };

  // Sorting
  const [sortBy, setSortBy] = useState<'srNo' | 'amount' | 'date'>('srNo');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');

  // Filtered & Sorted vouchers
  const filteredVouchers = useMemo(() => {
    return vouchers
      .filter((v) => {
        if (selectedAccountFilter !== 'ALL' && !v.bankAccount.includes(selectedAccountFilter)) {
          return false;
        }
        if (showMissingEvidenceOnly && evidenceIndex.records) {
          const evState = getVoucherEvidenceState(v, evidenceIndex.records);
          if (evState.state === 'complete' || evState.state === 'none') {
            return false;
          }
        }
        if (searchTerm) {
          const t = searchTerm.toLowerCase();
          const matchesNo = v.voucherNo.toLowerCase().includes(t);
          const matchesPayee = v.payeeName.toLowerCase().includes(t);
          const matchesHead = v.accountHead.toLowerCase().includes(t);
          const matchesDesc = v.description.toLowerCase().includes(t);
          // CANCELLED: nothing was paid, so no cheque text (net/PRA/WHT)
          // may find it as if a cheque existed; number, payee, head,
          // description, bill, status and the original amount still do.
          const cancelled = isCancelledVoucher(v);
          const matchesCheque = !cancelled && v.chequeNoNet.toLowerCase().includes(t);
          const matchesChequePra = !cancelled && (v.chequeNoPra || '').toLowerCase().includes(t);
          const matchesChequeWht = !cancelled && (v.chequeNoIncomeTax || '').toLowerCase().includes(t);
          const matchesNtn = v.ntnCnic.toLowerCase().includes(t);
          const matchesBill = (v.billNo || '').toLowerCase().includes(t);
          const matchesBillDate = (v.billDate || '').toLowerCase().includes(t);
        const matchesStatus = (isCancelledVoucher(v) ? 'cancelled — not paid' : (v.entryStatus || '').toLowerCase()).includes(t);
          // Amount search: the query's digits (commas/spaces ignored) must equal an
          // amount on the voucher — gross, net paid, PRA, income tax (WHT) or GST.
          // CANCELLED matches its original amount only: a net/tax/GST figure
          // was never paid or deducted, so it must not find the row.
          const queryDigits = searchTerm.replace(/[\s,]/g, '');
          const matchesAmount =
            /^\d+$/.test(queryDigits) &&
            (cancelled ? [cancelledOriginalAmount(v)] : [v.billAmountGross, v.chequeAmountNet, v.praAmount, v.incomeTaxAmount, v.gstAmount]).some(
              (amt) => Number(amt) > 0 && String(Math.round(Number(amt))) === queryDigits
            );
          if (!matchesNo && !matchesPayee && !matchesHead && !matchesDesc && !matchesCheque && !matchesChequePra && !matchesChequeWht && !matchesNtn && !matchesBill && !matchesBillDate && !matchesStatus && !matchesAmount) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        let diff = 0;
        if (sortBy === 'srNo') diff = a.srNo - b.srNo;
        // Amount sort is Net Paid: a CANCELLED row paid nothing, so it
        // sorts as 0, never ranked among payments by its stored net.
        else if (sortBy === 'amount') diff = (isCancelledVoucher(a) ? 0 : a.chequeAmountNet) - (isCancelledVoucher(b) ? 0 : b.chequeAmountNet);
        else if (sortBy === 'date') diff = new Date(a.chequeDate).getTime() - new Date(b.chequeDate).getTime();
        return sortOrder === 'asc' ? diff : -diff;
      });
  }, [vouchers, searchTerm, selectedAccountFilter, sortBy, sortOrder, showMissingEvidenceOnly, evidenceIndex.records]);

  // Vouchers with at least one real cheque slot still missing its signed copy.
  const missingEvidenceCount = useMemo(() => {
    const recs = evidenceIndex.records;
    if (!recs) return null;
    return vouchers.filter((v) => {
      const st = getVoucherEvidenceState(v, recs);
      return st.state === 'missing' || st.state === 'partial';
    }).length;
  }, [vouchers, evidenceIndex.records]);

  // Aggregate Metrics — active only; the retained CANCELLED row spends nothing.
  const cancelledCount = vouchers.filter(isCancelledVoucher).length;
  const totalGrossClaimed = useMemo(() => activeVouchers(vouchers).reduce((sum, v) => sum + v.billAmountGross, 0), [vouchers]);
  const totalNetDisbursed = useMemo(() => activeVouchers(vouchers).reduce((sum, v) => sum + v.chequeAmountNet, 0), [vouchers]);
  const totalPraTax = useMemo(() => activeVouchers(vouchers).reduce((sum, v) => sum + v.praAmount, 0), [vouchers]);
  const totalIncomeTax = useMemo(() => activeVouchers(vouchers).reduce((sum, v) => sum + v.incomeTaxAmount, 0), [vouchers]);

  // Export CSV
  const handleExportCSV = () => {
    const headers = [
      'Sr No',
      'Voucher No',
      'Payee Name',
      'NTN/CNIC',
      'Bill No',
      'Bill Date',
      'Account Head',
      'Bill Gross Amount',
      'Net Cheque No',
      'Net Cheque Amount',
      'PRA Tax Amount',
      'PRA Cheque No',
      'Income Tax Amount',
      'Income Tax Cheque No',
      'Narration',
      'Bank Account',
      'Status',
    ];

    // Audit registry export: a CANCELLED row stays, but EVERY money and
    // cheque cell is truly blank — gross included. A numeric gross, even
    // beside a clear status, is silently counted by a manual spreadsheet
    // SUM of that column; blank cells cannot be. The original amount is
    // not lost: it rides as labelled Narration text (the CashBook dim-row
    // pattern), and Status says CANCELLED — Not Paid.
    const rows = filteredVouchers.map((v) => {
      const cancelled = isCancelledVoucher(v);
      const narration = cancelled
        ? `CANCELLED — Not Paid · Original voucher amount Rs. ${cancelledOriginalAmount(v).toLocaleString('en-US', { maximumFractionDigits: 2 })} · ${v.description}`
        : v.description;
      return [
        v.srNo,
        `"${v.voucherNo}"`,
        `"${v.payeeName}"`,
        `"${v.ntnCnic}"`,
        `"${v.billNo}"`,
        v.billDate,
        `"${v.accountHead}"`,
        cancelled ? '' : v.billAmountGross,
        cancelled ? '' : `"${v.chequeNoNet}"`,
        cancelled ? '' : v.chequeAmountNet,
        cancelled ? '' : v.praAmount,
        cancelled ? '' : `"${v.chequeNoPra}"`,
        cancelled ? '' : v.incomeTaxAmount,
        cancelled ? '' : `"${v.chequeNoIncomeTax}"`,
        `"${narration.replace(/"/g, '""')}"`,
        `"${v.bankAccount}"`,
        cancelled ? '"CANCELLED — Not Paid"' : `"${v.entryStatus || ''}"`,
      ];
    });

    const csvContent =
      [
        '"Source: Master Voucher → Master Vouchers Export"',
        headers.join(','),
        ...rows.map((e) => e.join(',')),
        '"e-CashBook & Voucher System developed by MKZ for institute 33028"',
      ].join('\n');
    downloadCSVContent(csvContent, `GVTIW_Master_Vouchers_Export_${new Date().toISOString().slice(0, 10)}.csv`);
  };

  return (
    <div className="space-y-6">
      
      {/* ------------------------------------------------------------- */}
      {/* 1. TOP SUMMARY BANNER & METRIC CARDS                           */}
      {/* ------------------------------------------------------------- */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        
        {/* Total Vouchers Recorded */}
        <div className={`p-4 rounded-xl border transition-all ${
          darkMode ? 'bg-[#0a2b21] border-slate-700/80 text-white' : 'bg-white border-slate-200 text-slate-900 shadow-sm'
        }`}>
          <div className="flex items-center justify-between text-slate-400 text-xs font-bold uppercase mb-1">
            <span>Total Vouchers</span>
            <FileSpreadsheet className="w-4 h-4 text-blue-400" />
          </div>
          <p className="text-xl sm:text-2xl font-black font-mono text-blue-400">
            {vouchers.length} <span className="text-xs font-normal text-slate-400">Entries</span>
          </p>
          <p className="text-[11px] text-slate-400 mt-1">Master Registry FY 2026-27{cancelledCount ? ` · ${cancelledCount} cancelled` : ''}</p>
        </div>

        {/* Net Cheques Disbursed */}
        <div className={`p-4 rounded-xl border transition-all ${
          darkMode ? 'bg-[#0a2b21] border-slate-700/80 text-white' : 'bg-white border-slate-200 text-slate-900 shadow-sm'
        }`}>
          <div className="flex items-center justify-between text-slate-400 text-xs font-bold uppercase mb-1">
            <span>Net Paid via Cheques</span>
            <CreditCard className="w-4 h-4 text-emerald-400" />
          </div>
          <p className="text-xl sm:text-2xl font-black font-mono text-emerald-400">
            {formatPKR(totalNetDisbursed, false)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">Direct Vendor Net Disbursed</p>
        </div>

        {/* PRA Punjab Sales Tax Deducted */}
        <div className={`p-4 rounded-xl border transition-all ${
          darkMode ? 'bg-[#0a2b21] border-slate-700/80 text-white' : 'bg-white border-slate-200 text-slate-900 shadow-sm'
        }`}>
          <div className="flex items-center justify-between text-slate-400 text-xs font-bold uppercase mb-1">
            <span>PRA Tax Deductions</span>
            <Building2 className="w-4 h-4 text-amber-400" />
          </div>
          <p className="text-xl sm:text-2xl font-black font-mono text-amber-400">
            {formatPKR(totalPraTax, false)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">Dedicated PRA Cheques Drawn</p>
        </div>

        {/* Withholding Income Tax Deducted */}
        <div className={`p-4 rounded-xl border transition-all ${
          darkMode ? 'bg-[#0a2b21] border-slate-700/80 text-white' : 'bg-white border-slate-200 text-slate-900 shadow-sm'
        }`}>
          <div className="flex items-center justify-between text-slate-400 text-xs font-bold uppercase mb-1">
            <span>Income Tax (WHT)</span>
            <Building2 className="w-4 h-4 text-rose-400" />
          </div>
          <p className="text-xl sm:text-2xl font-black font-mono text-rose-400">
            {formatPKR(totalIncomeTax, false)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">Federal Tax FBR Deductions</p>
        </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* 2. SEARCH & ACCOUNT FILTER BAR                                 */}
      {/* ------------------------------------------------------------- */}
      <div className={`p-4 rounded-xl border flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 ${
        darkMode ? 'bg-[#0c2f23] border-slate-700/90 text-white' : 'bg-white border-slate-300 text-slate-900 shadow-sm'
      }`}>
        {/* Search Input */}
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search by Voucher# (NS-JUL26-001), Payee, Head, Cheque#, Amount, or Narration..."
            className={`w-full pl-9 pr-3 py-2 text-xs rounded-lg border outline-none transition-all ${
              darkMode
                ? 'bg-slate-900/90 border-slate-700 text-white placeholder-slate-500 focus:border-blue-400'
                : 'bg-slate-50 border-slate-300 text-slate-900 placeholder-slate-400 focus:border-blue-600'
            }`}
          />
        </div>

        {/* Bank Account Filter Dropdown */}
        <div className="flex items-center gap-2">
          <select
            value={selectedAccountFilter}
            onChange={(e) => setSelectedAccountFilter(e.target.value)}
            className={`px-3 py-2 text-xs rounded-lg border outline-none font-medium cursor-pointer transition-all ${
              darkMode
                ? 'bg-slate-900 border-slate-700 text-slate-200'
                : 'bg-slate-50 border-slate-300 text-slate-800'
            }`}
          >
            <option value="ALL">All Bank Accounts ({vouchers.length})</option>
            <option value="Non Salary">Non-Salary Account</option>
            <option value="Pupil Funds">Pupil Funds Account</option>
            <option value="Short Course">Short Course Account</option>
            <option value="AAA">AAA Revolving Account</option>
            <option value="Fee Collection">Fee Collection Account</option>
            <option value="Securities">Securities Account</option>
          </select>

          <button
            onClick={handleExportCSV}
            className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs rounded-lg flex items-center gap-1.5 border border-slate-700 shadow-xs transition-all cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-blue-400" />
            <span className="hidden sm:inline">Export CSV</span>
          </button>

          <button
            onClick={() => setShowMissingEvidenceOnly((x) => !x)}
            title="Show only vouchers with a signed cheque copy still missing"
            className={`px-3.5 py-2 font-bold text-xs rounded-lg flex items-center gap-1.5 border shadow-xs transition-all cursor-pointer ${
              showMissingEvidenceOnly
                ? 'bg-rose-600 hover:bg-rose-500 text-white border-rose-600'
                : 'bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-800'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Missing evidence{missingEvidenceCount !== null ? ` (${missingEvidenceCount})` : ''}</span>
          </button>
        </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* 3. MASTER VOUCHER TABLE                                        */}
      {/* ------------------------------------------------------------- */}
      <div className={`rounded-xl border overflow-hidden shadow-xl ${
        darkMode ? 'bg-[#0a2b21] border-slate-700' : 'bg-white border-slate-300'
      }`}>
        <div className="overflow-auto max-h-[70dvh]">
          <table className="w-full text-xs text-left border-collapse min-w-[1050px]">
            <thead className="bg-slate-900 text-white font-extrabold text-[11px] uppercase tracking-wider border-b border-slate-800">
              <tr>
                <th className="sticky top-0 z-10 bg-slate-900 py-3 px-2 text-center w-14 border-r border-slate-800 border-b border-slate-800">Sr.#</th>
                <th className="sticky top-0 z-10 bg-slate-900 py-3 px-3 border-r border-slate-800 border-b border-slate-800">Voucher No.</th>
                <th className="sticky top-0 z-10 bg-slate-900 py-3 px-3 border-r border-slate-800 border-b border-slate-800">Payee & Bill Particulars</th>
                <th className="sticky top-0 z-10 bg-slate-900 py-3 px-3 border-r border-slate-800 border-b border-slate-800">Budget Account Head</th>
                <th className="sticky top-0 z-10 bg-slate-900 py-3 px-3 text-right border-r border-slate-800 border-b border-slate-800">Gross (PKR)</th>
                <th className="sticky top-0 z-10 bg-slate-900 py-3 px-3 text-center border-r border-slate-800 border-b border-slate-800">Net Cheque #</th>
                <th className="sticky top-0 z-10 bg-slate-900 py-3 px-3 text-right border-r border-slate-800 border-b border-slate-800">Net Paid (PKR)</th>
                <th className="sticky top-0 z-10 bg-slate-900 py-3 px-3 text-center border-r border-slate-800 border-b border-slate-800">Tax Deductions</th>
                <th className="sticky top-0 z-10 bg-slate-900 py-3 px-3 text-center border-b border-slate-800">Action / Sanction</th>
              </tr>
            </thead>
            <tbody className={`divide-y font-sans ${darkMode ? 'divide-slate-800' : 'divide-slate-200'}`}>
              {filteredVouchers.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-500 italic">
                    No matching vouchers found in Master Registry.
                  </td>
                </tr>
              ) : (
                filteredVouchers.map((v, idx) => {
                  const isEven = idx % 2 === 0;
                  const hasPra = v.praAmount > 0;
                  const hasWht = v.incomeTaxAmount > 0;
                  const cancelled = isCancelledVoucher(v);

                  return (
                    <tr
                      key={v.voucherNo}
                      className={`transition-colors hover:bg-blue-500/10 ${cancelled ? 'opacity-75 ' : ''}${
                        isEven
                          ? darkMode
                            ? 'bg-[#0a2b21]'
                            : 'bg-white'
                          : darkMode
                          ? 'bg-[#082018]'
                          : 'bg-slate-50/70'
                      }`}
                    >
                      {/* Sr.# */}
                      <td className="py-3 px-2 text-center font-mono font-bold text-slate-400 border-r border-slate-700/50">
                        {v.srNo}
                      </td>

                      {/* Voucher Serial & Date */}
                      <td className="py-3 px-3 border-r border-slate-700/50">
                        <span className="font-extrabold font-mono text-blue-400 block text-xs">
                          {v.voucherNo}
                        </span>
                        <span className="text-[10px] text-slate-400 block font-mono">
                          {v.chequeDate || v.billDate}
                        </span>
                        {cancelled && <span className="mt-1 inline-block rounded-full border border-rose-500 bg-rose-100 px-2 py-0.5 text-[9px] font-black tracking-wide text-rose-800">CANCELLED — Not Paid</span>}
                      </td>

                      {/* Payee Particulars */}
                      <td className="py-3 px-3 border-r border-slate-700/50">
                        <span className={`font-bold block ${darkMode ? 'text-white' : 'text-slate-900'}`}>
                          {v.payeeName}
                        </span>
                        <span className="text-[10px] text-slate-400 block line-clamp-1 italic" title={v.description}>
                          {v.description}
                        </span>
                        <div className="flex items-center gap-2 text-[9px] text-slate-500 font-mono mt-0.5">
                          {v.ntnCnic && <span>NTN: {v.ntnCnic}</span>}
                          {v.billNo && <span>Bill#: {v.billNo}</span>}
                        </div>
                      </td>

                      {/* Account Head */}
                      <td className="py-3 px-3 border-r border-slate-700/50">
                        <AccountHeadDisplay head={v.accountHead} />
                        <span className="text-[10px] text-slate-400 block truncate">
                          {v.bankAccount.replace('Payment of ', '').replace(' For 2026-2027', '')}
                        </span>
                      </td>

                      {/* Gross Amount. CANCELLED: dim original amount with its
                          own label — audit detail, never a claimed figure. */}
                      <td className="py-3 px-3 text-right font-mono font-bold text-slate-400 border-r border-slate-700/50">
                        {cancelled ? (
                          <>
                            <span className="block italic font-medium text-slate-500">{formatPKR(cancelledOriginalAmount(v), false)}</span>
                            <span className="block text-[9px] font-sans font-bold uppercase tracking-wide text-slate-500">Original — not paid</span>
                          </>
                        ) : formatPKR(v.billAmountGross, false)}
                      </td>

                      {/* Net Cheque # — blank when CANCELLED: no cheque was paid. */}
                      <td className="py-3 px-3 text-center font-mono font-bold text-slate-300 border-r border-slate-700/50 text-[11px]">
                        {cancelled ? '' : v.chequeNoNet}
                      </td>

                      {/* Net Paid Amount — blank when CANCELLED, never green. */}
                      <td className="py-3 px-3 text-right font-mono font-black text-emerald-400 border-r border-slate-700/50 text-xs">
                        {cancelled ? '' : formatPKR(v.chequeAmountNet, false)}
                      </td>

                      {/* Tax Deductions Column */}
                      <td className="py-3 px-3 text-center border-r border-slate-700/50">
                        {cancelled ? '' : hasPra || hasWht ? (
                          <div className="flex flex-col items-center gap-0.5 text-[10px] font-mono">
                            {hasWht && (
                              <span className="text-rose-400 font-bold">
                                WHT: {formatPKR(v.incomeTaxAmount, false)}
                              </span>
                            )}
                            {hasPra && (
                              <span className="text-amber-400 font-bold">
                                PRA: {formatPKR(v.praAmount, false)}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[10px] text-slate-500 font-mono">Nil (0)</span>
                        )}
                      </td>

                      {/* Action Buttons: View PAF, Amend, & LIFO Delete */}
                      <td className="py-3 px-3 text-center">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                          {cancelled ? (
                            <span className="text-[10px] font-black text-rose-600" title="Retained for audit only — no PAF, evidence, amend, delete or re-cancel">Audit record only</span>
                          ) : (<>
                          <button
                            onClick={() => setSelectedVoucherForPAF(v)}
                            className="px-2.5 py-1.5 bg-blue-600 hover:bg-blue-500 text-white font-bold text-[10px] rounded-lg shadow-xs flex items-center gap-1 transition-all cursor-pointer"
                            title="View & Print Official PAF (N'Sheet)"
                          >
                            <FileText className="w-3 h-3 text-amber-300" />
                            <span>PAF</span>
                          </button>
                          <PaymentEvidenceButton voucher={v} />
                          <button
                            onClick={() => handleInitiateAmend(v)}
                            className={`px-2.5 py-1.5 text-white font-bold text-[10px] rounded-lg shadow-xs flex items-center gap-1 transition-all cursor-pointer ${
                              isBankChargeVoucher(v)
                                ? 'bg-amber-600 hover:bg-amber-700'
                                : 'bg-indigo-600 hover:bg-indigo-500'
                            }`}
                            title={
                              isBankChargeVoucher(v)
                                ? `Amend Bank Charge #${v.srNo} (Direct Debit Dialogue)`
                                : `Amend Voucher #${v.srNo}`
                            }
                          >
                            <Edit3 className="w-3 h-3 text-white" />
                            <span>{isBankChargeVoucher(v) ? 'Amend Charge' : 'Amend'}</span>
                          </button>
                          {v.srNo === maxExistingSrNo && (
                            <button
                              onClick={() => handleDeleteVoucher(v.srNo)}
                              className="px-2.5 py-1.5 bg-rose-700 hover:bg-rose-600 text-white font-bold text-[10px] rounded-lg shadow-xs flex items-center gap-1 transition-all cursor-pointer"
                              title="Delete Latest Voucher (Strict LIFO Rule)"
                            >
                              <Trash2 className="w-3 h-3 text-rose-200" />
                              <span>Delete</span>
                            </button>
                          )}
                          {/* No row cancel button: the one door is Admin Operations → More → Cancel Unpaid Voucher (exact number). */}
                          </>)}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* 4. MODAL: PAYMENT APPROVAL FORM (PAF) POPUP                    */}
      {/* ------------------------------------------------------------- */}
      {selectedVoucherForPAF && (
        <PaymentApprovalForm
          voucher={selectedVoucherForPAF}
          onClose={() => setSelectedVoucherForPAF(null)}
          isModal={true}
          customGvtiwLogo={customGvtiwLogo}
          customTevtaLogo={customTevtaLogo}
          customGopLogo={customGopLogo}
        />
      )}

      {/* ------------------------------------------------------------- */}
      {/* 5. MODAL: VOUCHER ENTRY & AMEND FORM                          */}
      {/* ------------------------------------------------------------- */}
      <VoucherEntryModal
        isOpen={isEntryModalOpen}
        onClose={() => {
          setIsEntryModalOpen(false);
          setVoucherToAmend(null);
        }}
        voucherToAmend={voucherToAmend}
        onSaveVoucher={handleSaveVoucher}
        onDeleteVoucher={handleDeleteVoucher}
        existingVouchers={vouchers}
        customGvtiwLogo={customGvtiwLogo}
        customTevtaLogo={customTevtaLogo}
        customGopLogo={customGopLogo}
        onSwitchToBankChargeAmend={handleInitiateAmend}
        storedPin={getResolvedPin()}
      />

      {/* ------------------------------------------------------------- */}
      {/* 5.5 MODAL: DIRECT BANK CHARGE ENTRY & AMEND FORM              */}
      {/* ------------------------------------------------------------- */}
      <BankChargeModal
        isOpen={isBankChargeModalOpen}
        onClose={() => {
          setIsBankChargeModalOpen(false);
          setBcVoucherToAmend(null);
        }}
        voucherToAmend={bcVoucherToAmend}
        maxExistingSrNo={maxExistingSrNo}
        onSaveBankCharge={handleSaveBankCharge}
        darkMode={darkMode}
      />

      {/* ------------------------------------------------------------- */}
      {/* 6. MODAL: CORPORATE LIFO VOUCHER PURGE & BUSY DIALOG          */}
      {/* ------------------------------------------------------------- */}
      <CorporateDeleteVoucherModal
        isOpen={isDeleteModalOpen}
        isDeleting={isDeletingVoucher}
        voucher={voucherToDelete}
        errorMsg={deleteErrorMsg}
        onConfirm={executeCorporateDelete}
        onClose={() => {
          if (!isDeletingVoucher) {
            setIsDeleteModalOpen(false);
            setVoucherToDelete(null);
            setDeleteErrorMsg(null);
          }
        }}
        customGvtiwLogo={customGvtiwLogo || undefined}
        darkMode={darkMode}
      />


    </div>
  );
};
