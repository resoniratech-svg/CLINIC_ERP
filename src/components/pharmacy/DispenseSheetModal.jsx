import React, { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { pharmacyApi } from '../../api';
import { ClinicPrintHeader } from '../common/ClinicPrintHeader';
import { LoadingSpinner } from '../common/LoadingSpinner';
import { useToast } from '../../context/ToastContext';
import { formatCurrency } from '../../utils/moneyUtils';
import { Printer, X, AlertCircle, Layers, CopyCheck } from 'lucide-react';

function safeVal(val, fallback = '-') {
  if (val === null || val === undefined) return fallback;
  const s = String(val).trim();
  if (!s || ['null', 'undefined', 'nan'].includes(s.toLowerCase())) return fallback;
  return s;
}

function formatDateTime(val) {
  if (!val) return '-';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatDateOnly(val) {
  if (!val) return '-';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

function formatPaymentNote(rx) {
  if (!rx) return '-';
  const st = String(rx.payment_status || '').toLowerCase();
  const paid = Number(rx.paid_amount || 0);
  const due = Number(rx.due_amount || 0);
  if (st === 'paid') {
    return paid > 0 ? `Paid (${formatCurrency(paid)})` : 'Paid';
  }
  if (st === 'partially_paid' || st === 'partial' || (paid > 0 && due > 0.01)) {
    return `Partial Payment — Paid: ${formatCurrency(paid)} | Due: ${formatCurrency(due)}`;
  }
  if (due > 0.01) {
    return `Outstanding Due: ${formatCurrency(due)}`;
  }
  return safeVal(rx.payment_status, '-').replace(/_/g, ' ').toUpperCase();
}

export const DispenseSheetModal = ({
  isOpen,
  prescriptionId,
  initialMode = 'reopen', // 'original' immediately after Dispense click, 'reopen' everywhere else
  initialRound = null,
  onClose
}) => {
  const { showToast } = useToast();
  const [loading, setLoading] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);
  const [selectedView, setSelectedView] = useState('latest'); // round number | 'combined'
  const [reprintTimestamp, setReprintTimestamp] = useState(null);

  const loadSlips = useCallback(async () => {
    if (!prescriptionId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await pharmacyApi.getDispenseSlips(prescriptionId);
      if (res?.success && res.data) {
        setData(res.data);
        const slips = res.data.slips || [];
        if (initialRound && slips.some((s) => Number(s.round_number) === Number(initialRound))) {
          setSelectedView(Number(initialRound));
        } else if (slips.length > 0) {
          setSelectedView(Number(slips[slips.length - 1].round_number));
        } else {
          setSelectedView('combined');
        }
      } else {
        setError(res?.message || 'Failed to load saved dispense sheet');
      }
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Unable to load dispense sheet');
    } finally {
      setLoading(false);
    }
  }, [prescriptionId, initialRound]);

  useEffect(() => {
    if (!isOpen) return;
    setReprintTimestamp(new Date().toISOString());
    loadSlips();
  }, [isOpen, loadSlips]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const rx = data?.prescription || null;
  const slips = data?.slips || [];
  const isCombined = selectedView === 'combined';
  const activeSlip = isCombined
    ? slips[slips.length - 1] || null
    : slips.find((s) => Number(s.round_number) === Number(selectedView)) || slips[slips.length - 1] || null;

  const displayItems = isCombined
    ? data?.combined_items || []
    : Array.isArray(activeSlip?.items_snapshot)
    ? activeSlip.items_snapshot
    : [];

  // Reopen / Reprint rules:
  // - Initial post-dispense modal opening shows original sheet cleanly (print_count === 0) until first print occurs
  // - Reopening an already-printed or historical dispense shows "DUPLICATE COPY / REPRINT"
  const isDuplicateCopy =
    initialMode !== 'original' ||
    Number(activeSlip?.print_count || 0) >= 1 ||
    Boolean(activeSlip?.is_historical_reconstructed);

  const handlePrint = async () => {
    if (!prescriptionId || printing) return;
    setPrinting(true);
    try {
      const res = await pharmacyApi.recordDispenseSlipPrint(prescriptionId, {
        slip_id: activeSlip?.id || undefined,
        round_number: isCombined ? undefined : activeSlip?.round_number,
        is_reprint: isDuplicateCopy
      });
      if (res?.success && res.data) {
        if (res.data.slip && activeSlip?.id) {
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  slips: (prev.slips || []).map((s) =>
                    s.id === res.data.slip.id ? res.data.slip : s
                  )
                }
              : prev
          );
        }
        setReprintTimestamp(res.data.printed_at || new Date().toISOString());
      }
      setTimeout(() => {
        window.print();
      }, 60);
    } catch (err) {
      showToast(err?.response?.data?.message || err?.message || 'Failed to log print', 'error');
    } finally {
      setPrinting(false);
    }
  };

  const ageGenderParts = [];
  if (rx?.age !== null && rx?.age !== undefined && String(rx.age).trim() !== '') {
    ageGenderParts.push(`${rx.age}Y`);
  }
  if (rx?.gender) {
    ageGenderParts.push(String(rx.gender).trim().toUpperCase());
  }

  const sheetBody = rx ? (
    <div className="bg-white text-black p-6 space-y-4 text-xs font-sans border border-slate-300 rounded-xl print:border-none print:p-0 print:rounded-none">
      <ClinicPrintHeader
        branchName={rx.branch_name}
        branchAddress={rx.branch_address}
        branchPhone={rx.branch_phone}
        branchEmail={rx.branch_email}
        rightBadge="Pharmacy Dispense Sheet"
        rightTitle={`RX #${rx.prescription_id}`}
        rightSubtitle={
          isCombined
            ? `All Rounds (${slips.length})`
            : activeSlip?.slip_number || `SLIP-RX-${rx.prescription_id}`
        }
      />

      {/* Duplicate Copy Banner (only shown on reprints / reopened dispensed sheets) */}
      {isDuplicateCopy && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 border border-black bg-slate-100 font-bold text-[11px] uppercase tracking-wider">
          <span>DUPLICATE COPY / REPRINT</span>
          <span>Reprinted on: {formatDateTime(reprintTimestamp || activeSlip?.last_printed_at)}</span>
        </div>
      )}

      {/* Patient & Dispensing Summary */}
      <div className="grid grid-cols-2 gap-3 p-3 border border-slate-300 rounded text-xs" style={{ breakInside: 'avoid' }}>
        <div className="space-y-0.5">
          <div>
            <strong>Patient:</strong> {safeVal(rx.patient_name)}
          </div>
          <div>
            <strong>Reg ID:</strong>{' '}
            {safeVal(rx.registration_id, rx.patient_id ? `REG-${String(rx.patient_id).padStart(5, '0')}` : '-')}
          </div>
          <div>
            <strong>Age / Gender:</strong> {ageGenderParts.length > 0 ? ageGenderParts.join(' / ') : '-'}
          </div>
          <div>
            <strong>Mobile:</strong> {safeVal(rx.mobile_number)}
          </div>
        </div>

        <div className="text-right space-y-0.5">
          <div>
            <strong>Rx Date:</strong> {formatDateOnly(rx.created_at)}
          </div>
          <div>
            <strong>Prescribed By:</strong>{' '}
            {rx.doctor_name ? (String(rx.doctor_name).startsWith('Dr.') ? rx.doctor_name : `Dr. ${rx.doctor_name}`) : '-'}
          </div>
          <div>
            <strong>Dispensed By:</strong> {safeVal(activeSlip?.dispensed_by_name)}
          </div>
          <div>
            <strong>Dispensed At:</strong> {formatDateTime(activeSlip?.dispensed_at)}
          </div>
          <div>
            <strong>Status:</strong>{' '}
            {String(rx.pharmacy_status || 'dispensed').replace(/_/g, ' ').toUpperCase()}
          </div>
        </div>
      </div>

      {/* Payment / Due Information */}
      <div className="px-3 py-2 border border-slate-300 rounded text-[11px] flex items-center justify-between" style={{ breakInside: 'avoid' }}>
        <span>
          <strong>Billing / Payment Status:</strong> {formatPaymentNote(rx)}
        </span>
        {!isCombined && activeSlip && (
          <span>
            <strong>Round:</strong> {activeSlip.round_number} of {slips.length}
          </span>
        )}
      </div>

      {/* Dispensed Medicines Table */}
      <table className="w-full text-left border-collapse border border-slate-300 text-xs">
        <thead>
          <tr className="border-b border-slate-300 bg-slate-50 font-bold text-[11px]">
            <th className="py-2 px-2 border-r border-slate-300">#</th>
            {isCombined && <th className="py-2 px-2 border-r border-slate-300">Round</th>}
            <th className="py-2 px-2 border-r border-slate-300">Medicine</th>
            <th className="py-2 px-2 border-r border-slate-300">Potency</th>
            <th className="py-2 px-2 border-r border-slate-300">Dosage / Freq</th>
            <th className="py-2 px-2 border-r border-slate-300 text-center">Duration</th>
            <th className="py-2 px-2 border-r border-slate-300 font-mono">Batch No</th>
            <th className="py-2 px-2 border-r border-slate-300">Expiry</th>
            <th className="py-2 px-2 text-right">Dispensed Qty</th>
          </tr>
        </thead>
        <tbody>
          {displayItems.length === 0 ? (
            <tr>
              <td colSpan={isCombined ? 9 : 8} className="py-4 px-3 text-center text-slate-500">
                No dispensed medicine line items recorded for this view.
              </td>
            </tr>
          ) : (
            displayItems.map((it, idx) => {
              const dosageFreq = [safeVal(it.dosage, ''), safeVal(it.frequency, '')]
                .filter((x) => x && x !== '-')
                .join(' • ');
              return (
                <tr key={`${it.item_id || idx}-${it.batch_number || idx}-${idx}`} className="border-b border-slate-200" style={{ breakInside: 'avoid' }}>
                  <td className="py-1.5 px-2 border-r border-slate-200">{idx + 1}</td>
                  {isCombined && (
                    <td className="py-1.5 px-2 border-r border-slate-200 font-mono">R{it.round_number || 1}</td>
                  )}
                  <td className="py-1.5 px-2 border-r border-slate-200 font-semibold">{safeVal(it.medicine_name)}</td>
                  <td className="py-1.5 px-2 border-r border-slate-200">{safeVal(it.potency)}</td>
                  <td className="py-1.5 px-2 border-r border-slate-200">{dosageFreq || '-'}</td>
                  <td className="py-1.5 px-2 border-r border-slate-200 text-center">
                    {it.duration_days ? `${it.duration_days}d` : '-'}
                  </td>
                  <td className="py-1.5 px-2 border-r border-slate-200 font-mono">{safeVal(it.batch_number)}</td>
                  <td className="py-1.5 px-2 border-r border-slate-200">{formatDateOnly(it.expiry_date)}</td>
                  <td className="py-1.5 px-2 text-right font-mono font-bold">
                    {it.dispensed_qty !== null && it.dispensed_qty !== undefined ? it.dispensed_qty : '-'}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>

      {/* Signature Footer */}
      <div className="pt-8 flex items-end justify-between text-[11px]" style={{ breakInside: 'avoid' }}>
        <div>
          <div className="border-t border-slate-400 w-44 pt-1 font-semibold">Receiver / Patient Signature</div>
        </div>
        <div className="text-right">
          <div className="border-t border-slate-400 w-44 pt-1 font-semibold ml-auto">
            Dispensed By: {safeVal(activeSlip?.dispensed_by_name, 'Pharmacist')}
          </div>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
      {createPortal(
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 print:hidden">
          <div className="relative w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-6 animate-in fade-in zoom-in-95 duration-150">
            {/* Top Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 bg-slate-50 border-b border-slate-200">
              <div className="flex items-center gap-2 min-w-0">
                <Printer className="w-4 h-4 text-[#1565C0] shrink-0" />
                <span className="text-xs font-bold text-slate-800 truncate">
                  Pharmacy Dispense Sheet — Rx #{prescriptionId}
                </span>
                {isDuplicateCopy && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300 uppercase">
                    <CopyCheck className="w-3 h-3" />
                    Reprint
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handlePrint}
                  disabled={loading || !rx || slips.length === 0 || printing}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#1565C0] hover:bg-[#0D47A1] text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{printing ? 'Preparing Print...' : isDuplicateCopy ? 'Print Duplicate Sheet' : 'Print Dispense Sheet'}</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close Dispense Sheet"
                  className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-200 rounded-xl transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Multi-round Tabs */}
            {slips.length > 1 && (
              <div className="flex items-center gap-2 px-5 py-2.5 bg-blue-50/50 border-b border-slate-200 overflow-x-auto">
                <span className="text-[11px] font-bold text-slate-600 flex items-center gap-1 shrink-0">
                  <Layers className="w-3.5 h-3.5 text-[#1565C0]" />
                  <span>Dispense Rounds ({slips.length}):</span>
                </span>
                {slips.map((s) => (
                  <button
                    key={s.slip_number}
                    type="button"
                    onClick={() => setSelectedView(Number(s.round_number))}
                    className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer shrink-0 ${
                      selectedView === Number(s.round_number)
                        ? 'bg-[#1565C0] text-white shadow-xs'
                        : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    Round {s.round_number} ({formatDateOnly(s.dispensed_at)})
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setSelectedView('combined')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer shrink-0 ${
                    isCombined
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Combined Summary
                </button>
              </div>
            )}

            {/* Modal Body */}
            <div className="p-5 max-h-[75vh] overflow-y-auto bg-slate-100/70">
              {loading ? (
                <div className="py-12">
                  <LoadingSpinner label="Loading saved dispense sheet..." />
                </div>
              ) : error ? (
                <div className="p-6 text-center space-y-3 bg-white rounded-xl border border-red-200">
                  <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
                  <p className="text-xs font-bold text-slate-800">{error}</p>
                  <button
                    type="button"
                    onClick={loadSlips}
                    className="px-4 py-1.5 bg-[#1565C0] text-white rounded-lg text-xs font-bold cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : slips.length === 0 ? (
                <div className="p-8 text-center bg-white rounded-xl border border-slate-200 text-xs text-slate-500 space-y-1">
                  <p className="font-bold text-slate-700">No Dispense Record Available Yet</p>
                  <p>Dispense this prescription first to generate an official Pharmacy Dispense Sheet.</p>
                </div>
              ) : (
                sheetBody
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* A4 Print Portal */}
      {sheetBody &&
        createPortal(
          <div id="print-root-dispensing" style={{ display: 'none' }}>
            {sheetBody}
          </div>,
          document.body
        )}

      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 12mm; }
          * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
          #root { display: none !important; }
          #print-root-dispensing { display: block !important; width: 100% !important; background: #ffffff !important; }
        }
      `}</style>
    </>
  );
};
