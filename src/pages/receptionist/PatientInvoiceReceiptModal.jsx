import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from '../../components/common/Modal';
import { receptionistApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import {
  PaymentReceiptTemplate,
  PaymentReceiptPrintStyles
} from '../../components/common/PaymentReceiptTemplate';
import { downloadReceiptPdfFile } from '../../utils/receiptDownload';
import { Printer, Download, CheckCircle2, AlertCircle, UserPlus } from 'lucide-react';

export const PatientInvoiceReceiptModal = ({
  isOpen,
  onClose,
  patient,
  patientId,
  targetInvoiceId,
  successBanner,
  onRegisterAnother,
  onGoToQueue
}) => {
  const [loading, setLoading] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [fetchError, setFetchError] = useState(null);
  const [invoiceData, setInvoiceData] = useState(null);
  const [selectedInvoiceIndex, setSelectedInvoiceIndex] = useState(0);
  const { showToast } = useToast();
  const { user } = useAuth();

  const targetId = patientId || patient?.patient_id;

  useEffect(() => {
    if (isOpen && targetId) {
      fetchInvoices();
    } else {
      setInvoiceData(null);
      setSelectedInvoiceIndex(0);
      setFetchError(null);
    }
  }, [isOpen, targetId]);

  const fetchInvoices = async () => {
    setLoading(true);
    setFetchError(null);
    try {
      const res = await receptionistApi.getPatientInvoices(
        targetId,
        targetInvoiceId ? { invoice_id: targetInvoiceId } : undefined
      );
      if (res.success && res.data) {
        setInvoiceData(res.data);
        if (targetInvoiceId && Array.isArray(res.data.invoices)) {
          const idx = res.data.invoices.findIndex(
            (inv) =>
              inv.bill_id === targetInvoiceId ||
              inv.bill_number === targetInvoiceId ||
              String(inv.bill_id) === String(targetInvoiceId)
          );
          if (idx !== -1) {
            setSelectedInvoiceIndex(idx);
          }
        }
      } else {
        setFetchError('Failed to load patient invoices');
        showToast('Failed to load patient invoices', 'error');
      }
    } catch (err) {
      setFetchError(err.message || 'Failed to fetch invoice details');
      showToast(err.message || 'Failed to fetch invoice details', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const currentPatient = invoiceData?.patient || patient;
  const invoices = invoiceData?.invoices || [];
  const currentInvoice = invoices[selectedInvoiceIndex] || invoiceData?.latest_invoice;

  const baseFee = parseFloat(currentInvoice?.amount ?? 0);
  const discount = parseFloat(currentInvoice?.discount_amount ?? 0);
  const taxAmount = parseFloat(currentInvoice?.tax_amount ?? 0);
  const finalAmount = parseFloat(
    currentInvoice?.final_amount !== undefined ? currentInvoice.final_amount : Math.max(0, baseFee - discount)
  );
  const paidAmount = parseFloat(currentInvoice?.paid_amount !== undefined ? currentInvoice.paid_amount : finalAmount);
  const dueAmount = parseFloat(
    currentInvoice?.due_amount !== undefined ? currentInvoice.due_amount : Math.max(0, finalAmount - paidAmount)
  );

  const formattedDate = currentInvoice?.created_at
    ? new Date(currentInvoice.created_at).toLocaleString('en-IN', {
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

  const billTypeLower = String(currentInvoice?.bill_type || '').toLowerCase();
  const isConsult = billTypeLower === 'consultation';
  const isPackage = billTypeLower === 'package';
  const isFreeConsult = isConsult && baseFee === 0 && finalAmount === 0;
  const paymentsList = Array.isArray(currentInvoice?.payments) ? currentInvoice.payments : [];
  const latestPaymentId = currentInvoice?.latest_payment_id || paymentsList[paymentsList.length - 1]?.payment_id;
  const receiptNumber = latestPaymentId
    ? `REC-${latestPaymentId} / ${currentInvoice?.bill_number || `INV-${String(currentPatient?.patient_id || 1).padStart(5, '0')}`}`
    : currentInvoice?.bill_number || `INV-${String(currentPatient?.patient_id || 1).padStart(5, '0')}`;

  const cashierName =
    currentInvoice?.cashier_name ||
    user?.full_name ||
    user?.username ||
    'Reception Desk';

  const receiptProps = {
    branchName: currentInvoice?.branch_name || user?.branch_name,
    branchAddress: currentInvoice?.branch_address,
    branchPhone: currentInvoice?.branch_phone,
    branchEmail: currentInvoice?.branch_email,
    patientName: currentPatient?.full_name || currentPatient?.patient_name || '-',
    regNo: currentPatient?.registration_id || (currentPatient?.patient_id ? `REG-${String(currentPatient.patient_id).padStart(5, '0')}` : '-'),
    age: currentPatient?.age,
    gender: currentPatient?.gender,
    patientMobile: currentPatient?.mobile_number,
    patientAltMobile: currentPatient?.alternate_mobile,
    patientLocation: currentPatient?.location || currentPatient?.village || currentPatient?.city,
    doctorName: currentInvoice?.doctor_name || currentPatient?.doctor_name,
    doctorSpecialization: currentInvoice?.specialization || currentPatient?.specialization,
    billNumber: currentInvoice?.bill_number || receiptNumber,
    receiptNo: receiptNumber,
    dateStr: formattedDate,
    memoLabel: isConsult ? 'CONSULTATION MEMO' : isPackage ? 'PACKAGE MEMO' : 'TREATMENT MEMO',
    billTypeLabel: isConsult
      ? 'Consultation Charges'
      : isPackage
      ? 'Package Charges'
      : 'Treatment Charges',
    feeCategory: isConsult ? 'Consultation' : isPackage ? 'Package' : 'Treatment',
    feeLabel: isConsult
      ? (isFreeConsult ? 'Consultation Fee (Free Consultation)' : 'Consultation Fee')
      : 'Treatment Fee',
    baseAmount: baseFee,
    discountAmount: discount,
    couponCode: currentInvoice?.coupon_code,
    taxAmount,
    paidAmount,
    balanceAmount: dueAmount,
    paymentMethod: currentInvoice?.payment_method || 'Cash',
    grandTotal: finalAmount,
    items: Array.isArray(currentInvoice?.items) ? currentInvoice.items : [],
    payments: paymentsList,
    cashierName
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    try {
      await downloadReceiptPdfFile({
        billId: currentInvoice?.bill_id || 0,
        billNumber: currentInvoice?.bill_number,
        patientId: currentPatient?.patient_id
      });
    } catch (err) {
      showToast(err.message || 'Failed to download receipt PDF', 'error');
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <>
      <Modal isOpen={isOpen} onClose={onClose} title="Payment Receipt" maxWidth="max-w-3xl">
        {loading ? (
          <div className="py-12">
            <LoadingSpinner label="Generating official payment receipt..." />
          </div>
        ) : fetchError ? (
          <div className="p-8 text-center text-slate-600 text-xs space-y-3">
            <AlertCircle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
            <p className="font-semibold text-slate-800">{fetchError}</p>
            <p className="text-[11px] text-slate-500">
              The patient registration is completed and saved, but the receipt could not be loaded from the server.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={fetchInvoices}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer"
              >
                Retry Loading Receipt
              </button>
              {onRegisterAnother && (
                <button
                  type="button"
                  onClick={onRegisterAnother}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                >
                  Register Another Patient
                </button>
              )}
              {onGoToQueue && (
                <button
                  type="button"
                  onClick={onGoToQueue}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                >
                  Go to Waiting Queue
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        ) : !currentInvoice && !currentPatient ? (
          <div className="p-8 text-center text-slate-500 text-xs">
            <AlertCircle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
            No payment receipt found for this patient record.
          </div>
        ) : (
          <div className="space-y-4 text-xs text-slate-800">
            {successBanner && (
              <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200 flex items-center gap-2.5 text-emerald-800 text-xs font-semibold print:hidden">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{successBanner}</span>
              </div>
            )}

            {invoices.length > 1 && (
              <div className="flex items-center gap-2 p-2 bg-slate-50 rounded-xl border border-slate-200 overflow-x-auto print:hidden">
                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider shrink-0 px-2">
                  Receipts ({invoices.length}):
                </span>
                {invoices.map((inv, idx) => (
                  <button
                    key={inv.bill_id || idx}
                    type="button"
                    onClick={() => setSelectedInvoiceIndex(idx)}
                    className={`px-3 py-1 rounded-lg text-xs font-mono font-bold transition-all cursor-pointer shrink-0 ${
                      selectedInvoiceIndex === idx
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'bg-white text-slate-600 hover:bg-slate-200 border border-slate-200'
                    }`}
                  >
                    {inv.bill_number || `INV-#${idx + 1}`}
                  </button>
                ))}
              </div>
            )}

            {/* On-Screen Modal Preview */}
            <div className="print:hidden bg-slate-100/70 p-2 sm:p-4 rounded-xl border border-slate-200">
              <PaymentReceiptTemplate {...receiptProps} />
            </div>

            {/* Modal Action Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 print:hidden border-t border-slate-100">
              <span className="text-[11px] text-slate-400">
                Print A4 portrait receipt or download official PDF copy.
              </span>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  disabled={downloadingPdf}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{downloadingPdf ? 'Generating PDF...' : 'Download PDF'}</span>
                </button>

                <button
                  type="button"
                  onClick={handlePrint}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-500/20 flex items-center gap-2 transition-all cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>Print Receipt</span>
                </button>

                {onRegisterAnother && (
                  <button
                    type="button"
                    onClick={onRegisterAnother}
                    className="px-4 py-2 border border-blue-200 text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Register Another Patient</span>
                  </button>
                )}

                {onGoToQueue && (
                  <button
                    type="button"
                    onClick={onGoToQueue}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer"
                  >
                    Go to Waiting Queue
                  </button>
                )}

                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Dedicated Clean Print Portal Mounted Directly to Body */}
      {isOpen &&
        (currentInvoice || currentPatient) &&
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
