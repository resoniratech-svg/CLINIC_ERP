import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Printer, Download, AlertCircle, X, Receipt } from 'lucide-react';
import { proApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import { roundMoney, safeSubtract } from '../../utils/moneyUtils';
import {
  PaymentReceiptTemplate,
  PaymentReceiptPrintStyles
} from '../../components/common/PaymentReceiptTemplate';
import { downloadReceiptPdfFile } from '../../utils/receiptDownload';

export const PROInvoiceModal = ({ billId, paymentId = null, initialBill, isOpen, onClose }) => {
  const { showToast } = useToast();
  const { user } = useAuth();
  const [bill, setBill] = useState(initialBill || null);
  const [loading, setLoading] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    if (billId) {
      setLoading(true);
      proApi
        .getBillDetails(billId)
        .then((res) => {
          if (res.success && res.data) {
            setBill(res.data);
          } else {
            showToast('Failed to load bill details', 'error');
          }
        })
        .catch((err) => {
          showToast(err.message || 'Error loading receipt details', 'error');
        })
        .finally(() => setLoading(false));
    } else if (initialBill) {
      setBill(initialBill);
    }
  }, [isOpen, billId, initialBill, showToast]);

  if (!isOpen) return null;

  const handlePrint = () => {
    window.print();
  };

  const paymentsList = Array.isArray(bill?.payments) ? bill.payments : [];
  const focusedPayment = paymentId
    ? paymentsList.find((p) => Number(p.payment_id) === Number(paymentId))
    : paymentsList[paymentsList.length - 1];

  const baseAmount = roundMoney(bill?.amount ?? bill?.final_amount ?? 0);
  const discountAmount = roundMoney(bill?.discount_amount || 0);
  const taxAmount = roundMoney(bill?.tax_amount || 0);
  const finalAmount = roundMoney(bill?.final_amount || bill?.total_amount || Math.max(0, baseAmount - discountAmount));
  const paidAmount = roundMoney(bill?.paid_amount || 0);
  const dueAmount = roundMoney(
    bill?.due_amount !== undefined ? bill.due_amount : safeSubtract(finalAmount, paidAmount)
  );

  const distinctMethods = [...new Set(paymentsList.map((p) => p.payment_method).filter(Boolean))];
  const paymentMethod =
    focusedPayment?.payment_method
      ? distinctMethods.length > 1 && !paymentId
        ? distinctMethods.join(' + ')
        : focusedPayment.payment_method
      : bill?.payment_method || (paidAmount > 0 ? 'Cash' : '-');

  const cashierName =
    focusedPayment?.received_by_name ||
    bill?.cashier_name ||
    bill?.created_by_name ||
    user?.full_name ||
    user?.username ||
    'Cashier';

  const receiptNumber = focusedPayment?.payment_id
    ? `REC-${focusedPayment.payment_id} / ${bill?.bill_number || `BILL-${bill?.bill_id}`}`
    : bill?.bill_number || (bill?.bill_id ? `BILL-${bill.bill_id}` : '');

  const dtSource = focusedPayment?.payment_date || bill?.created_at;
  const dateStr = dtSource
    ? new Date(dtSource).toLocaleString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      })
    : new Date().toLocaleString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      });

  const billTypeLower = String(bill?.bill_type || '').toLowerCase();
  const isConsult = billTypeLower === 'consultation';
  const isPackage = billTypeLower === 'package';

  const receiptProps = bill
    ? {
        branchName: bill.branch_name || user?.branch_name,
        branchAddress: bill.branch_address,
        branchPhone: bill.branch_phone,
        branchEmail: bill.branch_email,
        patientName: bill.patient_name || '-',
        regNo: bill.registration_id || (bill.patient_id ? `ID #${bill.patient_id}` : '-'),
        age: bill.age,
        gender: bill.gender,
        patientMobile: bill.mobile_number,
        patientAltMobile: bill.alternate_mobile,
        patientLocation: bill.village || bill.location || bill.city,
        renewalDate: bill.renewal_date,
        doctorName: bill.doctor_name,
        doctorSpecialization: bill.specialization,
        billNumber: bill.bill_number || receiptNumber,
        receiptNo: receiptNumber,
        dateStr,
        memoLabel: isConsult ? 'CONSULTATION MEMO' : isPackage ? 'PACKAGE MEMO' : 'TREATMENT MEMO',
        billTypeLabel: isConsult
          ? 'Consultation Charges'
          : isPackage
          ? 'Package Charges'
          : 'Treatment Charges',
        feeCategory: isConsult ? 'Consultation' : isPackage ? 'Package' : 'Treatment',
        feeLabel: isConsult ? 'Consultation Fee' : isPackage ? 'Package Fee' : 'Treatment Fee',
        baseAmount,
        discountAmount,
        couponCode: bill.coupon_code,
        taxAmount,
        paidAmount,
        balanceAmount: dueAmount,
        paymentMethod,
        grandTotal: finalAmount,
        items: Array.isArray(bill.items) ? bill.items : [],
        payments: paymentsList,
        cashierName
      }
    : null;

  const handleDownloadPdf = async () => {
    if (!bill) return;
    setDownloadingPdf(true);
    try {
      await downloadReceiptPdfFile({
        billId: bill.bill_id || billId,
        billNumber: bill.bill_number,
        paymentId,
        patientId: bill.patient_id
      });
    } catch (err) {
      showToast(err.message || 'Failed to download receipt PDF', 'error');
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <>
      {createPortal(
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 print:hidden">
          <div className="relative w-full max-w-3xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-6 animate-in fade-in zoom-in-95 duration-150">
            {/* Top Control Bar */}
            <div className="flex items-center justify-between px-5 py-3.5 bg-slate-50 border-b border-slate-200">
              <div className="flex items-center gap-2 min-w-0">
                <Receipt className="w-4 h-4 text-[#1565C0] shrink-0" />
                <span className="text-xs font-bold text-slate-800 truncate">
                  Payment Receipt Preview
                </span>
                <span className="font-mono text-xs text-slate-500 font-bold shrink-0">
                  {bill?.bill_number || `#${billId}`}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={handleDownloadPdf}
                  disabled={!bill || downloadingPdf}
                  type="button"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{downloadingPdf ? 'Generating...' : 'Download PDF'}</span>
                </button>
                <button
                  onClick={handlePrint}
                  disabled={!bill}
                  type="button"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1565C0] hover:bg-[#0D47A1] text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Receipt</span>
                </button>
                <button
                  onClick={onClose}
                  type="button"
                  className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-200 rounded-xl transition cursor-pointer"
                  title="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="p-4 sm:p-6 max-h-[85vh] overflow-y-auto bg-slate-100/70">
              {loading ? (
                <div className="py-16 text-center bg-white rounded-xl">
                  <LoadingSpinner label="Loading Payment Receipt..." />
                </div>
              ) : !receiptProps ? (
                <div className="py-12 text-center text-slate-500 text-xs bg-white rounded-xl">
                  <AlertCircle className="w-6 h-6 text-red-500 mx-auto mb-2" />
                  <span>Receipt could not be loaded.</span>
                </div>
              ) : (
                <PaymentReceiptTemplate {...receiptProps} />
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Dedicated Clean A4 Print Root */}
      {receiptProps &&
        createPortal(
          <div id="print-root-receipt">
            <PaymentReceiptTemplate {...receiptProps} />
          </div>,
          document.body
        )}

      <PaymentReceiptPrintStyles />
    </>
  );
};
