import React, { useState, useEffect, useCallback } from 'react';
import { hrApi } from '../../api';
import { useToast } from '../../context/ToastContext';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import {
  CheckCircle2,
  XCircle,
  Calendar,
  Save,
  IndianRupee,
  Printer,
  Settings,
  RefreshCw,
  X,
  Search,
  Eye,
} from 'lucide-react';

const ATTENDANCE_OPTIONS = [
  { value: 'present', label: 'Present', cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  { value: 'half_day', label: 'Half Day', cls: 'bg-orange-100 text-orange-800 border-orange-300' },
  { value: 'casual_leave', label: 'Casual Leave', cls: 'bg-amber-100 text-amber-800 border-amber-300' },
  { value: 'absent', label: 'Absent', cls: 'bg-red-100 text-red-700 border-red-300' },
  { value: 'holiday', label: 'Holiday', cls: 'bg-blue-100 text-blue-800 border-blue-300' },
];

const formatINR = (val) => `₹${Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const AttendanceMarkingTab = () => {
  const { showToast } = useToast();
  const [selectedDate, setSelectedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [rows, setRows] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [draft, setDraft] = useState({}); // { [user_id]: { status, remarks } }
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const now = new Date();
  const [viewStaff, setViewStaff] = useState(null); // { user_id, full_name, employee_id, role }
  const [viewMonth, setViewMonth] = useState(now.getMonth() + 1);
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewCalendarData, setViewCalendarData] = useState(null);
  const [viewLoading, setViewLoading] = useState(false);

  const loadStaffCalendar = useCallback(async (userId, m, y) => {
    if (!userId) return;
    setViewLoading(true);
    try {
      const res = await hrApi.getStaffMonthlyAttendance(userId, { month: m, year: y });
      if (res.success) setViewCalendarData(res.data);
    } catch (err) {
      showToast(err.message || 'Failed to load monthly calendar', 'error');
    } finally {
      setViewLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (viewStaff) {
      loadStaffCalendar(viewStaff.user_id, viewMonth, viewYear);
    }
  }, [viewStaff, viewMonth, viewYear, loadStaffCalendar]);

  const loadDaily = useCallback(async () => {
    setLoading(true);
    try {
      const res = await hrApi.getDailyAttendance({ date: selectedDate });
      if (res.success) {
        const list = res.data || [];
        setRows(list);
        const initDraft = {};
        list.forEach((r) => {
          initDraft[r.user_id] = {
            status: r.effective_status || null,
            remarks: r.attendance_remarks || (r.approved_leave_type ? `Approved ${r.approved_leave_type}` : ''),
          };
        });
        setDraft(initDraft);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load attendance', 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedDate, showToast]);

  useEffect(() => {
    loadDaily();
  }, [loadDaily]);

  const handleMarkAllPresent = () => {
    const next = { ...draft };
    rows.forEach((r) => {
      if (!r.approved_leave_type) {
        next[r.user_id] = { ...(next[r.user_id] || {}), status: 'present' };
      }
    });
    setDraft(next);
  };

  const handleSave = async () => {
    const records = rows
      .filter((r) => Boolean(draft[r.user_id]?.status))
      .map((r) => ({
        user_id: r.user_id,
        status: draft[r.user_id].status,
        remarks: draft[r.user_id]?.remarks || '',
      }));
    if (records.length === 0) {
      showToast('Please mark attendance for at least one staff member before saving', 'warning');
      return;
    }
    setSaving(true);
    try {
      const res = await hrApi.saveDailyAttendance({ date: selectedDate, records });
      if (res.success) {
        showToast(`Attendance saved for ${selectedDate}`, 'success');
        loadDaily();
      } else {
        showToast(res.message || 'Failed to save attendance', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to save attendance', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-blue-600" />
            <span className="text-xs font-bold text-slate-700">Attendance Date:</span>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="px-3 py-1.5 text-xs font-bold rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setSelectedDate(new Date().toISOString().slice(0, 10))}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                selectedDate === new Date().toISOString().slice(0, 10)
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'
              }`}
            >
              Today
            </button>
          </div>
          <button
            type="button"
            onClick={handleMarkAllPresent}
            className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-xl text-xs font-bold transition cursor-pointer"
          >
            Mark All Present
          </button>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2 text-slate-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search staff name, ID, role..."
              className="w-52 pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadDaily}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || rows.length === 0}
            className="flex items-center gap-1.5 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-xs transition disabled:opacity-50 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save Attendance'}</span>
          </button>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-10"><LoadingSpinner label="Loading staff list..." /></div>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">No active staff members found in this branch.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
                <tr>
                  <th className="py-3 px-4">Staff Member</th>
                  <th className="py-3 px-4">Role / Designation</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Remarks</th>
                  <th className="py-3 px-4 text-right">Calendar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows
                  .filter((r) => {
                    if (!searchTerm.trim()) return true;
                    const q = searchTerm.toLowerCase();
                    return (
                      (r.full_name || '').toLowerCase().includes(q) ||
                      (r.employee_id || '').toLowerCase().includes(q) ||
                      (r.role || '').toLowerCase().includes(q)
                    );
                  })
                  .map((r) => {
                  const currentStatus = draft[r.user_id]?.status || null;
                  return (
                    <tr key={r.user_id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">{r.full_name}</div>
                        <div className="text-[10px] font-mono text-slate-400">{r.employee_id || `User #${r.user_id}`}</div>
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-bold text-[10px] uppercase">
                          {r.role}
                        </span>
                        {r.approved_leave_type && (
                          <span className="ml-2 px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-bold">
                            Approved {r.approved_leave_type}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1.5">
                          {ATTENDANCE_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() =>
                                setDraft((prev) => ({
                                  ...prev,
                                  [r.user_id]: { ...(prev[r.user_id] || {}), status: opt.value },
                                }))
                              }
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                                currentStatus === opt.value
                                  ? opt.cls
                                  : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <input
                          type="text"
                          value={draft[r.user_id]?.remarks || ''}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              [r.user_id]: { ...(prev[r.user_id] || {}), remarks: e.target.value },
                            }))
                          }
                          placeholder="Optional note..."
                          className="w-full max-w-xs px-2.5 py-1 text-xs rounded-lg border border-slate-200 focus:border-blue-500 focus:outline-none"
                        />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            const [yy, mm] = selectedDate.split('-').map(Number);
                            setViewYear(yy || now.getFullYear());
                            setViewMonth(mm || now.getMonth() + 1);
                            setViewStaff(r);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg text-[11px] font-bold transition cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Monthly Attendance Calendar Modal */}
      {viewStaff && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-2xl w-full p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-black text-slate-900">
                  {viewStaff.full_name} — Monthly Attendance Calendar
                </h3>
                <p className="text-[11px] text-slate-500">
                  {viewStaff.employee_id || `User #${viewStaff.user_id}`} • <span className="uppercase font-bold">{viewStaff.role}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setViewStaff(null);
                  setViewCalendarData(null);
                }}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <select
                  value={viewMonth}
                  onChange={(e) => setViewMonth(parseInt(e.target.value, 10))}
                  className="px-3 py-1.5 text-xs font-bold rounded-xl border border-slate-300 bg-white"
                >
                  {MONTH_NAMES.map((mName, idx) => (
                    <option key={mName} value={idx + 1}>{mName}</option>
                  ))}
                </select>
                <input
                  type="number"
                  value={viewYear}
                  onChange={(e) => setViewYear(parseInt(e.target.value, 10) || now.getFullYear())}
                  className="w-20 px-3 py-1.5 text-xs font-bold rounded-xl border border-slate-300 bg-white"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold">
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300">Present: {viewCalendarData?.summary?.present || 0}</span>
                <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-800 border border-orange-300">Half Day: {viewCalendarData?.summary?.half_day || 0}</span>
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">Casual Leave: {viewCalendarData?.summary?.casual_leave || 0}</span>
                <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 border border-red-300">Absent: {viewCalendarData?.summary?.absent || 0}</span>
                <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 border border-blue-300">Holiday: {viewCalendarData?.summary?.holiday || 0}</span>
                <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200">Future / Unmarked</span>
              </div>
            </div>

            {viewLoading ? (
              <div className="py-10"><LoadingSpinner label="Loading calendar..." /></div>
            ) : (
              (() => {
                const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
                const firstDayOfWeek = new Date(viewYear, viewMonth - 1, 1).getDay(); // 0=Sun
                const todayStr = new Date().toISOString().slice(0, 10);
                const recordByDate = new Map();
                (viewCalendarData?.records || []).forEach((rec) => {
                  recordByDate.set(rec.attendance_date, rec);
                });

                const statusStyles = {
                  present: 'bg-emerald-500 text-white border-emerald-600',
                  half_day: 'bg-orange-400 text-white border-orange-500',
                  casual_leave: 'bg-amber-400 text-slate-900 border-amber-500',
                  absent: 'bg-red-500 text-white border-red-600',
                  holiday: 'bg-blue-500 text-white border-blue-600',
                };

                const cells = [];
                for (let i = 0; i < firstDayOfWeek; i++) {
                  cells.push(<div key={`empty-${i}`} className="h-14 rounded-xl" />);
                }
                for (let d = 1; d <= daysInMonth; d++) {
                  const dateIso = `${viewYear}-${String(viewMonth).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
                  const rec = recordByDate.get(dateIso);
                  const isFuture = dateIso > todayStr;
                  const cellCls = rec && statusStyles[rec.status]
                    ? statusStyles[rec.status]
                    : isFuture
                    ? 'bg-slate-100 text-slate-400 border-slate-200'
                    : 'bg-slate-50 text-slate-500 border-slate-200';
                  const statusLabel = rec
                    ? String(rec.status).replace('_', ' ')
                    : isFuture
                    ? 'Future'
                    : 'Unmarked';
                  cells.push(
                    <div
                      key={dateIso}
                      title={`${dateIso}: ${statusLabel}${rec?.remarks ? ` (${rec.remarks})` : ''}`}
                      className={`h-14 rounded-xl border p-1.5 flex flex-col justify-between transition ${cellCls}`}
                    >
                      <span className="text-xs font-black leading-none">{d}</span>
                      <span className="text-[9px] font-bold uppercase truncate">{statusLabel}</span>
                    </div>
                  );
                }

                return (
                  <div className="space-y-2">
                    <div className="grid grid-cols-7 gap-2 text-center text-[10px] font-bold text-slate-400 uppercase">
                      <div>Sun</div><div>Mon</div><div>Tue</div><div>Wed</div><div>Thu</div><div>Fri</div><div>Sat</div>
                    </div>
                    <div className="grid grid-cols-7 gap-2">{cells}</div>
                  </div>
                );
              })()
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export const SalaryPayrollTab = () => {
  const { showToast } = useToast();
  const now = new Date();
  const [subMode, setSubMode] = useState('payroll'); // 'payroll' | 'setup'
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [payrollRows, setPayrollRows] = useState([]);
  const [configs, setConfigs] = useState([]);
  const [configDraft, setConfigDraft] = useState({});
  const [loading, setLoading] = useState(true);
  const [savingConfigId, setSavingConfigId] = useState(null);

  const [payModal, setPayModal] = useState(null);
  const [payForm, setPayForm] = useState({
    bonus_amount: '0',
    other_deduction: '0',
    payment_method: 'bank_transfer',
    payment_reference: '',
    payment_date: now.toISOString().slice(0, 10),
    remarks: '',
  });
  const [paying, setPaying] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      if (subMode === 'payroll') {
        const res = await hrApi.getMonthlyPayroll({ month, year });
        if (res.success) setPayrollRows(res.data || []);
      } else {
        const res = await hrApi.getSalaryConfigs();
        if (res.success) {
          const list = res.data || [];
          setConfigs(list);
          const init = {};
          list.forEach((c) => {
            init[c.user_id] = {
              monthly_salary: String(c.monthly_salary || 0),
              casual_leaves_per_month: String(c.casual_leaves_per_month ?? 1),
              bank_account: c.bank_account || '',
            };
          });
          setConfigDraft(init);
        }
      }
    } catch (err) {
      showToast(err.message || 'Failed to load salary data', 'error');
    } finally {
      setLoading(false);
    }
  }, [subMode, month, year, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSaveConfig = async (userId) => {
    const d = configDraft[userId];
    if (!d) return;
    setSavingConfigId(userId);
    try {
      const res = await hrApi.updateSalaryConfig(userId, {
        monthly_salary: parseFloat(d.monthly_salary || 0),
        casual_leaves_per_month: parseInt(d.casual_leaves_per_month || 0, 10),
        bank_account: d.bank_account,
      });
      if (res.success) {
        showToast('Salary & Casual Leave setup saved', 'success');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to save config', 'error');
    } finally {
      setSavingConfigId(null);
    }
  };

  const handlePaySubmit = async (e) => {
    e.preventDefault();
    if (!payModal) return;
    setPaying(true);
    try {
      const res = await hrApi.payStaffSalary({
        user_id: payModal.user_id,
        month,
        year,
        bonus_amount: parseFloat(payForm.bonus_amount || 0) || 0,
        other_deduction: parseFloat(payForm.other_deduction || 0) || 0,
        payment_method: payForm.payment_method,
        payment_reference: payForm.payment_reference,
        payment_date: payForm.payment_date,
        remarks: payForm.remarks,
      });
      if (res.success) {
        showToast(`Salary paid to ${payModal.full_name}`, 'success');
        setPayModal(null);
        loadData();
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to pay salary', 'error');
    } finally {
      setPaying(false);
    }
  };

  const handlePrintPayslip = (r) => {
    const w = window.open('', '_blank', 'width=720,height=680');
    if (!w) return;
    w.document.write(`
      <html><head><title>Payslip - ${r.full_name}</title>
      <style>
        body { font-family: Arial, sans-serif; padding: 28px; color: #1e293b; }
        h2 { margin: 0 0 4px; }
        table { width: 100%; border-collapse: collapse; margin-top: 16px; }
        th, td { border: 1px solid #cbd5e1; padding: 8px 10px; font-size: 13px; text-align: left; }
        th { background: #f8fafc; }
        .right { text-align: right; }
        .total { font-weight: bold; background: #ecfdf5; }
      </style></head><body>
      <h2>WeCare Homeopathy ERP — Salary Payslip</h2>
      <p><strong>Month:</strong> ${MONTH_NAMES[(r.month || month) - 1]} ${r.year || year}</p>
      <p><strong>Employee:</strong> ${r.full_name} (${r.employee_id || `User #${r.user_id}`}) • <strong>Role:</strong> ${r.role}</p>
      <table>
        <tr><th>Attendance Summary</th><th class="right">Days</th></tr>
        <tr><td>Days in Month</td><td class="right">${r.days_in_month}</td></tr>
        <tr><td>Present / Half Days / Holidays</td><td class="right">${r.present_days} / ${r.half_days || 0} / ${r.holiday_days}</td></tr>
        <tr><td>Leaves Taken / Allowed CL</td><td class="right">${r.casual_leave_days} / ${r.allowed_casual_leaves}</td></tr>
        <tr><td>Absent + Excess Leave (LOP Days)</td><td class="right">${r.lop_days}</td></tr>
      </table>
      <table>
        <tr><th>Earnings &amp; Deductions</th><th class="right">Amount</th></tr>
        <tr><td>Monthly Base Salary</td><td class="right">${formatINR(r.base_salary)}</td></tr>
        <tr><td>Bonus / Incentives</td><td class="right">+ ${formatINR(r.bonus_amount)}</td></tr>
        <tr><td>Leave / Absent Deduction (LOP)</td><td class="right">- ${formatINR(r.lop_deduction)}</td></tr>
        <tr><td>Other Deductions</td><td class="right">- ${formatINR(r.other_deduction)}</td></tr>
        <tr class="total"><td>Net Paid Salary</td><td class="right">${formatINR(r.net_salary)}</td></tr>
      </table>
      <p style="margin-top:16px;font-size:12px;"><strong>Status:</strong> ${String(r.status).toUpperCase()} ${r.payment_date ? `• Paid on ${r.payment_date} via ${String(r.payment_method || '').replace('_', ' ')}` : ''}</p>
      <script>window.print();</script></body></html>
    `);
    w.document.close();
  };

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSubMode('payroll')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
              subMode === 'payroll' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <IndianRupee className="w-3.5 h-3.5" />
            <span>Month-End Payroll</span>
          </button>
          <button
            type="button"
            onClick={() => setSubMode('setup')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
              subMode === 'setup' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Salary &amp; Casual Leave Setup</span>
          </button>
        </div>

        {subMode === 'payroll' && (
          <div className="flex items-center gap-2">
            <select
              value={month}
              onChange={(e) => setMonth(parseInt(e.target.value, 10))}
              className="px-3 py-1.5 text-xs font-bold rounded-xl border border-slate-300 bg-white"
            >
              {MONTH_NAMES.map((mName, idx) => (
                <option key={mName} value={idx + 1}>{mName}</option>
              ))}
            </select>
            <input
              type="number"
              value={year}
              onChange={(e) => setYear(parseInt(e.target.value, 10) || now.getFullYear())}
              className="w-20 px-3 py-1.5 text-xs font-bold rounded-xl border border-slate-300 bg-white"
            />
          </div>
        )}
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-10"><LoadingSpinner label="Loading salary data..." /></div>
        ) : subMode === 'setup' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
                <tr>
                  <th className="py-3 px-4">Staff Member</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">Overall Monthly Salary (₹)</th>
                  <th className="py-3 px-4">Casual Leaves / Month</th>
                  <th className="py-3 px-4">Bank / UPI Info</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {configs.map((c) => {
                  const d = configDraft[c.user_id] || { monthly_salary: '0', casual_leaves_per_month: '1', bank_account: '' };
                  return (
                    <tr key={c.user_id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">{c.full_name}</div>
                        <div className="text-[10px] font-mono text-slate-400">{c.employee_id || `User #${c.user_id}`}</div>
                      </td>
                      <td className="py-3 px-4 uppercase text-[10px] font-bold text-slate-600">{c.role}</td>
                      <td className="py-3 px-4">
                        <input
                          type="number"
                          min="0"
                          value={d.monthly_salary}
                          onChange={(e) =>
                            setConfigDraft((prev) => ({
                              ...prev,
                              [c.user_id]: { ...d, monthly_salary: e.target.value },
                            }))
                          }
                          className="w-32 px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono font-bold text-xs"
                        />
                      </td>
                      <td className="py-3 px-4">
                        <input
                          type="number"
                          min="0"
                          value={d.casual_leaves_per_month}
                          onChange={(e) =>
                            setConfigDraft((prev) => ({
                              ...prev,
                              [c.user_id]: { ...d, casual_leaves_per_month: e.target.value },
                            }))
                          }
                          className="w-20 px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono font-bold text-xs"
                        />
                      </td>
                      <td className="py-3 px-4">
                        <input
                          type="text"
                          value={d.bank_account}
                          onChange={(e) =>
                            setConfigDraft((prev) => ({
                              ...prev,
                              [c.user_id]: { ...d, bank_account: e.target.value },
                            }))
                          }
                          placeholder="Account / UPI (optional)"
                          className="w-44 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs"
                        />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => handleSaveConfig(c.user_id)}
                          disabled={savingConfigId === c.user_id}
                          className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          {savingConfigId === c.user_id ? 'Saving...' : 'Save'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
                <tr>
                  <th className="py-3 px-4">Staff Member</th>
                  <th className="py-3 px-4 text-right">Base Salary</th>
                  <th className="py-3 px-4 text-center">Present / Half / Hol</th>
                  <th className="py-3 px-4 text-center">Leaves / CL</th>
                  <th className="py-3 px-4 text-center">LOP Days</th>
                  <th className="py-3 px-4 text-right">LOP Deduction</th>
                  <th className="py-3 px-4 text-right">Payable Salary</th>
                  <th className="py-3 px-4 text-center">Status</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payrollRows.map((r) => (
                  <tr key={r.user_id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <div className="font-bold text-slate-900">{r.full_name}</div>
                      <div className="text-[10px] text-slate-400 uppercase">{r.role} • {r.employee_id || `#${r.user_id}`}</div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-bold text-slate-800">{formatINR(r.base_salary)}</td>
                    <td className="py-3 px-4 text-center font-mono">{r.present_days} / {r.half_days || 0} / {r.holiday_days}</td>
                    <td className="py-3 px-4 text-center font-mono">
                      {r.casual_leave_days} / {r.allowed_casual_leaves}
                    </td>
                    <td className="py-3 px-4 text-center font-mono font-bold text-red-600">{r.lop_days}</td>
                    <td className="py-3 px-4 text-right font-mono text-red-600">-{formatINR(r.lop_deduction)}</td>
                    <td className="py-3 px-4 text-right font-mono font-black text-emerald-700">{formatINR(r.net_salary)}</td>
                    <td className="py-3 px-4 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        r.status === 'paid' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                      }`}>
                        {r.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      {r.status === 'paid' ? (
                        <button
                          type="button"
                          onClick={() => handlePrintPayslip(r)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold cursor-pointer"
                        >
                          <Printer className="w-3 h-3" />
                          <span>Payslip</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setPayModal(r);
                            setPayForm({
                              bonus_amount: '0',
                              other_deduction: '0',
                              payment_method: 'bank_transfer',
                              payment_reference: '',
                              payment_date: new Date().toISOString().slice(0, 10),
                              remarks: '',
                            });
                          }}
                          className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold cursor-pointer"
                        >
                          Pay Salary
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Pay Salary Modal */}
      {payModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-black text-slate-900">
                Pay Salary: {payModal.full_name} ({MONTH_NAMES[month - 1]} {year})
              </h3>
              <button type="button" onClick={() => setPayModal(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handlePaySubmit} className="space-y-3 text-xs">
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1">
                <div className="flex justify-between"><span>Base Salary:</span><strong className="font-mono">{formatINR(payModal.base_salary)}</strong></div>
                <div className="flex justify-between text-red-600"><span>LOP Deduction ({payModal.lop_days} days):</span><strong className="font-mono">-{formatINR(payModal.lop_deduction)}</strong></div>
                <div className="flex justify-between text-emerald-700 border-t border-slate-200 pt-1">
                  <span className="font-bold">Net Payable:</span>
                  <strong className="font-mono text-sm">
                    {formatINR(Math.max(0, payModal.base_salary - payModal.lop_deduction + (parseFloat(payForm.bonus_amount || 0) || 0) - (parseFloat(payForm.other_deduction || 0) || 0)))}
                  </strong>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Bonus (₹)</label>
                  <input
                    type="number"
                    min="0"
                    value={payForm.bonus_amount}
                    onChange={(e) => setPayForm({ ...payForm, bonus_amount: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Other Deduction (₹)</label>
                  <input
                    type="number"
                    min="0"
                    value={payForm.other_deduction}
                    onChange={(e) => setPayForm({ ...payForm, other_deduction: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Payment Method</label>
                  <select
                    value={payForm.payment_method}
                    onChange={(e) => setPayForm({ ...payForm, payment_method: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white"
                  >
                    <option value="bank_transfer">Bank Transfer</option>
                    <option value="upi">UPI</option>
                    <option value="cash">Cash</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Payment Date</label>
                  <input
                    type="date"
                    value={payForm.payment_date}
                    onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Transaction Reference / Remarks</label>
                <input
                  type="text"
                  value={payForm.payment_reference}
                  onChange={(e) => setPayForm({ ...payForm, payment_reference: e.target.value })}
                  placeholder="Optional UTR / receipt note..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setPayModal(null)} className="px-4 py-2 bg-slate-100 rounded-xl font-bold text-slate-600 cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={paying}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold cursor-pointer disabled:opacity-50"
                >
                  {paying ? 'Processing...' : 'Confirm & Pay Salary'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
