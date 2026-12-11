import React from 'react';
import {
  CLINIC_INFO,
  formatBranchHeader,
  parsePhoneLinks,
  sanitizeBranchAddress,
  sanitizeBranchPhone,
  sanitizeBranchEmail
} from '../../config/clinicInfo';

/**
 * Shared Clinic Header for non-receipt printable documents (e.g. Refund Voucher, Pharmacy Dispensing Slip).
 */
export const ClinicPrintHeader = ({
  branchName,
  branchAddress,
  branchPhone,
  branchEmail,
  rightBadge,
  rightTitle,
  rightSubtitle,
  badgeClassName = 'bg-slate-100 text-slate-800 border-slate-300'
}) => {
  const branchHeader = formatBranchHeader(branchName);
  const resolvedAddress = sanitizeBranchAddress(branchAddress);
  const resolvedPhone = sanitizeBranchPhone(branchPhone);
  const resolvedEmail = sanitizeBranchEmail(branchEmail);
  const phoneLinks = parsePhoneLinks(resolvedPhone);

  return (
    <div className="flex items-start justify-between gap-3 border-b border-slate-300 pb-3">
      <div className="flex items-start gap-3 min-w-0">
        <div className="shrink-0 flex items-center justify-center">
          <img
            src={CLINIC_INFO.logoSrc}
            alt={CLINIC_INFO.brandName}
            className="h-14 w-auto object-contain"
            onError={(e) => {
              e.target.onerror = null;
              e.target.src = CLINIC_INFO.logoFallbackSrc;
            }}
          />
        </div>
        <div className="min-w-0">
          <h2 className="text-sm font-black uppercase tracking-tight text-slate-900 leading-tight">
            {CLINIC_INFO.receiptClinicTitle}
          </h2>
          <p className="text-xs font-bold uppercase text-slate-800 leading-tight">
            {branchHeader}
          </p>
          <p className="text-[10px] text-slate-700 leading-snug mt-1 break-words">
            {resolvedAddress}
          </p>
          <p className="text-[10px] text-slate-700 leading-snug">
            Phone:{' '}
            {phoneLinks.map((ph, i) => (
              <React.Fragment key={`${ph.href}-${i}`}>
                {i > 0 && ' / '}
                <a href={ph.href} className="text-slate-700 no-underline hover:underline">
                  {ph.label}
                </a>
              </React.Fragment>
            ))}
            {' • '}Email:{' '}
            <a href={`mailto:${resolvedEmail}`} className="text-slate-700 no-underline hover:underline">
              {resolvedEmail}
            </a>
          </p>
        </div>
      </div>

      {(rightBadge || rightTitle || rightSubtitle) && (
        <div className="text-right shrink-0">
          {rightBadge && (
            <span
              className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${badgeClassName}`}
            >
              {rightBadge}
            </span>
          )}
          {rightTitle && (
            <div className="font-mono font-bold text-slate-900 text-xs mt-1">{rightTitle}</div>
          )}
          {rightSubtitle && (
            <div className="text-[10px] text-slate-500 font-mono">{rightSubtitle}</div>
          )}
        </div>
      )}
    </div>
  );
};
