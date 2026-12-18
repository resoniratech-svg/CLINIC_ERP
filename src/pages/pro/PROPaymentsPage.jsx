import React, { useEffect, useState } from 'react';
import { useLocation, useSearchParams, useNavigate, Link } from 'react-router-dom';
import {
  CreditCard,
  Plus,
  ArrowDownRight,
  History,
  RefreshCw,
  DollarSign,
  RotateCcw,
  CheckCircle,
  AlertCircle,
  Printer,
  FileText,
  MessageSquareWarning
} from 'lucide-react';
import { proApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { PaymentMethodSelector } from '../../components/common/PaymentMethodSelector';
import { RefundModal } from './RefundModal';
import { RefundSlipModal } from './RefundSlipModal';
import { PROInvoiceModal } from './PROInvoiceModal';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import { CLINIC_INFO } from '../../config/clinicInfo';
import { formatCurrency, roundMoney, safeSubtract } from '../../utils/moneyUtils';
import { sanitizeProReturnTo } from '../../utils/navigationUtils';
import { getTodayDateString } from '../../utils/dateUtils';

const escapeHtml = (val) => {
  if (val === null || val === undefined || String(val).trim() === '') return '—';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '<br/>');
};

export const PROPaymentsPage = () => {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { user } = useAuth();

  const urlBillId = searchParams.get('bill_id');
  const urlAmount = searchParams.get('amount');
  const rawReturnTo = searchParams.get('returnTo');
  const urlPatientId = searchParams.get('patient_id');
  const safeReturnTo = rawReturnTo
    ? sanitizeProReturnTo(rawReturnTo, urlPatientId ? `/pro/patients/${String(urlPatientId).trim()}` : null)
    : null;

  const path = location.pathname;
  const initialTab = path.includes('/due-collection')
    ? 'due-collection'
    : (path.includes('/refunds') || path.includes('/refund-history'))
    ? 'refunds'
    : path.includes('/history')
    ? 'history'
    : 'today';

  const [activeTab, setActiveTab] = useState(initialTab);
  const todayStr = getTodayDateString();
  const [selectedDate, setSelectedDate] = useState(todayStr);
  const [payments, setPayments] = useState([]);
  const [dues, setDues] = useState([]);
  const [refunds, setRefunds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [showPayModal, setShowPayModal] = useState(!!urlBillId);

  // Refund Modal State
  const [selectedPaymentForRefund, setSelectedPaymentForRefund] = useState(null);

  // Refund Slip View / Print State
  const [activeRefundSlip, setActiveRefundSlip] = useState(null);
  const [viewRefundId, setViewRefundId] = useState(null);
  const [showSlipModal, setShowSlipModal] = useState(false);

  // Payment Receipt Modal State
  const [receiptTarget, setReceiptTarget] = useState(null);
  const [mistakeModalPayment, setMistakeModalPayment] = useState(null);
  const [mistakeNoteText, setMistakeNoteText] = useState('');
  const [submittingMistake, setSubmittingMistake] = useState(false);

  // Form State for Record Payment
  const [payForm, setPayForm] = useState({
    bill_id: urlBillId || '',
    amount: urlAmount || '',
    payment_method: 'cash',
    remarks: ''
  });

  const fetchData = async (tab, dateOverride = null) => {
    setLoading(true);
    try {
      if (tab === 'today') {
        const res = await proApi.getTodayPayments({ date: dateOverride || selectedDate });
        if (res.success) setPayments(res.data || []);
      } else if (tab === 'due-collection') {
        const res = await proApi.getDueCollections();
        if (res.success) setDues(res.data || []);
      } else if (tab === 'history') {
        const res = await proApi.getPaymentHistory();
        if (res.success) setPayments(res.data || []);
      } else if (tab === 'refunds') {
        const res = await proApi.getRefunds();
        if (res.success) setRefunds(res.data || []);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load payments data', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setActiveTab(initialTab);
    fetchData(initialTab);
  }, [location.pathname]);

  const handleTabChange = (tabKey) => {
    setActiveTab(tabKey);
    navigate(`/pro/payments/${tabKey}`);
  };

  const handleRecordPayment = async (e) => {
    e.preventDefault();
    if (!payForm.bill_id || !payForm.amount || parseFloat(payForm.amount) <= 0) {
      showToast('Bill ID and a positive payment amount are required', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const res = await proApi.recordPayment({
        bill_id: parseInt(payForm.bill_id),
        amount: roundMoney(payForm.amount),
        payment_method: payForm.payment_method,
        remarks: payForm.remarks || null
      });

      if (res.success) {
        showToast('Payment recorded successfully! Doctor targets updated.', 'success');
        setShowPayModal(false);
        setPayForm({ bill_id: '', amount: '', payment_method: 'cash', remarks: '' });
        if (safeReturnTo) {
          navigate(safeReturnTo, { replace: true });
          return;
        }
        fetchData(activeTab);
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to record payment', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefundSuccess = (data) => {
    setSelectedPaymentForRefund(null);
    showToast(data?.message || 'Payment refunded successfully! Doctor targets updated.', 'success');
    fetchData(activeTab);

    // Immediately open printable refund slip
    if (data?.slip) {
      setActiveRefundSlip(data.slip);
      setViewRefundId(null);
      setShowSlipModal(true);
    }
  };

  const handleViewRefundSlip = (refund) => {
    setActiveRefundSlip(null);
    setViewRefundId(refund.refund_id);
    setShowSlipModal(true);
  };

  const handlePrintTodayPayments = () => {
    if (!Array.isArray(payments) || payments.length === 0) {
      showToast("No payments recorded today to print", 'info');
      return;
    }

    const printWin = window.open('', '_blank', 'width=960,height=760');
    if (!printWin) {
      showToast("Please allow popups to print Today's Payments receipt", 'warning');
      return;
    }

    const isToday = selectedDate === todayStr;
    const reportBadge = isToday ? "Today's Payments" : 'Daily Payments';
    const branchDisplay = user?.branch_name || CLINIC_INFO.defaultBranchName;
    const origin = window.location.origin;
    const primaryLogoUrl = `${origin}${CLINIC_INFO.logoSrc}`;
    const fallbackLogoUrl = `${origin}${CLINIC_INFO.logoFallbackSrc}`;
    const selectedDateDisplay = selectedDate
      ? new Date(`${selectedDate}T00:00:00`).toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        })
      : new Date().toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });

    const formatMoney = (v) =>
      new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(Number(v) || 0);

    const methodTotals = {};
    let grandTotal = 0;
    payments.forEach((p) => {
      const amt = Number(p.amount) || 0;
      grandTotal += amt;
      const key = String(p.payment_method || 'cash').replace(/_/g, ' ').toUpperCase();
      methodTotals[key] = (methodTotals[key] || 0) + amt;
    });

    const rowsHtml = payments
      .map((p) => {
        const dt = p.payment_date ? new Date(p.payment_date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }) : 'Today';
        const method = String(p.payment_method || 'cash').replace(/_/g, ' ').toUpperCase();
        const refunded = Number(p.refunded_amount || 0);
        const amt = Number(p.amount || 0);
        const statusLabel = refunded >= amt || p.status === 'refunded'
          ? 'Refunded'
          : refunded > 0
            ? 'Partial Refund'
            : 'Success';
        return `<tr>
          <td style="font-family:monospace;font-weight:700;">REC-${escapeHtml(p.payment_id)}</td>
          <td>${escapeHtml(dt)}</td>
          <td><strong>${escapeHtml(p.patient_name || `Patient #${p.patient_id}`)}</strong></td>
          <td style="font-family:monospace;">${escapeHtml(p.bill_number || `Bill #${p.bill_id}`)}</td>
          <td>${escapeHtml(method)}</td>
          <td style="text-align:right;font-family:monospace;font-weight:700;color:#047857;">${escapeHtml(formatMoney(amt))}</td>
          <td>${escapeHtml(statusLabel)}</td>
        </tr>`;
      })
      .join('');

    const breakdownHtml = Object.entries(methodTotals)
      .map(
        ([mode, total]) =>
          `<div class="mode-pill"><span>${escapeHtml(mode)}:</span> <strong>${escapeHtml(formatMoney(total))}</strong></div>`
      )
      .join('');

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(reportBadge)} Receipt - ${escapeHtml(selectedDateDisplay)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      color: #0f172a; margin: 24px; font-size: 12px; line-height: 1.45;
    }
    .sheet {
      max-width: 820px; margin: 0 auto; border: 1px solid #e2e8f0;
      border-radius: 14px; padding: 24px 28px; background: #fff;
    }
    .header {
      display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
      border-bottom: 1px solid #e2e8f0; padding-bottom: 14px; margin-bottom: 16px;
    }
    .brand-wrap { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
    .logo-box {
      width: 48px; height: 48px; border-radius: 10px; border: 1px solid #e2e8f0;
      background: #fff; padding: 5px; display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    }
    .logo-box img { width: 100%; height: 100%; object-fit: contain; display: block; }
    .brand { font-size: 18px; font-weight: 800; color: #0f172a; line-height: 1.2; }
    .branch { font-size: 12.5px; font-weight: 700; color: #1565C0; margin-top: 2px; }
    .clinic-contact { font-size: 10px; color: #64748b; margin-top: 3px; line-height: 1.35; }
    .meta { text-align: right; flex-shrink: 0; }
    .memo-pill {
      display: inline-block; padding: 2px 10px; border-radius: 9999px;
      border: 1px solid #cbd5e1; font-size: 9.5px; font-weight: 700;
      text-transform: uppercase; letter-spacing: 0.06em; color: #334155;
    }
    .report-date { font-size: 13px; font-weight: 800; color: #1565C0; margin-top: 6px; }
    .report-count { font-size: 11px; color: #64748b; margin-top: 2px; }
    .table-wrap { border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; }
    th {
      background: #f8fafc; border-bottom: 1px solid #e2e8f0; padding: 8px 10px;
      font-size: 9.5px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.05em; color: #64748b; text-align: left;
    }
    td { padding: 8px 10px; border-bottom: 1px solid #f1f5f9; font-size: 11px; color: #0f172a; }
    .summary-box {
      border: 1px solid #e2e8f0; border-radius: 10px; background: #f8fafc;
      padding: 12px 14px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px;
      margin-bottom: 28px;
    }
    .modes { display: flex; flex-wrap: wrap; gap: 8px; }
    .mode-pill {
      background: #fff; border: 1px solid #cbd5e1; border-radius: 8px;
      padding: 4px 10px; font-size: 11px; color: #334155;
    }
    .grand-total { text-align: right; }
    .grand-lbl { font-size: 10px; font-weight: 700; text-transform: uppercase; color: #64748b; }
    .grand-val { font-family: monospace; font-size: 17px; font-weight: 800; color: #047857; }
    .footer {
      padding-top: 16px; border-top: 1px solid #e2e8f0;
      display: flex; justify-content: space-between; align-items: flex-end; gap: 16px;
      font-size: 10.5px; color: #64748b;
    }
    .sig { width: 160px; border-top: 1px solid #64748b; padding-top: 5px; text-align: center; font-weight: 700; color: #334155; }
    @media print {
      body { margin: 10mm; }
      .sheet { border: none; padding: 0; border-radius: 0; max-width: 100%; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div class="brand-wrap">
        <div class="logo-box">
          <img id="today-pay-logo" src="${escapeHtml(primaryLogoUrl)}" alt="${escapeHtml(CLINIC_INFO.brandName)}" onerror="this.onerror=null;this.src='${escapeHtml(fallbackLogoUrl)}';" />
        </div>
        <div>
          <div class="brand">WeCare Homeopathy Clinics</div>
          <div class="branch">${escapeHtml(branchDisplay)}</div>
          <div class="clinic-contact">
            ${escapeHtml(CLINIC_INFO.fullAddress)} • Ph: ${escapeHtml(CLINIC_INFO.phoneDisplay)} • Email: ${escapeHtml(CLINIC_INFO.email)}
          </div>
        </div>
      </div>
      <div class="meta">
        <div class="memo-pill">${escapeHtml(reportBadge)}</div>
        <div class="report-date">${escapeHtml(selectedDateDisplay)}</div>
        <div class="report-count">${payments.length} Receipt${payments.length === 1 ? '' : 's'}</div>
      </div>
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Receipt #</th>
            <th>Time</th>
            <th>Patient</th>
            <th>Invoice #</th>
            <th>Method</th>
            <th style="text-align:right;">Amount Paid</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>

    <div class="summary-box">
      <div class="modes">${breakdownHtml}</div>
      <div class="grand-total">
        <div class="grand-lbl">Total Collected (${escapeHtml(selectedDateDisplay)})</div>
        <div class="grand-val">${escapeHtml(formatMoney(grandTotal))}</div>
      </div>
    </div>

    <div class="footer">
      <div>
        <div>Generated By: <strong>${escapeHtml(user?.full_name || user?.username || 'PRO Manager')}</strong></div>
        <div>Printed: ${escapeHtml(new Date().toLocaleString('en-IN'))}</div>
      </div>
      <div class="sig">Authorized Signatory</div>
    </div>
  </div>
</body>
</html>`;

    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    printWin.focus();

    let printed = false;
    const triggerPrint = () => {
      if (printed) return;
      printed = true;
      printWin.print();
    };
    const logoEl = printWin.document.getElementById('today-pay-logo');
    if (logoEl && !logoEl.complete) {
      logoEl.onload = triggerPrint;
      logoEl.onerror = triggerPrint;
      setTimeout(triggerPrint, 600);
    } else {
      setTimeout(triggerPrint, 200);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex items-center justify-between flex-wrap gap-4 bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
        <div>
          <h1 className="text-xl font-black text-[#1565C0] flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#D32F2F]"></span>
            <CreditCard className="w-5 h-5 text-[#D32F2F]" />
            <span>Payments & Collections</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Collect bill payments, manage outstanding dues, process refunds, and view real-time collections
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {activeTab === 'today' && (
            <>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => {
                  const nextDate = e.target.value || todayStr;
                  setSelectedDate(nextDate);
                  fetchData('today', nextDate);
                }}
                className="px-3 py-2 text-xs font-bold text-slate-700 rounded-xl border border-slate-200 bg-white outline-none focus:border-[#1565C0]"
                title="Select date to view payments"
              />
              <button
                type="button"
                onClick={handlePrintTodayPayments}
                disabled={loading || payments.length === 0}
                className="flex items-center gap-1.5 px-3 py-2 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 text-emerald-700 border border-emerald-200 font-bold text-xs rounded-xl transition cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{selectedDate === todayStr ? "Print Today's Receipt" : 'Print Day Receipt'}</span>
              </button>
            </>
          )}
          <button
            onClick={() => fetchData(activeTab)}
            className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            onClick={() => setShowPayModal(true)}
            className="flex items-center gap-1.5 px-4 py-2 btn-brand-gradient font-bold text-xs rounded-xl shadow-xs transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>+ Record Payment</span>
          </button>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto bg-white p-2.5 rounded-2xl border border-slate-200/80 shadow-xs">
        {[
          { id: 'today', label: "Today's Payments", icon: DollarSign },
          { id: 'due-collection', label: 'Due Collections', icon: ArrowDownRight },
          { id: 'history', label: 'Payment History', icon: History },
          { id: 'refunds', label: 'Refund History', icon: RotateCcw },
        ].map(tab => {
          const Icon = tab.icon;
          const handlePrintTodayPayments = () => {
    if (!Array.isArray(payments) || payments.length === 0) {
      showToast("No payments recorded today to print", 'info');
      return;
    }

    const printWin = window.open('', '_blank', 'width=960,height=760');
    if (!printWin) {
      showToast("Please allow popups to print Today's Payments receipt", 'warning');
      return;
    }

    const isToday = selectedDate === todayStr;
    const reportBadge = isToday ? "Today's Payments" : 'Daily Payments';
    const branchDisplay = user?.branch_name || CLINIC_INFO.defaultBranchName;
    const origin = window.location.origin;
    const primaryLogoUrl = `${origin}${CLINIC_INFO.logoSrc}`;
    const fallbackLogoUrl = `${origin}${CLINIC_INFO.logoFallbackSrc}`;
    const selectedDateDisplay = selectedDate
      ? new Date(`${selectedDate}T00:00:00`).toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        })
      : new Date().toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });

    const formatMoney = (v) =>
      new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(Number(v) || 0);

    const methodTotals = {};
    let grandTotal = 0;
    payments.forEach((p) => {
      const amt = Number(p.amount) || 0;
      grandTotal += amt;
      const key = String(p.payment_method || 'cash').replace(/_/g, ' ').toUpperCase();
      methodTotals[key] = (methodTotals[key] || 0) + amt;
    });

    const rowsHtml = payments
      .map((p) => {
        const dt = p.payment_date ? new Date(p.payment_date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }) : 'Today';
        const method = String(p.payment_method || 'cash').replace(/_/g, ' ').toUpperCase();
        const refunded = Number(p.refunded_amount || 0);
        const amt = Number(p.amount || 0);
        const statusLabel = refunded >= amt || p.status === 'refunded'
          ? 'Refunded'
          : refunded > 0
            ? 'Partial Refund'
            : 'Success';
        return `<tr>
          <td style="font-family:monospace;font-weight:700;">REC-${escapeHtml(p.payment_id)}</td>
          <td>${escapeHtml(dt)}</td>
          <td><strong>${escapeHtml(p.patient_name || `Patient #${p.patient_id}`)}</strong></td>
          <td style="font-family:monospace;">${escapeHtml(p.bill_number || `Bill #${p.bill_id}`)}</td>
          <td>${escapeHtml(method)}</td>
          <td style="text-align:right;font-family:monospace;font-weight:700;color:#047857;">${escapeHtml(formatMoney(amt))}</td>
          <td>${escapeHtml(statusLabel)}</td>
        </tr>`;
      })
      .join('');

    const breakdownHtml = Object.entries(methodTotals)
      .map(
        ([mode, total]) =>
          `<div class="mode-pill"><span>${escapeHtml(mode)}:</span> <strong>${escapeHtml(formatMoney(total))}</strong></div>`
      )
      .join('');

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(reportBadge)} Receipt - ${escapeHtml(selectedDateDisplay)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      color: #0f172a; margin: 24px; font-size: 12px; line-height: 1.45;
    }
    .sheet {
      max-width: 820px; margin: 0 auto; border: 1px solid #e2e8f0;
      border-radius: 14px; padding: 24px 28px; background: #fff;
    }
    .header {
      display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
      border-bottom: 1px solid #e2e8f0; padding-bottom: 14px; margin-bottom: 16px;
    }
    .brand-wrap { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
    .logo-box {
      width: 48px; height: 48px; border-radius: 10px; border: 1px solid #e2e8f0;
      background: #fff; padding: 5px; display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    }
    .logo-box img { width: 100%; height: 100%; object-fit: contain; display: block; }
    .brand { font-size: 18px; font-weight: 800; color: #0f172a; line-height: 1.2; }
    .branch { font-size: 12.5px; font-weight: 700; color: #1565C0; margin-top: 2px; }
    .clinic-contact { font-size: 10px; color: #64748b; margin-top: 3px; line-height: 1.35; }
    .meta { text-align: right; flex-shrink: 0; }
    .memo-pill {
      display: inline-block; padding: 2px 10px; border-radius: 9999px;
      border: 1px solid #cbd5e1; font-size: 9.5px; font-weight: 700;
      text-transform: uppercase; letter-spacing: 0.06em; color: #334155;
    }
    .report-date { font-size: 13px; font-weight: 800; color: #1565C0; margin-top: 6px; }
    .report-count { font-size: 11px; color: #64748b; margin-top: 2px; }
    .table-wrap { border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; }
    th {
      background: #f8fafc; border-bottom: 1px solid #e2e8f0; padding: 8px 10px;
      font-size: 9.5px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.05em; color: #64748b; text-align: left;
    }
    td { padding: 8px 10px; border-bottom: 1px solid #f1f5f9; font-size: 11px; color: #0f172a; }
    .summary-box {
      border: 1px solid #e2e8f0; border-radius: 10px; background: #f8fafc;
      padding: 12px 14px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px;
      margin-bottom: 28px;
    }
    .modes { display: flex; flex-wrap: wrap; gap: 8px; }
    .mode-pill {
      background: #fff; border: 1px solid #cbd5e1; border-radius: 8px;
      padding: 4px 10px; font-size: 11px; color: #334155;
    }
    .grand-total { text-align: right; }
    .grand-lbl { font-size: 10px; font-weight: 700; text-transform: uppercase; color: #64748b; }
    .grand-val { font-family: monospace; font-size: 17px; font-weight: 800; color: #047857; }
    .footer {
      padding-top: 16px; border-top: 1px solid #e2e8f0;
      display: flex; justify-content: space-between; align-items: flex-end; gap: 16px;
      font-size: 10.5px; color: #64748b;
    }
    .sig { width: 160px; border-top: 1px solid #64748b; padding-top: 5px; text-align: center; font-weight: 700; color: #334155; }
    @media print {
      body { margin: 10mm; }
      .sheet { border: none; padding: 0; border-radius: 0; max-width: 100%; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div class="brand-wrap">
        <div class="logo-box">
          <img id="today-pay-logo" src="${escapeHtml(primaryLogoUrl)}" alt="${escapeHtml(CLINIC_INFO.brandName)}" onerror="this.onerror=null;this.src='${escapeHtml(fallbackLogoUrl)}';" />
        </div>
        <div>
          <div class="brand">WeCare Homeopathy Clinics</div>
          <div class="branch">${escapeHtml(branchDisplay)}</div>
          <div class="clinic-contact">
            ${escapeHtml(CLINIC_INFO.fullAddress)} • Ph: ${escapeHtml(CLINIC_INFO.phoneDisplay)} • Email: ${escapeHtml(CLINIC_INFO.email)}
          </div>
        </div>
      </div>
      <div class="meta">
        <div class="memo-pill">${escapeHtml(reportBadge)}</div>
        <div class="report-date">${escapeHtml(selectedDateDisplay)}</div>
        <div class="report-count">${payments.length} Receipt${payments.length === 1 ? '' : 's'}</div>
      </div>
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Receipt #</th>
            <th>Time</th>
            <th>Patient</th>
            <th>Invoice #</th>
            <th>Method</th>
            <th style="text-align:right;">Amount Paid</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>

    <div class="summary-box">
      <div class="modes">${breakdownHtml}</div>
      <div class="grand-total">
        <div class="grand-lbl">Total Collected (${escapeHtml(selectedDateDisplay)})</div>
        <div class="grand-val">${escapeHtml(formatMoney(grandTotal))}</div>
      </div>
    </div>

    <div class="footer">
      <div>
        <div>Generated By: <strong>${escapeHtml(user?.full_name || user?.username || 'PRO Manager')}</strong></div>
        <div>Printed: ${escapeHtml(new Date().toLocaleString('en-IN'))}</div>
      </div>
      <div class="sig">Authorized Signatory</div>
    </div>
  </div>
</body>
</html>`;

    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    printWin.focus();

    let printed = false;
    const triggerPrint = () => {
      if (printed) return;
      printed = true;
      printWin.print();
    };
    const logoEl = printWin.document.getElementById('today-pay-logo');
    if (logoEl && !logoEl.complete) {
      logoEl.onload = triggerPrint;
      logoEl.onerror = triggerPrint;
      setTimeout(triggerPrint, 600);
    } else {
      setTimeout(triggerPrint, 200);
    }
  };

  return (
            <button
              key={tab.id}
              onClick={() => handleTabChange(tab.id)}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                activeTab === tab.id
                  ? 'bg-[#D32F2F] text-white shadow-xs shadow-red-500/20'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Main Tab Content */}
      {loading ? (
        <LoadingSpinner label="Loading payment records..." />
      ) : activeTab === 'due-collection' ? (
        dues.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center shadow-xs">
            <CheckCircle className="w-10 h-10 text-emerald-500 mx-auto mb-3" />
            <p className="text-sm font-bold text-slate-600">All patient dues are cleared!</p>
            <p className="text-xs text-slate-400 mt-1">No pending due collections at this time.</p>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <tr>
                    <th className="py-3.5 px-4">Due ID</th>
                    <th className="py-3.5 px-4">Patient</th>
                    <th className="py-3.5 px-4">Invoice #</th>
                    <th className="py-3.5 px-4">Category</th>
                    <th className="py-3.5 px-4">Outstanding Due</th>
                    <th className="py-3.5 px-4">Status</th>
                    <th className="py-3.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dues.map(d => (
                    <tr key={d.id} className="hover:bg-slate-50/70 transition">
                      <td className="py-3.5 px-4 font-mono font-bold text-slate-900">#{d.id}</td>
                      <td className="py-3.5 px-4">
                        <Link
                          to={`/pro/patients/${d.patient_id}`}
                          className="font-bold text-[#1565C0] hover:underline"
                        >
                          {d.patient_name || `Patient #${d.patient_id}`}
                        </Link>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-700">{d.bill_number || `Bill #${d.bill_id}`}</td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-col items-start gap-0.5">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            d.bill_type === 'consultation'
                              ? 'bg-purple-50 text-purple-700 border border-purple-200'
                              : d.bill_type === 'package'
                              ? 'bg-blue-50 text-blue-700 border border-blue-200'
                              : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}>
                            {d.bill_type || 'Payment'}
                          </span>
                          {d.package_name && (
                            <span className="text-[10px] font-semibold text-slate-600">{d.package_name}</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-mono font-bold text-[#D32F2F]">
                        {formatCurrency(d.due_amount)}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-red-100 text-[#D32F2F]">
                          {d.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          onClick={() => {
                            setPayForm({
                              bill_id: String(d.bill_id),
                              amount: String(d.due_amount),
                              payment_method: 'cash',
                              remarks: 'Due collection payment'
                            });
                            setShowPayModal(true);
                          }}
                          className="px-3 py-1.5 bg-[#D32F2F] hover:bg-[#B71C1C] text-white font-bold text-[11px] rounded-xl shadow-xs transition cursor-pointer"
                        >
                          Collect Due
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : activeTab === 'refunds' ? (
        refunds.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center shadow-xs">
            <RotateCcw className="w-10 h-10 text-slate-300 mx-auto mb-3" />
            <p className="text-sm font-bold text-slate-600">No refunds on record</p>
            <p className="text-xs text-slate-400 mt-1">Processed refunds will appear here.</p>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <tr>
                    <th className="py-3.5 px-4">Refund #</th>
                    <th className="py-3.5 px-4">Date & Time</th>
                    <th className="py-3.5 px-4">Patient</th>
                    <th className="py-3.5 px-4">Receipt #</th>
                    <th className="py-3.5 px-4">Invoice #</th>
                    <th className="py-3.5 px-4">Method</th>
                    <th className="py-3.5 px-4">Refund Amount</th>
                    <th className="py-3.5 px-4">Reason</th>
                    <th className="py-3.5 px-4">Processed By</th>
                    <th className="py-3.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {refunds.map(r => (
                    <tr key={r.refund_id} className="hover:bg-slate-50/70 transition">
                      <td className="py-3.5 px-4 font-mono font-bold text-red-700">
                        {r.refund_number}
                      </td>
                      <td className="py-3.5 px-4 text-slate-500">
                        {r.created_at ? new Date(r.created_at).toLocaleString() : '—'}
                      </td>
                      <td className="py-3.5 px-4">
                        <Link
                          to={`/pro/patients/${r.patient_id}`}
                          className="font-bold text-[#1565C0] hover:underline"
                        >
                          {r.patient_name || `Patient #${r.patient_id}`}
                        </Link>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-700">
                        REC-{r.payment_id}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-700">
                        {r.bill_number}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-700">
                          {r.refund_method?.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono font-black text-red-600">
                        {formatCurrency(r.amount)}
                      </td>
                      <td className="py-3.5 px-4 max-w-xs truncate text-slate-600" title={r.reason}>
                        {r.reason}
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 font-medium">
                        {r.refunded_by_name || 'Staff'}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          onClick={() => handleViewRefundSlip(r)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg transition cursor-pointer shadow-2xs"
                          title="View and print official refund voucher"
                        >
                          <Printer className="w-3.5 h-3.5 text-blue-700" />
                          <span>Slip</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : payments.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center shadow-xs">
          <CreditCard className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <p className="text-sm font-bold text-slate-600">No payment records found</p>
          <p className="text-xs text-slate-400 mt-1">Click "+ Record Payment" to collect a payment.</p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-600">
              <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                <tr>
                  <th className="py-3.5 px-4">Receipt #</th>
                  <th className="py-3.5 px-4">Date & Time</th>
                  <th className="py-3.5 px-4">Patient</th>
                  <th className="py-3.5 px-4">Invoice #</th>
                  <th className="py-3.5 px-4">Category</th>
                  <th className="py-3.5 px-4">Payment Method</th>
                  <th className="py-3.5 px-4">Note</th>
                  <th className="py-3.5 px-4">Amount Paid</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map(p => {
                  const paid = parseFloat(p.amount || 0);
                  const refunded = parseFloat(p.refunded_amount || 0);
                  const isFullyRefunded = refunded >= paid || p.status === 'refunded';
                  const isPartiallyRefunded = refunded > 0 && refunded < paid;
                  const remainingRefundable = Math.max(0, safeSubtract(paid, refunded));

                  const handlePrintTodayPayments = () => {
    if (!Array.isArray(payments) || payments.length === 0) {
      showToast("No payments recorded today to print", 'info');
      return;
    }

    const printWin = window.open('', '_blank', 'width=960,height=760');
    if (!printWin) {
      showToast("Please allow popups to print Today's Payments receipt", 'warning');
      return;
    }

    const isToday = selectedDate === todayStr;
    const reportBadge = isToday ? "Today's Payments" : 'Daily Payments';
    const branchDisplay = user?.branch_name || CLINIC_INFO.defaultBranchName;
    const origin = window.location.origin;
    const primaryLogoUrl = `${origin}${CLINIC_INFO.logoSrc}`;
    const fallbackLogoUrl = `${origin}${CLINIC_INFO.logoFallbackSrc}`;
    const selectedDateDisplay = selectedDate
      ? new Date(`${selectedDate}T00:00:00`).toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        })
      : new Date().toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });

    const formatMoney = (v) =>
      new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(Number(v) || 0);

    const methodTotals = {};
    let grandTotal = 0;
    payments.forEach((p) => {
      const amt = Number(p.amount) || 0;
      grandTotal += amt;
      const key = String(p.payment_method || 'cash').replace(/_/g, ' ').toUpperCase();
      methodTotals[key] = (methodTotals[key] || 0) + amt;
    });

    const rowsHtml = payments
      .map((p) => {
        const dt = p.payment_date ? new Date(p.payment_date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }) : 'Today';
        const method = String(p.payment_method || 'cash').replace(/_/g, ' ').toUpperCase();
        const refunded = Number(p.refunded_amount || 0);
        const amt = Number(p.amount || 0);
        const statusLabel = refunded >= amt || p.status === 'refunded'
          ? 'Refunded'
          : refunded > 0
            ? 'Partial Refund'
            : 'Success';
        return `<tr>
          <td style="font-family:monospace;font-weight:700;">REC-${escapeHtml(p.payment_id)}</td>
          <td>${escapeHtml(dt)}</td>
          <td><strong>${escapeHtml(p.patient_name || `Patient #${p.patient_id}`)}</strong></td>
          <td style="font-family:monospace;">${escapeHtml(p.bill_number || `Bill #${p.bill_id}`)}</td>
          <td>${escapeHtml(method)}</td>
          <td style="text-align:right;font-family:monospace;font-weight:700;color:#047857;">${escapeHtml(formatMoney(amt))}</td>
          <td>${escapeHtml(statusLabel)}</td>
        </tr>`;
      })
      .join('');

    const breakdownHtml = Object.entries(methodTotals)
      .map(
        ([mode, total]) =>
          `<div class="mode-pill"><span>${escapeHtml(mode)}:</span> <strong>${escapeHtml(formatMoney(total))}</strong></div>`
      )
      .join('');

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(reportBadge)} Receipt - ${escapeHtml(selectedDateDisplay)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      color: #0f172a; margin: 24px; font-size: 12px; line-height: 1.45;
    }
    .sheet {
      max-width: 820px; margin: 0 auto; border: 1px solid #e2e8f0;
      border-radius: 14px; padding: 24px 28px; background: #fff;
    }
    .header {
      display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
      border-bottom: 1px solid #e2e8f0; padding-bottom: 14px; margin-bottom: 16px;
    }
    .brand-wrap { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
    .logo-box {
      width: 48px; height: 48px; border-radius: 10px; border: 1px solid #e2e8f0;
      background: #fff; padding: 5px; display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    }
    .logo-box img { width: 100%; height: 100%; object-fit: contain; display: block; }
    .brand { font-size: 18px; font-weight: 800; color: #0f172a; line-height: 1.2; }
    .branch { font-size: 12.5px; font-weight: 700; color: #1565C0; margin-top: 2px; }
    .clinic-contact { font-size: 10px; color: #64748b; margin-top: 3px; line-height: 1.35; }
    .meta { text-align: right; flex-shrink: 0; }
    .memo-pill {
      display: inline-block; padding: 2px 10px; border-radius: 9999px;
      border: 1px solid #cbd5e1; font-size: 9.5px; font-weight: 700;
      text-transform: uppercase; letter-spacing: 0.06em; color: #334155;
    }
    .report-date { font-size: 13px; font-weight: 800; color: #1565C0; margin-top: 6px; }
    .report-count { font-size: 11px; color: #64748b; margin-top: 2px; }
    .table-wrap { border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; }
    th {
      background: #f8fafc; border-bottom: 1px solid #e2e8f0; padding: 8px 10px;
      font-size: 9.5px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.05em; color: #64748b; text-align: left;
    }
    td { padding: 8px 10px; border-bottom: 1px solid #f1f5f9; font-size: 11px; color: #0f172a; }
    .summary-box {
      border: 1px solid #e2e8f0; border-radius: 10px; background: #f8fafc;
      padding: 12px 14px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px;
      margin-bottom: 28px;
    }
    .modes { display: flex; flex-wrap: wrap; gap: 8px; }
    .mode-pill {
      background: #fff; border: 1px solid #cbd5e1; border-radius: 8px;
      padding: 4px 10px; font-size: 11px; color: #334155;
    }
    .grand-total { text-align: right; }
    .grand-lbl { font-size: 10px; font-weight: 700; text-transform: uppercase; color: #64748b; }
    .grand-val { font-family: monospace; font-size: 17px; font-weight: 800; color: #047857; }
    .footer {
      padding-top: 16px; border-top: 1px solid #e2e8f0;
      display: flex; justify-content: space-between; align-items: flex-end; gap: 16px;
      font-size: 10.5px; color: #64748b;
    }
    .sig { width: 160px; border-top: 1px solid #64748b; padding-top: 5px; text-align: center; font-weight: 700; color: #334155; }
    @media print {
      body { margin: 10mm; }
      .sheet { border: none; padding: 0; border-radius: 0; max-width: 100%; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div class="brand-wrap">
        <div class="logo-box">
          <img id="today-pay-logo" src="${escapeHtml(primaryLogoUrl)}" alt="${escapeHtml(CLINIC_INFO.brandName)}" onerror="this.onerror=null;this.src='${escapeHtml(fallbackLogoUrl)}';" />
        </div>
        <div>
          <div class="brand">WeCare Homeopathy Clinics</div>
          <div class="branch">${escapeHtml(branchDisplay)}</div>
          <div class="clinic-contact">
            ${escapeHtml(CLINIC_INFO.fullAddress)} • Ph: ${escapeHtml(CLINIC_INFO.phoneDisplay)} • Email: ${escapeHtml(CLINIC_INFO.email)}
          </div>
        </div>
      </div>
      <div class="meta">
        <div class="memo-pill">${escapeHtml(reportBadge)}</div>
        <div class="report-date">${escapeHtml(selectedDateDisplay)}</div>
        <div class="report-count">${payments.length} Receipt${payments.length === 1 ? '' : 's'}</div>
      </div>
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Receipt #</th>
            <th>Time</th>
            <th>Patient</th>
            <th>Invoice #</th>
            <th>Method</th>
            <th style="text-align:right;">Amount Paid</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>

    <div class="summary-box">
      <div class="modes">${breakdownHtml}</div>
      <div class="grand-total">
        <div class="grand-lbl">Total Collected (${escapeHtml(selectedDateDisplay)})</div>
        <div class="grand-val">${escapeHtml(formatMoney(grandTotal))}</div>
      </div>
    </div>

    <div class="footer">
      <div>
        <div>Generated By: <strong>${escapeHtml(user?.full_name || user?.username || 'PRO Manager')}</strong></div>
        <div>Printed: ${escapeHtml(new Date().toLocaleString('en-IN'))}</div>
      </div>
      <div class="sig">Authorized Signatory</div>
    </div>
  </div>
</body>
</html>`;

    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    printWin.focus();

    let printed = false;
    const triggerPrint = () => {
      if (printed) return;
      printed = true;
      printWin.print();
    };
    const logoEl = printWin.document.getElementById('today-pay-logo');
    if (logoEl && !logoEl.complete) {
      logoEl.onload = triggerPrint;
      logoEl.onerror = triggerPrint;
      setTimeout(triggerPrint, 600);
    } else {
      setTimeout(triggerPrint, 200);
    }
  };

  return (
                    <tr key={p.payment_id} className="hover:bg-slate-50/70 transition">
                      <td className="py-3.5 px-4 font-mono font-bold text-slate-900">
                        REC-{p.payment_id}
                      </td>
                      <td className="py-3.5 px-4 text-slate-500">
                        {p.payment_date ? new Date(p.payment_date).toLocaleString() : 'Today'}
                      </td>
                      <td className="py-3.5 px-4">
                        <Link
                          to={`/pro/patients/${p.patient_id}`}
                          className="font-bold text-[#1565C0] hover:underline"
                        >
                          {p.patient_name || `Patient #${p.patient_id}`}
                        </Link>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-700">
                        {p.bill_number || `Bill #${p.bill_id}`}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-col items-start gap-0.5">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            p.bill_type === 'consultation'
                              ? 'bg-purple-50 text-purple-700 border border-purple-200'
                              : p.bill_type === 'package'
                              ? 'bg-blue-50 text-blue-700 border border-blue-200'
                              : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}>
                            {p.bill_type || 'Payment'}
                          </span>
                          {p.package_name && (
                            <span className="text-[10px] font-semibold text-slate-600">{p.package_name}</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-800">
                          {p.payment_method?.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 max-w-[200px]">
                        <div className="flex flex-col items-start gap-1">
                          {p.correction_note && (
                            <span
                              className="text-[11px] text-slate-700 font-medium line-clamp-2"
                              title={p.correction_note}
                            >
                              {p.correction_note}
                            </span>
                          )}
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {p.doctor_rx_updated && (
                              <span
                                title="Doctor updated this patient's prescription — add a note for Super Admin if the payment/bill amount needs to be updated"
                                className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200"
                              >
                                Doctor Updated Rx
                              </span>
                            )}
                            {p.correction_status === 'open' && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                Pending Fix
                              </span>
                            )}
                            {p.correction_status === 'resolved' && (
                              <span
                                title={p.correction_resolution_note || 'Fixed by Super Admin'}
                                className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200"
                              >
                                Fixed
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setMistakeModalPayment(p);
                                setMistakeNoteText(p.correction_note || '');
                              }}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold transition cursor-pointer ${
                                p.doctor_rx_updated
                                  ? 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-2xs'
                                  : p.correction_status === 'open'
                                    ? 'bg-amber-100 text-amber-800 border border-amber-300 hover:bg-amber-200'
                                    : 'bg-slate-100 hover:bg-amber-50 text-slate-700 hover:text-amber-800 border border-slate-200'
                              }`}
                              title="Add note for Super Admin"
                            >
                              <MessageSquareWarning className="w-3 h-3" />
                              <span>{p.correction_note ? 'Edit Note' : '+ Note'}</span>
                            </button>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-mono font-black text-emerald-700">
                        {formatCurrency(p.amount)}
                      </td>
                      <td className="py-3.5 px-4">
                        {isFullyRefunded ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700 border border-red-200">
                            <RotateCcw className="w-3 h-3" />
                            <span>Refunded</span>
                          </span>
                        ) : isPartiallyRefunded ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                            <span>Partially Refunded ({formatCurrency(refunded)})</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                            <span>Success</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {p.bill_id && (
                            <button
                              type="button"
                              onClick={() => setReceiptTarget({ billId: p.bill_id, paymentId: p.payment_id })}
                              title="View, Print or Download Official Payment Receipt"
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold text-[#1565C0] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition cursor-pointer"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>Receipt</span>
                            </button>
                          )}
                          {activeTab === 'history' && (
                            isFullyRefunded ? (
                              <span className="text-[11px] text-slate-400 italic">No balance to refund</span>
                            ) : (
                              <button
                                onClick={() => setSelectedPaymentForRefund(p)}
                                title={`Refund payment (Max: ${formatCurrency(remainingRefundable)}). Reverses doctor targets.`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold text-red-600 hover:text-white hover:bg-red-600 border border-red-200 hover:border-red-600 rounded-lg transition shadow-2xs cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>Refund</span>
                              </button>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {showPayModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full flex flex-col max-h-[92vh] shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 my-auto">
            {/* Header */}
            <div className="flex-shrink-0 flex items-center justify-between px-5 py-3.5 bg-slate-50 border-b border-slate-200">
              <h2 className="text-sm font-black text-[#1565C0] flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-[#D32F2F]" />
                <span>Record Bill Payment</span>
              </h2>
              <button
                onClick={() => {
                  setShowPayModal(false);
                  if (safeReturnTo && urlBillId) navigate(safeReturnTo);
                }}
                className="text-slate-400 hover:text-slate-600 font-bold text-sm cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Scrollable Form Body */}
            <form id="pro-record-pay-form" onSubmit={handleRecordPayment} className="flex-1 overflow-y-auto min-h-0 px-5 py-4 space-y-4">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700">
                  Bill / Invoice ID <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  required
                  value={payForm.bill_id}
                  onChange={e => setPayForm({ ...payForm, bill_id: e.target.value })}
                  placeholder="Enter numeric Bill ID..."
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700">
                  Amount to Pay (₹) <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  required
                  min="1"
                  step="0.01"
                  value={payForm.amount}
                  onChange={e => setPayForm({ ...payForm, amount: e.target.value })}
                  placeholder="e.g. 5000"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none font-mono font-bold"
                />
              </div>

              {/* Unified PaymentMethodSelector */}
              <PaymentMethodSelector
                value={payForm.payment_method}
                onChange={(m) => setPayForm({ ...payForm, payment_method: m })}
                disabled={submitting}
                name="pro_payments_page_method"
              />

              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700">Payment Reference / Remarks</label>
                <input
                  type="text"
                  value={payForm.remarks}
                  onChange={e => setPayForm({ ...payForm, remarks: e.target.value })}
                  placeholder="Optional reference / transaction notes..."
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none"
                />
              </div>

              <div className="p-3 bg-blue-50/60 border border-blue-200 rounded-xl text-[11px] text-[#1565C0]">
                ⚡ Doctor revenue targets are credited automatically for the paid amount upon recording.
              </div>
            </form>

            {/* Footer */}
            <div className="flex-shrink-0 flex justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
              <button
                type="button"
                onClick={() => {
                  setShowPayModal(false);
                  if (safeReturnTo && urlBillId) navigate(safeReturnTo);
                }}
                className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 rounded-xl transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="pro-record-pay-form"
                disabled={submitting}
                className="px-5 py-2 btn-brand-gradient text-white text-xs font-bold rounded-xl shadow-xs transition disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'Recording...' : 'Record Payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* In-app Refund Modal */}
      {selectedPaymentForRefund && (
        <RefundModal
          isOpen={Boolean(selectedPaymentForRefund)}
          payment={selectedPaymentForRefund}
          onRefundSuccess={handleRefundSuccess}
          onClose={() => setSelectedPaymentForRefund(null)}
        />
      )}

      {/* Printable Refund Slip Modal */}
      {showSlipModal && (
        <RefundSlipModal
          isOpen={showSlipModal}
          refundId={viewRefundId}
          slipData={activeRefundSlip}
          onClose={() => {
            setShowSlipModal(false);
            setActiveRefundSlip(null);
            setViewRefundId(null);
          }}
        />
      )}

      {/* Unified Payment Receipt Preview & Print Modal */}
      <PROInvoiceModal
        billId={receiptTarget?.billId}
        paymentId={receiptTarget?.paymentId}
        isOpen={Boolean(receiptTarget)}
        onClose={() => setReceiptTarget(null)}
      />

      {/* Report Payment Mistake Note Modal */}
      {mistakeModalPayment && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-black text-amber-800 flex items-center gap-2">
                <MessageSquareWarning className="w-4 h-4 text-amber-600" />
                <span>Report Payment Mistake Note</span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  setMistakeModalPayment(null);
                  setMistakeNoteText('');
                }}
                className="text-slate-400 hover:text-slate-600 font-bold text-sm cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-1">
              <div className="font-bold text-slate-900">
                REC-{mistakeModalPayment.payment_id} • {mistakeModalPayment.patient_name || `Patient #${mistakeModalPayment.patient_id}`}
              </div>
              <div className="text-slate-500">
                Invoice: <span className="font-mono font-semibold">{mistakeModalPayment.bill_number || `Bill #${mistakeModalPayment.bill_id}`}</span> •
                Method: <span className="font-bold uppercase text-slate-800">{mistakeModalPayment.payment_method?.replace('_', ' ')}</span> •
                Amount: <span className="font-bold text-emerald-700">{formatCurrency(mistakeModalPayment.amount)}</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700">
                Describe the payment mistake for Super Admin *
              </label>
              <textarea
                rows={4}
                value={mistakeNoteText}
                onChange={(e) => setMistakeNoteText(e.target.value)}
                placeholder="e.g., Selected Cash instead of UPI, or entered ₹1,200 instead of ₹12,000..."
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setMistakeModalPayment(null);
                  setMistakeNoteText('');
                }}
                className="px-3.5 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingMistake}
                onClick={async () => {
                  if (!mistakeNoteText.trim()) {
                    showToast('Please write a note explaining the mistake', 'warning');
                    return;
                  }
                  setSubmittingMistake(true);
                  try {
                    const res = await proApi.reportPaymentMistake(mistakeModalPayment.payment_id, {
                      correction_note: mistakeNoteText.trim(),
                    });
                    if (res.success) {
                      showToast('Payment mistake note sent to Super Admin', 'success');
                      setMistakeModalPayment(null);
                      setMistakeNoteText('');
                      fetchData(activeTab);
                    }
                  } catch (err) {
                    showToast(err.response?.data?.message || err.message || 'Failed to save mistake note', 'error');
                  } finally {
                    setSubmittingMistake(false);
                  }
                }}
                className="px-4 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl shadow-xs cursor-pointer disabled:opacity-50"
              >
                {submittingMistake ? 'Sending...' : 'Send Note to Super Admin'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
