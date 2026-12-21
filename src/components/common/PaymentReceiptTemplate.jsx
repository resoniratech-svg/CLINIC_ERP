import React from 'react';
import { CheckCircle2, User } from 'lucide-react';
import {
  CLINIC_INFO,
  PAYMENT_RECEIPT_TERMS,
  sanitizeBranchAddress,
  sanitizeBranchPhone,
  sanitizeBranchEmail
} from '../../config/clinicInfo';

export function formatReceiptCurrency(val) {
  const num = Number(val);
  const safe = Number.isFinite(num) ? num : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(safe);
}

function safeText(val, fallback = '-') {
  if (val === null || val === undefined) return fallback;
  const s = String(val).trim();
  if (!s || ['null', 'undefined', 'nan'].includes(s.toLowerCase())) return fallback;
  return s;
}

export function formatPaymentMethodLabel(method) {
  const s = safeText(method, '-');
  if (s === '-') return '-';
  const map = {
    upi: 'UPI',
    cash: 'Cash',
    card: 'Card',
    net_banking: 'Net Banking',
    razorpay: 'Razorpay',
    bajaj_pay: 'Bajaj Pay'
  };
  return s
    .split('+')
    .map((part) => {
      const cleaned = part.trim().toLowerCase().replace(/\s+/g, '_');
      if (map[cleaned]) return map[cleaned];
      return part
        .trim()
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
    })
    .join(' + ');
}

function formatAgeLabel(age) {
  if (age === null || age === undefined) return '';
  const s = String(age).trim();
  if (!s || ['null', 'undefined', 'nan'].includes(s.toLowerCase())) return '';
  const numeric = s.replace(/[^0-9]/g, '');
  if (numeric) return `${numeric} yrs`;
  return s;
}

function formatDoctorDisplay(name) {
  const cleaned = safeText(name, '');
  if (!cleaned || cleaned === 'Doctor') return 'Attending Physician';
  return cleaned.startsWith('Dr.') ? cleaned : `Dr. ${cleaned}`;
}

function formatShortDate(val) {
  if (!val) return '';
  const d = new Date(val);
  if (isNaN(d.getTime())) return String(val);
  return d.toLocaleDateString('en-IN');
}

/**
 * Shared A4 portrait modern Invoice / Payment Receipt component.
 * Used across Receptionist, PRO / Billing screens, and Print Preview.
 */
export const PaymentReceiptTemplate = ({
  branchName,
  branchAddress,
  branchPhone,
  branchEmail,
  patientName,
  regNo,
  age,
  gender,
  patientMobile,
  patientAltMobile,
  patientLocation,
  renewalDate,
  doctorName,
  doctorSpecialization,
  billNumber,
  receiptNo,
  dateStr,
  memoLabel = 'PAYMENT RECEIPT',
  billTypeLabel = 'Consultation Charges',
  feeCategory = 'Consultation',
  feeLabel = 'Consultation Fee',
  baseAmount = 0,
  discountAmount = 0,
  couponCode,
  taxAmount = 0,
  paidAmount = 0,
  balanceAmount = 0,
  paymentMethod = 'Cash',
  grandTotal = 0,
  items = [],
  payments = [],
  cashierName,
  terms = PAYMENT_RECEIPT_TERMS
}) => {
  const displayBranch = safeText(branchName, CLINIC_INFO.defaultBranchName);
  const resolvedAddress = sanitizeBranchAddress(branchAddress);
  const resolvedPhone = sanitizeBranchPhone(branchPhone);
  const resolvedEmail = sanitizeBranchEmail(branchEmail);

  const ageLabel = formatAgeLabel(age);
  const genderLabel = gender ? String(gender).trim().toUpperCase() : '';
  const locationLabel = safeText(patientLocation, '').toUpperCase();
  const demoParts = [ageLabel, genderLabel, locationLabel].filter(Boolean);

  const safeBase = Number.isFinite(Number(baseAmount)) ? Number(baseAmount) : 0;
  const safeDiscount = Number.isFinite(Number(discountAmount)) ? Number(discountAmount) : 0;
  const safeTax = Number.isFinite(Number(taxAmount)) ? Number(taxAmount) : 0;
  const safePaid = Number.isFinite(Number(paidAmount)) ? Number(paidAmount) : 0;
  const safeBalance = Math.max(0, Number.isFinite(Number(balanceAmount)) ? Number(balanceAmount) : 0);
  const safeGrandTotal = Number.isFinite(Number(grandTotal)) ? Number(grandTotal) : 0;

  const isPaidFull = safeBalance <= 0.009;
  const isPartial = !isPaidFull && safePaid > 0;

  const lineItems =
    Array.isArray(items) && items.length > 0
      ? items.map((it, idx) => {
          const itemAmt = Number(it.amount ?? it.standard_fee ?? 0) || 0;
          const itemDiscount = Number(it.discount_amount ?? 0) || 0;
          const itemNet =
            it.net_amount !== undefined
              ? Number(it.net_amount)
              : Math.max(0, itemAmt - itemDiscount);
          return {
            key: it.id || it.bill_item_id || idx,
            category: safeText(it.charge_type || feeCategory, feeCategory).replace(/_/g, ' '),
            description: safeText(it.description || feeLabel, feeLabel),
            standardFee: itemAmt,
            discount: itemDiscount,
            netPayable: itemNet
          };
        })
      : [
          {
            key: 'primary-row',
            category: feeCategory,
            description: feeLabel,
            standardFee: safeBase,
            discount: safeDiscount,
            netPayable: safeGrandTotal
          }
        ];

  const displayPayments =
    Array.isArray(payments) && payments.length > 0
      ? payments
      : safePaid > 0
      ? [
          {
            payment_id: receiptNo,
            payment_method: paymentMethod,
            amount: safePaid,
            payment_date: dateStr
          }
        ]
      : [];

  const hasDiscount =
    safeDiscount > 0 || lineItems.some((row) => Number(row.discount || 0) > 0);

  return (
    <div
      className="wecare-receipt-sheet bg-white text-black mx-auto w-full max-w-[780px] p-6 sm:p-8 rounded-2xl border border-slate-300 shadow-xs print:shadow-none print:border-none print:rounded-none print:p-0 print:max-w-none"
      style={{
        fontFamily:
          "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
      }}
    >
      {/* 1. HEADER */}
      <div
        className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-slate-200"
        style={{ breakInside: 'avoid' }}
      >
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-16 h-16 rounded-xl border border-slate-300 bg-white p-1 flex items-center justify-center shrink-0">
            <img
              src={CLINIC_INFO.logoSrc}
              alt={CLINIC_INFO.brandName}
              className="w-full h-full object-contain block"
              onError={(e) => {
                e.target.onerror = null;
                e.target.src = CLINIC_INFO.logoFallbackSrc;
              }}
            />
          </div>

          <div className="min-w-0">
            <h1 className="text-[18px] sm:text-[19px] font-bold text-black leading-tight m-0">
              WeCare Homeopathy Clinics
            </h1>
            <div className="text-[12.5px] font-bold text-[#1565C0] mt-0.5">
              {displayBranch}
            </div>
          </div>
        </div>

        <div className="sm:text-right shrink-0">
          <span className="inline-block px-3 py-0.5 rounded-full border border-slate-400 bg-white text-[10px] font-bold uppercase tracking-wider text-black">
            {memoLabel}
          </span>
          <div className="text-[13.5px] font-bold font-mono text-[#1565C0] mt-1.5">
            {safeText(billNumber || receiptNo, '-')}
          </div>
          {dateStr && (
            <div className="text-[11px] text-black mt-0.5">{dateStr}</div>
          )}
        </div>
      </div>

      {/* 2. PATIENT DETAILS CARD */}
      <div
        className="mt-5 rounded-xl border border-slate-200 bg-white p-4"
        style={{ breakInside: 'avoid' }}
      >
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-black mb-1.5">
            <User className="w-3.5 h-3.5 text-black" />
            <span>Patient Details</span>
          </div>
          <div className="text-[15px] font-bold text-black uppercase break-words">
            {safeText(patientName, '-')}
          </div>
          <div className="text-[12px] text-black flex flex-wrap gap-x-5 gap-y-0.5">
            <span>
              Reg ID:{' '}
              <span className="font-mono font-bold text-[#1565C0]">
                {safeText(regNo, '-')}
              </span>
            </span>
            <span>
              Mobile: <span className="font-mono">{safeText(patientMobile, '-')}</span>
            </span>
            {safeText(patientAltMobile, '') !== '' && (
              <span>
                Alt. Mobile: <span className="font-mono">{patientAltMobile}</span>
              </span>
            )}
            {renewalDate && (
              <span>
                Renewal Date:{' '}
                <span className="font-mono font-bold text-[#1565C0]">
                  {new Date(renewalDate).toLocaleDateString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric'
                  })}
                </span>
              </span>
            )}
          </div>
          {demoParts.length > 0 && (
            <div className="text-[11.5px] text-black pt-0.5">
              {demoParts.join(' • ')}
            </div>
          )}
        </div>
      </div>

      {/* 3. CHARGE BREAKDOWN TABLE */}
      <div
        className="mt-5 rounded-xl border border-slate-200 overflow-hidden"
        style={{ breakInside: 'avoid' }}
      >
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-300 text-[10px] font-bold uppercase tracking-wider text-black">
              <th className="py-2.5 px-3.5 w-10">#</th>
              <th className="py-2.5 px-3.5">Charge Category</th>
              <th className="py-2.5 px-3.5">Description</th>
              <th className="py-2.5 px-3.5 text-right">Standard Fee</th>
              {hasDiscount && (
                <th className="py-2.5 px-3.5 text-right">Discount</th>
              )}
              <th className="py-2.5 px-3.5 text-right">Net Payable</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-[12px]">
            {lineItems.map((row, idx) => (
              <tr key={row.key}>
                <td className="py-3 px-3.5 text-black font-mono">{idx + 1}</td>
                <td className="py-3 px-3.5 font-bold text-black capitalize">
                  {row.category}
                </td>
                <td className="py-3 px-3.5 text-black break-words">
                  {row.description}
                </td>
                <td className="py-3 px-3.5 text-right font-mono text-black">
                  {formatReceiptCurrency(row.standardFee)}
                </td>
                {hasDiscount && (
                  <td className="py-3 px-3.5 text-right font-mono text-red-600 font-semibold">
                    {row.discount > 0 ? `-${formatReceiptCurrency(row.discount)}` : '—'}
                  </td>
                )}
                <td className="py-3 px-3.5 text-right font-mono font-bold text-black">
                  {formatReceiptCurrency(row.netPayable)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 4. PAYMENT STATUS & TOTALS CARD */}
      <div
        className="mt-5 rounded-xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        style={{ breakInside: 'avoid' }}
      >
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-black mb-2">
            Payment Status
          </div>
          {isPaidFull ? (
            <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full border border-emerald-400 bg-emerald-50/70 text-emerald-700 text-[12px] font-bold">
              <CheckCircle2 className="w-4 h-4" />
              <span>PAID IN FULL</span>
            </span>
          ) : isPartial ? (
            <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full border border-amber-400 bg-amber-50/80 text-amber-800 text-[12px] font-bold">
              <span>PARTIALLY PAID</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full border border-red-300 bg-red-50 text-red-700 text-[12px] font-bold">
              <span>PAYMENT DUE</span>
            </span>
          )}
        </div>

        <div className="min-w-[240px] space-y-1.5 text-[12px]">
          <div className="flex items-center justify-between gap-6">
            <span className="text-black">Subtotal:</span>
            <span className="font-mono text-black">{formatReceiptCurrency(safeBase)}</span>
          </div>
          {safeDiscount > 0 && (
            <div className="flex items-center justify-between gap-6 text-emerald-700">
              <span>Discount{couponCode ? ` (${couponCode})` : ''}:</span>
              <span className="font-mono">- {formatReceiptCurrency(safeDiscount)}</span>
            </div>
          )}
          {safeTax > 0 && (
            <div className="flex items-center justify-between gap-6 text-black">
              <span>GST / Tax:</span>
              <span className="font-mono">{formatReceiptCurrency(safeTax)}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-6 pt-1 border-t border-slate-200">
            <span className="font-bold text-black text-[13.5px]">Final Total:</span>
            <span className="font-mono font-bold text-[#1565C0] text-[14.5px]">
              {formatReceiptCurrency(safeGrandTotal)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-6 text-emerald-700 font-semibold">
            <span>Amount Paid:</span>
            <span className="font-mono">{formatReceiptCurrency(safePaid)}</span>
          </div>
          <div className="flex items-center justify-between gap-6 text-red-600 font-semibold">
            <span>Balance Due:</span>
            <span className="font-mono">{formatReceiptCurrency(safeBalance)}</span>
          </div>
        </div>
      </div>

      {/* 5. PAYMENT RECEIPTS LIST */}
      {displayPayments.length > 0 && (
        <div className="mt-5" style={{ breakInside: 'avoid' }}>
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-black mb-2">
            Payment Receipts ({displayPayments.length})
          </div>
          <div className="space-y-2">
            {displayPayments.map((p, idx) => (
              <div
                key={p.payment_id || idx}
                className="rounded-xl border border-emerald-200 bg-emerald-50/20 px-4 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2 text-[12.5px] text-black">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    <strong className="text-black">
                      Receipt #{p.payment_id || idx + 1}
                    </strong>{' '}
                    Via {formatPaymentMethodLabel(p.payment_method || paymentMethod)}
                  </span>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-mono font-bold text-emerald-700 text-[12.5px]">
                    {formatReceiptCurrency(p.amount ?? safePaid)}
                  </div>
                  {(p.payment_date || dateStr) && (
                    <div className="text-[10px] text-black">
                      {formatShortDate(p.payment_date) || dateStr}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 6. TERMS & CONDITIONS */}
      {Array.isArray(terms) && terms.length > 0 && (
        <div
          className="mt-5 rounded-xl border border-slate-300 bg-slate-50/60 p-3.5 text-black"
          style={{ breakInside: 'avoid' }}
        >
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-black underline mb-1.5">
            TERMS &amp; CONDITIONS:
          </div>
          <ul className="list-disc pl-5 space-y-0.5 text-[10px] leading-[1.35] text-black m-0">
            {terms.map((line, idx) => (
              <li key={idx}>{line}</li>
            ))}
          </ul>
        </div>
      )}

      {/* 7. FOOTER / SIGNATURES */}
      <div
        className="mt-8 pt-4 border-t border-slate-300 flex flex-col sm:flex-row sm:items-end justify-between gap-4 text-[11.5px] leading-snug text-black"
        style={{ breakInside: 'avoid' }}
      >
        <div className="text-left space-y-1">
          <div className="font-semibold text-black">Patient / Attendants Signature</div>
          <div>Mobile:</div>
        </div>

        <div className="text-right space-y-1">
          <div className="font-semibold text-black">Authorized Signatory Cashier</div>
          <div>Name: {CLINIC_INFO.authorizedCashierName}</div>
        </div>
      </div>

      {/* 8. BOTTOM CLINIC ADDRESS FOOTER */}
      <div
        className="mt-5 pt-3 border-t border-slate-300 text-center text-[10.5px] text-black leading-snug"
        style={{ breakInside: 'avoid' }}
      >
        <div className="font-bold">WeCare Homeopathy Clinics — {displayBranch}</div>
        <div>{resolvedAddress}</div>
        <div>Ph: {resolvedPhone} • Email: {resolvedEmail}</div>
      </div>
    </div>
  );
};

/**
 * Shared Print CSS for cleanly printing a single body-portaled Payment Receipt on A4 portrait.
 */
export const PaymentReceiptPrintStyles = () => (
  <style>{`
    #print-root-receipt {
      display: none;
    }

    @media print {
      @page {
        size: A4 portrait;
        margin: 12mm;
      }

      html, body {
        margin: 0 !important;
        padding: 0 !important;
        height: auto !important;
        min-height: 0 !important;
        max-height: none !important;
        overflow: visible !important;
        background: #ffffff !important;
        color: #0f172a !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }

      #root {
        display: none !important;
      }

      #print-root-receipt {
        display: block !important;
        position: static !important;
        width: 100% !important;
        max-width: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
      }

      #print-root-receipt .wecare-receipt-sheet {
        border: none !important;
        box-shadow: none !important;
        border-radius: 0 !important;
        padding: 0 !important;
        max-width: 100% !important;
      }
    }
  `}</style>
);
