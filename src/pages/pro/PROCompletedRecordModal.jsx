import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  User,
  ClipboardList,
  Pill,
  CreditCard,
  CheckCircle2,
  AlertCircle,
  Printer,
  Stethoscope
} from 'lucide-react';
import { proApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { formatCurrency } from '../../utils/moneyUtils';
import { PROInvoiceModal } from './PROInvoiceModal';

function safeVal(v, fallback = '-') {
  if (v === null || v === undefined) return fallback;
  const s = String(v).trim();
  if (!s || ['null', 'undefined', 'nan'].includes(s.toLowerCase())) return fallback;
  return s;
}

function formatDate(d) {
  if (!d) return '-';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

function formatMethodLabel(m) {
  const s = safeVal(m, '-');
  if (s === '-') return '-';
  const map = { upi: 'UPI', cash: 'Cash', card: 'Card', razorpay: 'Razorpay', bajaj_pay: 'Bajaj Pay' };
  const key = s.toLowerCase().replace(/\s+/g, '_');
  if (map[key]) return map[key];
  return s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Strictly read-only modal displaying the complete PRO visit record
 * (Patient + Treatment Plan + Prescriptions + Payments) for a completed visit.
 */
export const PROCompletedRecordModal = ({ appointmentId, isOpen, onClose }) => {
  const [record, setRecord] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [receiptTarget, setReceiptTarget] = useState(null);

  useEffect(() => {
    if (!isOpen || !appointmentId) {
      setRecord(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    proApi
      .getCompletedVisitRecord(appointmentId)
      .then((res) => {
        if (cancelled) return;
        if (res.success && res.data) {
          setRecord(res.data);
        } else {
          setError(res.message || 'Failed to load visit record');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err?.response?.data?.message || err.message || 'Failed to fetch visit record');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, appointmentId]);

  if (!isOpen) return null;

  const patient = record?.patient || {};
  const visit = record?.visit || {};
  const treatmentPlans = Array.isArray(record?.treatment_plans) ? record.treatment_plans : [];
  const prescriptions = Array.isArray(record?.prescriptions) ? record.prescriptions : [];
  const bills = Array.isArray(record?.bills) ? record.bills : [];
  const payments = Array.isArray(record?.payments) ? record.payments : [];
  const summary = record?.financial_summary || {};
  const primaryBill = bills[0] || null;

  return (
    <>
      {createPortal(
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="relative w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-6 flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-5 py-3.5 bg-slate-50 border-b border-slate-200 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="text-sm font-black text-slate-900 truncate">
                  Completed Visit Record
                </span>
                {visit.token_number && (
                  <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                    Token #{visit.token_number}
                  </span>
                )}
                <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 shrink-0">
                  Read-Only
                </span>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200 rounded-xl transition cursor-pointer"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 overflow-y-auto space-y-5 text-xs text-slate-700">
              {loading ? (
                <div className="py-12">
                  <LoadingSpinner label="Loading complete visit record..." />
                </div>
              ) : error ? (
                <div className="p-6 bg-red-50 border border-red-200 rounded-xl text-center space-y-2">
                  <AlertCircle className="w-6 h-6 text-red-500 mx-auto" />
                  <p className="font-bold text-red-800">{error}</p>
                </div>
              ) : !record ? (
                <div className="py-10 text-center text-slate-400">No visit record found.</div>
              ) : (
                <>
                  {/* 1. Patient & Visit Summary */}
                  <section className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                        <User className="w-3.5 h-3.5 text-[#1565C0]" />
                        <span>Patient Details</span>
                      </h3>
                      <span className="text-[11px] text-slate-500 flex items-center gap-1.5">
                        <Stethoscope className="w-3.5 h-3.5 text-emerald-600" />
                        <span>
                          Doctor: <strong className="text-slate-800">{safeVal(visit.doctor_name)}</strong> • Visit Date:{' '}
                          <strong className="text-slate-800">{formatDate(visit.appointment_date || visit.completed_at)}</strong>
                        </span>
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Name</span>
                        <span className="font-bold text-slate-900 break-words">{safeVal(patient.full_name)}</span>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Reg ID</span>
                        <span className="font-mono font-bold text-[#1565C0]">{safeVal(patient.registration_id)}</span>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Age</span>
                        <span className="font-semibold text-slate-800">
                          {patient.age !== null && patient.age !== undefined && String(patient.age).trim() !== ''
                            ? `${patient.age} yrs`
                            : '-'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Gender</span>
                        <span className="font-semibold text-slate-800 uppercase">{safeVal(patient.gender)}</span>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Mobile</span>
                        <span className="font-mono font-semibold text-slate-800">{safeVal(patient.mobile_number)}</span>
                      </div>
                    </div>
                  </section>

                  {/* 2. Treatment Plan */}
                  <section className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                      <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                        <ClipboardList className="w-3.5 h-3.5 text-[#1565C0]" />
                        <span>Treatment Plan ({treatmentPlans.length})</span>
                      </h3>
                    </div>

                    {treatmentPlans.length === 0 ? (
                      <div className="p-4 text-center text-slate-400 text-xs">
                        - No treatment plan items recorded for this visit.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead className="bg-slate-50/70 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-500">
                            <tr>
                              <th className="py-2 px-3">Treatment / Procedure</th>
                              <th className="py-2 px-3">Duration</th>
                              <th className="py-2 px-3">Frequency / Instructions</th>
                              <th className="py-2 px-3 text-right">Fee</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {treatmentPlans.map((tp, idx) => (
                              <tr key={tp.treatment_id || idx}>
                                <td className="py-2.5 px-3">
                                  <div className="font-bold text-slate-900">{safeVal(tp.treatment_name)}</div>
                                  <div className="text-[10px] text-slate-400 capitalize">{safeVal(tp.treatment_type)}</div>
                                </td>
                                <td className="py-2.5 px-3 text-slate-700">
                                  {tp.duration ? `${tp.duration} ${safeVal(tp.duration_unit, 'days')}` : '-'}
                                </td>
                                <td className="py-2.5 px-3 text-slate-600">
                                  <div>{safeVal(tp.frequency)}</div>
                                  {tp.instructions && (
                                    <div className="text-[10px] text-slate-400 italic">{tp.instructions}</div>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                                  {tp.item_fee !== null && tp.item_fee !== undefined && !isNaN(parseFloat(tp.item_fee))
                                    ? formatCurrency(tp.item_fee)
                                    : '-'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>

                  {/* 3. Prescriptions */}
                  <section className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                      <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                        <Pill className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Prescriptions ({prescriptions.length})</span>
                      </h3>
                    </div>

                    {prescriptions.length === 0 ? (
                      <div className="p-4 text-center text-slate-400 text-xs">
                        - No prescription recorded for this visit.
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-200">
                        {prescriptions.map((rx, rIdx) => {
                          const rxItems = Array.isArray(rx.items) ? rx.items : [];
                          return (
                            <div key={rx.prescription_id || rIdx} className="p-3 space-y-2">
                              <div className="flex items-center justify-between text-[11px] text-slate-500">
                                <span className="font-mono font-bold text-slate-700">
                                  Rx #{rx.prescription_id}
                                </span>
                                <span className="capitalize">
                                  Pharmacy Status:{' '}
                                  <strong className="text-slate-800">{safeVal(rx.pharmacy_status, '-')}</strong>
                                </span>
                              </div>

                              {rxItems.length === 0 ? (
                                <div className="text-slate-400 text-xs">- No medicines listed.</div>
                              ) : (
                                <div className="overflow-x-auto">
                                  <table className="w-full text-left text-xs border-collapse">
                                    <thead className="bg-slate-50/70 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-500">
                                      <tr>
                                        <th className="py-1.5 px-2.5">Medicine</th>
                                        <th className="py-1.5 px-2.5">Potency</th>
                                        <th className="py-1.5 px-2.5">Dosage / Freq</th>
                                        <th className="py-1.5 px-2.5">Duration</th>
                                        <th className="py-1.5 px-2.5">Instructions</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                      {rxItems.map((it, iIdx) => (
                                        <tr key={it.id || iIdx}>
                                          <td className="py-2 px-2.5 font-bold text-slate-900">
                                            {safeVal(it.medicine_name)}
                                          </td>
                                          <td className="py-2 px-2.5 font-mono text-slate-700">
                                            {safeVal(it.potency)}
                                          </td>
                                          <td className="py-2 px-2.5 text-slate-700">
                                            {[safeVal(it.dosage, ''), safeVal(it.frequency, '')]
                                              .filter(Boolean)
                                              .join(' • ') || '-'}
                                          </td>
                                          <td className="py-2 px-2.5 text-slate-700">
                                            {it.duration_days ? `${it.duration_days} days` : '-'}
                                          </td>
                                          <td className="py-2 px-2.5 text-slate-600">
                                            {safeVal(
                                              it.special_instructions || it.food_instruction || it.timing
                                            )}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* 4. Payment Records */}
                  <section className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between flex-wrap gap-2">
                      <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                        <CreditCard className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Payment Records ({payments.length})</span>
                      </h3>
                      <div className="flex items-center gap-3 text-[11px]">
                        <span>
                          Total: <strong className="font-mono text-slate-900">{formatCurrency(summary.total_amount || 0)}</strong>
                        </span>
                        <span className="px-2 py-0.5 rounded-full font-bold bg-emerald-100 text-emerald-800 uppercase text-[10px]">
                          Paid
                        </span>
                        {primaryBill && (
                          <button
                            type="button"
                            onClick={() =>
                              setReceiptTarget({
                                billId: primaryBill.bill_id,
                                paymentId: payments[0]?.payment_id || null
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#1565C0] hover:bg-[#0D47A1] text-white font-bold rounded-lg text-[11px] transition cursor-pointer"
                          >
                            <Printer className="w-3 h-3" />
                            <span>View / Print Receipt</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {payments.length === 0 ? (
                      <div className="p-4 text-center text-slate-400 text-xs">
                        - No payment records found.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead className="bg-slate-50/70 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-500">
                            <tr>
                              <th className="py-2 px-3">Receipt No</th>
                              <th className="py-2 px-3">Date</th>
                              <th className="py-2 px-3">Method</th>
                              <th className="py-2 px-3">Cashier</th>
                              <th className="py-2 px-3 text-right">Amount</th>
                              <th className="py-2 px-3 text-right">Receipt</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {payments.map((p, pIdx) => (
                              <tr key={p.payment_id || pIdx}>
                                <td className="py-2 px-3 font-mono font-bold text-slate-900">
                                  REC-{p.payment_id}
                                </td>
                                <td className="py-2 px-3 text-slate-600">{formatDate(p.payment_date)}</td>
                                <td className="py-2 px-3 font-semibold text-slate-700">
                                  {formatMethodLabel(p.payment_method)}
                                </td>
                                <td className="py-2 px-3 text-slate-700">{safeVal(p.cashier_name)}</td>
                                <td className="py-2 px-3 text-right font-mono font-bold text-emerald-700">
                                  {formatCurrency(p.amount || 0)}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setReceiptTarget({ billId: p.bill_id, paymentId: p.payment_id })
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 bg-blue-50 hover:bg-blue-100 text-[#1565C0] border border-blue-200 rounded-lg text-[11px] font-bold transition cursor-pointer"
                                  >
                                    <Printer className="w-3 h-3" />
                                    <span>Receipt</span>
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs rounded-xl transition cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Receipt Preview / Print / Download PDF Modal */}
      <PROInvoiceModal
        billId={receiptTarget?.billId}
        paymentId={receiptTarget?.paymentId}
        isOpen={Boolean(receiptTarget)}
        onClose={() => setReceiptTarget(null)}
      />
    </>
  );
};
