import React, { useState, useEffect, useCallback } from 'react';
import { hrApi } from '../../api';
import { useToast } from '../../context/ToastContext';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { Calendar, IndianRupee, Printer } from 'lucide-react';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const formatINR = (val) => `₹${Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const ATT_BADGE = {
  present: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  half_day: 'bg-orange-100 text-orange-800 border-orange-200',
  casual_leave: 'bg-amber-100 text-amber-800 border-amber-200',
  absent: 'bg-red-100 text-red-700 border-red-200',
  holiday: 'bg-blue-100 text-blue-800 border-blue-200',
};

export const MyAttendanceTab = () => {
  const { showToast } = useToast();
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [data, setData] = useState({ summary: { present: 0, half_day: 0, casual_leave: 0, absent: 0, holiday: 0 }, records: [] });
  const [loading, setLoading] = useState(true);

  const loadMyAttendance = useCallback(async () => {
    setLoading(true);
    try {
      const res = await hrApi.getMyAttendance({ month, year });
      if (res.success && res.data) {
        setData(res.data);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load attendance', 'error');
    } finally {
      setLoading(false);
    }
  }, [month, year, showToast]);

  useEffect(() => {
    loadMyAttendance();
  }, [loadMyAttendance]);

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
          <Calendar className="w-4 h-4 text-blue-600" />
          <span>My Monthly Attendance</span>
        </div>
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
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200">
          <span className="text-[10px] font-bold uppercase text-emerald-700 block">Present</span>
          <span className="text-xl font-black text-emerald-900 font-mono">{data.summary?.present || 0}</span>
        </div>
        <div className="p-3.5 rounded-2xl bg-orange-50 border border-orange-200">
          <span className="text-[10px] font-bold uppercase text-orange-700 block">Half Day</span>
          <span className="text-xl font-black text-orange-900 font-mono">{data.summary?.half_day || 0}</span>
        </div>
        <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200">
          <span className="text-[10px] font-bold uppercase text-amber-700 block">Casual / Approved Leave</span>
          <span className="text-xl font-black text-amber-900 font-mono">{data.summary?.casual_leave || 0}</span>
        </div>
        <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200">
          <span className="text-[10px] font-bold uppercase text-red-700 block">Absent</span>
          <span className="text-xl font-black text-red-900 font-mono">{data.summary?.absent || 0}</span>
        </div>
        <div className="p-3.5 rounded-2xl bg-blue-50 border border-blue-200">
          <span className="text-[10px] font-bold uppercase text-blue-700 block">Holidays</span>
          <span className="text-xl font-black text-blue-900 font-mono">{data.summary?.holiday || 0}</span>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-10"><LoadingSpinner label="Loading attendance..." /></div>
        ) : (data.records || []).length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">No attendance marked for {MONTH_NAMES[month - 1]} {year} yet.</div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
              <tr>
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.records.map((r) => (
                <tr key={r.id || r.attendance_date} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-mono font-bold text-slate-800">{r.attendance_date}</td>
                  <td className="py-3 px-4">
                    <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border ${ATT_BADGE[r.status] || 'bg-slate-100 text-slate-700'}`}>
                      {String(r.status || '').replace('_', ' ')}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-slate-600">{r.remarks || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

export const MySalaryTab = () => {
  const { showToast } = useToast();
  const [salaryData, setSalaryData] = useState({ current: null, history: [] });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    hrApi.getMySalary()
      .then((res) => {
        if (res.success && res.data) setSalaryData(res.data);
      })
      .catch((err) => showToast(err.message || 'Failed to load salary', 'error'))
      .finally(() => setLoading(false));
  }, [showToast]);

  const handlePrint = (r) => {
    const w = window.open('', '_blank', 'width=700,height=640');
    if (!w) return;
    w.document.write(`
      <html><head><title>My Payslip</title>
      <style>
        body { font-family: Arial, sans-serif; padding: 28px; color: #1e293b; }
        table { width: 100%; border-collapse: collapse; margin-top: 16px; }
        th, td { border: 1px solid #cbd5e1; padding: 8px 10px; font-size: 13px; text-align: left; }
        th { background: #f8fafc; }
        .right { text-align: right; }
        .total { font-weight: bold; background: #ecfdf5; }
      </style></head><body>
      <h2>WeCare Homeopathy ERP — Salary Payslip</h2>
      <p><strong>Month:</strong> ${MONTH_NAMES[(r.month || 1) - 1]} ${r.year}</p>
      <p><strong>Employee:</strong> ${r.full_name || ''} (${r.employee_id || ''})</p>
      <table>
        <tr><th>Particulars</th><th class="right">Amount</th></tr>
        <tr><td>Base Monthly Salary</td><td class="right">${formatINR(r.base_salary)}</td></tr>
        <tr><td>Bonus</td><td class="right">+ ${formatINR(r.bonus_amount)}</td></tr>
        <tr><td>LOP Deduction (${r.lop_days} days)</td><td class="right">- ${formatINR(r.lop_deduction)}</td></tr>
        <tr><td>Other Deductions</td><td class="right">- ${formatINR(r.other_deduction)}</td></tr>
        <tr class="total"><td>Net Salary Paid</td><td class="right">${formatINR(r.net_salary)}</td></tr>
      </table>
      <p style="margin-top:16px;font-size:12px;">Paid on ${r.payment_date || '—'} via ${String(r.payment_method || '').replace('_', ' ')}</p>
      <script>window.print();</script></body></html>
    `);
    w.document.close();
  };

  if (loading) return <div className="p-10"><LoadingSpinner label="Loading salary details..." /></div>;

  const cur = salaryData.current;
  return (
    <div className="space-y-4">
      {cur && (
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
              <IndianRupee className="w-4 h-4 text-emerald-600" />
              <span>Current Month Estimate ({MONTH_NAMES[cur.month - 1]} {cur.year})</span>
            </h3>
            <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
              cur.status === 'paid' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
            }`}>
              {cur.status}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <span className="text-[10px] text-slate-500 uppercase font-bold block">Monthly Salary</span>
              <span className="text-base font-black font-mono text-slate-900">{formatINR(cur.base_salary)}</span>
            </div>
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
              <span className="text-[10px] text-amber-700 uppercase font-bold block">Leaves / Allowed CL</span>
              <span className="text-base font-black font-mono text-amber-900">{cur.casual_leave_days} / {cur.allowed_casual_leaves}</span>
            </div>
            <div className="p-3 rounded-xl bg-red-50 border border-red-200">
              <span className="text-[10px] text-red-700 uppercase font-bold block">LOP Deduction ({cur.lop_days}d)</span>
              <span className="text-base font-black font-mono text-red-700">-{formatINR(cur.lop_deduction)}</span>
            </div>
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
              <span className="text-[10px] text-emerald-700 uppercase font-bold block">Net Payable</span>
              <span className="text-base font-black font-mono text-emerald-800">{formatINR(cur.net_salary)}</span>
            </div>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 bg-slate-50/60">
          <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider">Salary Payment History ({salaryData.history.length})</h3>
        </div>
        {salaryData.history.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">No salary payments recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
                <tr>
                  <th className="py-3 px-4">Month</th>
                  <th className="py-3 px-4 text-right">Base</th>
                  <th className="py-3 px-4 text-right">Deduction</th>
                  <th className="py-3 px-4 text-right">Net Paid</th>
                  <th className="py-3 px-4">Paid On / Method</th>
                  <th className="py-3 px-4 text-right">Payslip</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {salaryData.history.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-bold text-slate-900">{MONTH_NAMES[r.month - 1]} {r.year}</td>
                    <td className="py-3 px-4 text-right font-mono">{formatINR(r.base_salary)}</td>
                    <td className="py-3 px-4 text-right font-mono text-red-600">-{formatINR(Number(r.lop_deduction || 0) + Number(r.other_deduction || 0))}</td>
                    <td className="py-3 px-4 text-right font-mono font-black text-emerald-700">{formatINR(r.net_salary)}</td>
                    <td className="py-3 px-4 text-slate-500 uppercase text-[11px]">{r.payment_date || '—'} • {String(r.payment_method || '').replace('_', ' ')}</td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handlePrint(r)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold cursor-pointer"
                      >
                        <Printer className="w-3 h-3" />
                        <span>Print</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
