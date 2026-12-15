import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { proApi } from '../../api';
import {
  Bell,
  RefreshCw,
  Clock,
  CalendarCheck,
  X,
  ArrowRight
} from 'lucide-react';
import { formatCurrency } from '../../utils/moneyUtils';

export function PRORemindersNotification() {
  const [summary, setSummary] = useState({
    renewals: [],
    dues: [],
    acqDues: [],
  });
  const [isOpen, setIsOpen] = useState(false);
  const [dismissedKey, setDismissedKey] = useState(null);
  const navigate = useNavigate();
  const pollTimerRef = useRef(null);
  const autoDismissTimerRef = useRef(null);
  const dismissedKeyRef = useRef(null);

  const fetchReminders = async () => {
    try {
      const [renRes, dueRes, acqRes] = await Promise.allSettled([
        proApi.getRenewalsQueue(),
        proApi.getDuePatients(),
        proApi.getACQPatients(),
      ]);

      const renewals =
        renRes.status === 'fulfilled' && renRes.value?.success
          ? renRes.value.data?.expired_packages || []
          : [];
      const dues =
        dueRes.status === 'fulfilled' && dueRes.value?.success
          ? (dueRes.value.data || []).filter((d) => parseFloat(d.due_amount || 0) > 0)
          : [];
      const acqDues =
        acqRes.status === 'fulfilled' && acqRes.value?.success
          ? (acqRes.value.data || []).filter(
              (a) => a.source_type === 'package_due' || parseFloat(a.due_amount || 0) > 0
            )
          : [];

      setSummary({ renewals, dues, acqDues });

      const total = renewals.length + dues.length + acqDues.length;
      const key = `${renewals.length}-${dues.length}-${acqDues.length}`;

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
    fetchReminders();
    pollTimerRef.current = setInterval(fetchReminders, 30000);

    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (autoDismissTimerRef.current) clearTimeout(autoDismissTimerRef.current);
    };
  }, []);

  const currentKey = `${summary.renewals.length}-${summary.dues.length}-${summary.acqDues.length}`;

  const handleDismiss = (e) => {
    e?.stopPropagation();
    setIsOpen(false);
    dismissedKeyRef.current = currentKey;
    setDismissedKey(currentKey);
    if (autoDismissTimerRef.current) clearTimeout(autoDismissTimerRef.current);
  };

  const handleGo = (path) => {
    setIsOpen(false);
    dismissedKeyRef.current = currentKey;
    setDismissedKey(currentKey);
    navigate(path);
  };

  const totalCount = summary.renewals.length + summary.dues.length + summary.acqDues.length;
  if (!isOpen || totalCount === 0 || dismissedKey === currentKey) {
    return null;
  }

  const latestRenewal = summary.renewals[0];
  const totalDueAmt = summary.dues.reduce((s, d) => s + parseFloat(d.due_amount || 0), 0);

  return (
    <div
      className="fixed bottom-6 right-6 z-50 max-w-md w-full animate-in slide-in-from-bottom-4 duration-300 pointer-events-auto"
      role="alert"
    >
      <div className="bg-white border-2 border-blue-500 rounded-2xl shadow-2xl p-4.5 overflow-hidden relative">
        <div className="absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-[#1565C0] via-amber-500 to-emerald-500" />

        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-100 border border-blue-200 flex items-center justify-center shrink-0 text-[#1565C0]">
              <Bell className="w-5 h-5" />
            </div>

            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black tracking-wider uppercase bg-[#1565C0] text-white">
                  REMINDERS
                </span>
                <span className="text-[11px] font-bold text-slate-500">
                  {totalCount} Active Alert{totalCount > 1 ? 's' : ''}
                </span>
              </div>

              <h4 className="text-sm font-black text-slate-900 leading-snug">
                Renewals &amp; Payment Reminders
              </h4>

              <div className="text-xs text-slate-600 space-y-1 pt-1">
                {summary.renewals.length > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <RefreshCw className="w-3 h-3 text-amber-600 shrink-0" />
                    <span>
                      <strong className="text-slate-900">{summary.renewals.length}</strong> Package / Medicine Renewal{summary.renewals.length > 1 ? 's' : ''}
                      {latestRenewal?.patient_name ? ` (e.g., ${latestRenewal.patient_name})` : ''}
                    </span>
                  </div>
                )}

                {summary.dues.length > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <Clock className="w-3 h-3 text-red-600 shrink-0" />
                    <span>
                      <strong className="text-slate-900">{summary.dues.length}</strong> Due Reminder{summary.dues.length > 1 ? 's' : ''} ({formatCurrency(totalDueAmt)})
                    </span>
                  </div>
                )}

                {summary.acqDues.length > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <CalendarCheck className="w-3 h-3 text-emerald-600 shrink-0" />
                    <span>
                      <strong className="text-slate-900">{summary.acqDues.length}</strong> Completed Package Due{summary.acqDues.length > 1 ? 's' : ''} (ACQ)
                    </span>
                  </div>
                )}
              </div>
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

        <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-end gap-2">
          {summary.renewals.length > 0 && (
            <button
              type="button"
              onClick={() => handleGo('/pro/crm/renewals')}
              className="inline-flex items-center gap-1 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold rounded-xl shadow-xs transition cursor-pointer"
            >
              <span>Renewals ({summary.renewals.length})</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          )}
          {summary.dues.length > 0 && (
            <button
              type="button"
              onClick={() => handleGo('/pro/crm/dues')}
              className="inline-flex items-center gap-1 px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold rounded-xl shadow-xs transition cursor-pointer"
            >
              <span>Dues ({summary.dues.length})</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          )}
          {summary.acqDues.length > 0 && (
            <button
              type="button"
              onClick={() => handleGo('/pro/crm/acq')}
              className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#1565C0] hover:bg-blue-700 text-white text-[11px] font-bold rounded-xl shadow-xs transition cursor-pointer"
            >
              <span>ACQ ({summary.acqDues.length})</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
