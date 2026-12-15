import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { proApi } from '../../api';
import {
  AlertTriangle,
  ArrowRight,
  X,
  Clock,
  Package,
  CreditCard
} from 'lucide-react';
import { formatCurrency } from '../../utils/moneyUtils';

export function SuperAdminPackageMistakeNotification() {
  const [pkgCorrections, setPkgCorrections] = useState([]);
  const [payCorrections, setPayCorrections] = useState([]);
  const [isOpen, setIsOpen] = useState(false);
  const [dismissedKey, setDismissedKey] = useState(null);
  const navigate = useNavigate();
  const pollTimerRef = useRef(null);
  const autoDismissTimerRef = useRef(null);
  const dismissedKeyRef = useRef(null);

  const fetchOpenCorrections = async () => {
    try {
      const [pkgRes, payRes] = await Promise.allSettled([
        proApi.getPackages({ correction_status: 'open' }),
        proApi.getPaymentHistory({ correction_status: 'open' }),
      ]);

      const pkgs = pkgRes.status === 'fulfilled' && pkgRes.value?.success && Array.isArray(pkgRes.value.data)
        ? pkgRes.value.data
        : [];
      const pays = payRes.status === 'fulfilled' && payRes.value?.success && Array.isArray(payRes.value.data)
        ? payRes.value.data
        : [];

      setPkgCorrections(pkgs);
      setPayCorrections(pays);

      const total = pkgs.length + pays.length;
      const key = `${pkgs.length}-${pays.length}`;

      if (total > 0) {
        if (dismissedKeyRef.current !== key) {
          setIsOpen(true);

          if (autoDismissTimerRef.current) clearTimeout(autoDismissTimerRef.current);
          autoDismissTimerRef.current = setTimeout(() => {
            setIsOpen(false);
          }, 8000);
        }
      } else {
        setIsOpen(false);
        dismissedKeyRef.current = null;
        setDismissedKey(null);
      }
    } catch {
      // Quiet fail on network hiccups
    }
  };

  useEffect(() => {
    fetchOpenCorrections();
    pollTimerRef.current = setInterval(fetchOpenCorrections, 20000);

    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (autoDismissTimerRef.current) clearTimeout(autoDismissTimerRef.current);
    };
  }, []);

  const currentKey = `${pkgCorrections.length}-${payCorrections.length}`;

  const handleDismiss = (e) => {
    e?.stopPropagation();
    setIsOpen(false);
    dismissedKeyRef.current = currentKey;
    setDismissedKey(currentKey);
    if (autoDismissTimerRef.current) clearTimeout(autoDismissTimerRef.current);
  };

  const handleReview = () => {
    setIsOpen(false);
    dismissedKeyRef.current = currentKey;
    setDismissedKey(currentKey);
    const target = pkgCorrections.length === 0 && payCorrections.length > 0
      ? '/billing/package-corrections?tab=payments'
      : '/billing/package-corrections';
    navigate(target);
  };

  const count = pkgCorrections.length + payCorrections.length;
  if (!isOpen || count === 0 || dismissedKey === currentKey) {
    return null;
  }

  const latestPkg = pkgCorrections[0] || null;
  const latestPay = payCorrections[0] || null;
  const showPayFirst = !latestPkg && Boolean(latestPay);

  return (
    <div
      className="fixed bottom-6 right-6 z-50 max-w-md w-full animate-in slide-in-from-bottom-4 duration-300 pointer-events-auto"
      role="alert"
    >
      <div className="bg-white border-2 border-rose-400 rounded-2xl shadow-2xl p-4.5 overflow-hidden relative">
        <div className="absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-rose-500 via-amber-500 to-rose-600" />

        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-100 border border-rose-300 flex items-center justify-center shrink-0 text-rose-700">
              <AlertTriangle className="w-5 h-5" />
            </div>

            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black tracking-wider uppercase bg-rose-600 text-white">
                  MISTAKE REPORTED
                </span>
                <span className="text-[11px] font-bold text-slate-500">
                  {count} Pending Fix{count > 1 ? 'es' : ''}
                </span>
              </div>

              <h4 className="text-sm font-black text-slate-900 leading-snug">
                {showPayFirst ? 'PRO Payment Correction Requested' : 'PRO Package / Payment Correction'}
              </h4>

              {showPayFirst && latestPay ? (
                <div className="text-xs text-slate-600 space-y-0.5 pt-1">
                  <div className="flex items-center gap-1.5 font-bold text-slate-800">
                    <CreditCard className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span>REC-{latestPay.payment_id}</span>
                    <span className="text-slate-400">•</span>
                    <span className="text-blue-700 truncate">{latestPay.patient_name}</span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {String(latestPay.payment_method || '').toUpperCase()} •{' '}
                    <span className="font-bold text-slate-800">{formatCurrency(latestPay.amount)}</span>
                  </div>
                  {latestPay.correction_note && (
                    <p className="text-[11px] text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1 mt-1 line-clamp-2">
                      "{latestPay.correction_note}"
                    </p>
                  )}
                </div>
              ) : latestPkg ? (
                <div className="text-xs text-slate-600 space-y-0.5 pt-1">
                  <div className="flex items-center gap-1.5 font-bold text-slate-800">
                    <Package className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span className="truncate">{latestPkg.package_name}</span>
                    <span className="text-slate-400">•</span>
                    <span className="text-blue-700 truncate">{latestPkg.patient_name}</span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Amount: <span className="font-bold text-slate-800">{formatCurrency(latestPkg.final_amount)}</span>
                  </div>
                  {latestPkg.correction_note && (
                    <p className="text-[11px] text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1 mt-1 line-clamp-2">
                      "{latestPkg.correction_note}"
                    </p>
                  )}
                </div>
              ) : null}

              {count > 1 && (
                <p className="text-[11px] text-rose-700 font-semibold pt-1">
                  {pkgCorrections.length > 0 ? `${pkgCorrections.length} package` : ''}
                  {pkgCorrections.length > 0 && payCorrections.length > 0 ? ' + ' : ''}
                  {payCorrections.length > 0 ? `${payCorrections.length} payment` : ''} mistake(s) pending.
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleDismiss}
            className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 transition cursor-pointer shrink-0"
            title="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
          <span className="text-[10px] text-slate-400 flex items-center gap-1">
            <Clock className="w-3 h-3 text-slate-400" />
            <span>Billing &amp; Finance → Corrections</span>
          </span>

          <button
            type="button"
            onClick={handleReview}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl shadow-xs transition cursor-pointer shrink-0"
          >
            <span>Review &amp; Fix</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
