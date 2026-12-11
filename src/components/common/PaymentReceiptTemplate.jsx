import React from 'react';
import {
  CLINIC_INFO,
  PAYMENT_RECEIPT_TERMS,
  formatBranchHeader,
  parsePhoneLinks,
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
  if (numeric) return `${numeric}Y`;
  return s.toUpperCase().endsWith('Y') ? s : `${s}Y`;
}

/**
 * Shared A4 portrait Word-style Payment Receipt component.
 * Used across Super Admin, Receptionist, PRO / Billing screens, and Print Preview.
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
  receiptNo,
  dateStr,
  feeLabel = 'Treatment Fee',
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
  const branchHeader = formatBranchHeader(branchName);
  const resolvedAddress = sanitizeBranchAddress(branchAddress);
  const resolvedPhone = sanitizeBranchPhone(branchPhone);
  const resolvedEmail = sanitizeBranchEmail(branchEmail);
  const phoneLinks = parsePhoneLinks(resolvedPhone);

  const ageLabel = formatAgeLabel(age);
  const genderLabel = gender ? String(gender).trim().toUpperCase() : '';
  const safeBase = Number.isFinite(Number(baseAmount)) ? Number(baseAmount) : 0;
  const safeDiscount = Number.isFinite(Number(discountAmount)) ? Number(discountAmount) : 0;
  const safeTax = Number.isFinite(Number(taxAmount)) ? Number(taxAmount) : 0;
  const safePaid = Number.isFinite(Number(paidAmount)) ? Number(paidAmount) : 0;
  const safeBalance = Math.max(0, Number.isFinite(Number(balanceAmount)) ? Number(balanceAmount) : 0);
  const safeGrandTotal = Number.isFinite(Number(grandTotal)) ? Number(grandTotal) : 0;

  return (
    <div
      className="wecare-receipt-sheet bg-white text-black mx-auto w-full max-w-[760px] p-5 sm:p-7 border border-slate-300 print:border-none print:p-0 print:max-w-none"
      style={{ fontFamily: "'Times New Roman', Times, Georgia, serif", color: '#000000' }}
    >
      {/* 1. HEADER */}
      <div className="flex items-start gap-4 pb-2.5" style={{ breakInside: 'avoid' }}>
        <div className="shrink-0 flex items-center justify-center">
          <img
            src={CLINIC_INFO.logoSrc}
            alt={CLINIC_INFO.brandName}
            className="h-[96px] w-auto object-contain block"
            onError={(e) => {
              e.target.onerror = null;
              e.target.src = CLINIC_INFO.logoFallbackSrc;
            }}
          />
        </div>

        <div className="flex-1 min-w-0 text-center pt-0.5">
          <h1 className="text-[20px] sm:text-[22px] font-bold uppercase tracking-wide leading-tight text-black m-0">
            {CLINIC_INFO.receiptClinicTitle}
          </h1>
          <div className="text-[16px] sm:text-[17px] font-bold uppercase leading-tight text-black mt-0.5">
            {branchHeader}
          </div>

          <div className="text-[11px] leading-[1.35] text-black mt-1.5 break-words">
            <p className="m-0">{resolvedAddress}</p>
            <p className="m-0">
              <span>Phone: </span>
              {phoneLinks.map((ph, idx) => (
                <React.Fragment key={`${ph.href}-${idx}`}>
                  {idx > 0 && <span> / </span>}
                  <a href={ph.href} className="text-black no-underline hover:underline">
                    {ph.label}
                  </a>
                </React.Fragment>
              ))}
            </p>
            <p className="m-0">
              <span>Email: </span>
              <a href={`mailto:${resolvedEmail}`} className="text-black no-underline hover:underline">
                {resolvedEmail}
              </a>
            </p>
          </div>
        </div>
      </div>

      {/* 2. TITLE + HORIZONTAL LINE */}
      <div className="text-center pt-1 pb-2 border-b border-black" style={{ breakInside: 'avoid' }}>
        <h2 className="text-[15px] font-bold uppercase tracking-wide text-black m-0">
          PAYMENT RECEIPT
        </h2>
      </div>

      {/* Optional compact Receipt No / Date */}
      {(receiptNo || dateStr) && (
        <div className="flex flex-wrap items-center justify-end gap-4 text-[11px] font-bold text-black pt-2">
          {receiptNo && <span>Receipt No: {receiptNo}</span>}
          {dateStr && <span>Date: {dateStr}</span>}
        </div>
      )}

      {/* 3. PATIENT DETAILS */}
      <div className="pt-3 space-y-1 text-[13.5px] leading-snug text-black" style={{ breakInside: 'avoid' }}>
        <div className="font-bold break-words">
          Patient&apos;s Name: <span className="font-bold">{safeText(patientName, '-')}</span>
        </div>

        <div className="font-bold flex flex-wrap gap-x-6 gap-y-0.5">
          <span>Reg No: {safeText(regNo, '-')}</span>
          {ageLabel && <span>Age: {ageLabel}</span>}
        </div>

        {genderLabel && (
          <div className="font-bold">
            Gender: {genderLabel}
          </div>
        )}
      </div>

      {/* 4. PAYMENT DETAILS */}
      <div className="pt-4 space-y-1 text-[13px] leading-snug text-black font-bold" style={{ breakInside: 'avoid' }}>
        <div>
          {feeLabel}: {formatReceiptCurrency(safeBase)}
        </div>

        {Array.isArray(items) && items.length > 1 && (
          <div className="pl-3 space-y-0.5 text-[11.5px] font-normal">
            {items.map((it, idx) => (
              <div key={it.id || idx} className="break-words">
                • {safeText(it.description || it.charge_type, 'Service')}: {formatReceiptCurrency(it.amount)}
              </div>
            ))}
          </div>
        )}

        {safeDiscount > 0 && (
          <div>
            Discount{couponCode ? ` (${couponCode})` : ''}: - {formatReceiptCurrency(safeDiscount)}
          </div>
        )}

        {safeTax > 0 && (
          <div>
            GST / Tax: {formatReceiptCurrency(safeTax)}
          </div>
        )}

        {(safeBalance > 0 || safePaid !== safeGrandTotal) && (
          <div>
            Amount Paid: {formatReceiptCurrency(safePaid)}
          </div>
        )}

        {Array.isArray(payments) && payments.length > 1 && (
          <div className="pl-3 space-y-0.5 text-[11.5px] font-normal">
            {payments.map((p, idx) => (
              <div key={p.payment_id || idx}>
                • Payment {p.payment_id ? `#${p.payment_id} ` : ''}(
                {formatPaymentMethodLabel(p.payment_method)}): {formatReceiptCurrency(p.amount)}
              </div>
            ))}
          </div>
        )}

        <div>
          Balance Amount: {formatReceiptCurrency(safeBalance)}
        </div>

        <div>
          Payment Method: {formatPaymentMethodLabel(paymentMethod)}
        </div>

        <div>
          Grand Total: {formatReceiptCurrency(safeGrandTotal)}
        </div>
      </div>

      {/* 5. TERMS & CONDITIONS */}
      <div className="pt-4 text-black">
        <div className="text-[12.5px] font-bold uppercase underline mb-1.5" style={{ breakInside: 'avoid' }}>
          TERMS &amp; CONDITIONS:
        </div>
        <ul className="list-disc pl-6 space-y-0.5 text-[11px] font-bold leading-[1.32] text-black m-0">
          {terms.map((line, idx) => (
            <li key={idx} style={{ breakInside: 'avoid' }}>
              {line}
            </li>
          ))}
        </ul>
      </div>

      {/* 6. FOOTER / SIGNATURES */}
      <div
        className="pt-12 mt-4 flex items-end justify-between gap-4 text-[13px] leading-snug text-black"
        style={{ breakInside: 'avoid' }}
      >
        <div className="text-left">
          <div>Patient / Attendants Signature</div>
          <div className="mt-1">Mobile:</div>
        </div>

        <div className="text-right">
          <div>Authorized Signatory Cashier</div>
          <div className="mt-1">Name: {CLINIC_INFO.authorizedCashierName}</div>
        </div>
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
        color: #000000 !important;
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
        padding: 0 !important;
        max-width: 100% !important;
      }
    }
  `}</style>
);
