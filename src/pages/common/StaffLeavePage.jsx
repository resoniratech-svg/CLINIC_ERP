import React, { useState, useEffect, useCallback } from 'react';
import { leavesApi } from '../../api';
import { useToast } from '../../context/ToastContext';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { CalendarOff, Plus, Clock, CheckCircle2, XCircle, RefreshCw, Upload, FileText, X, Calendar, IndianRupee } from 'lucide-react';
import { MyAttendanceTab, MySalaryTab } from './StaffHrTabs';

const LEAVE_TYPES = [
  { value: 'casual', label: 'Casual Leave' },
  { value: 'sick', label: 'Sick Leave' },
  { value: 'earned', label: 'Earned / Privilege Leave' },
  { value: 'emergency', label: 'Emergency Leave' },
  { value: 'other', label: 'Other' },
  { value: 'custom', label: 'Custom (Enter Leave Type)' },
];

const STATUS_STYLE = {
  pending: 'bg-amber-100 text-amber-800 border-amber-200',
  approved: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  rejected: 'bg-red-100 text-red-700 border-red-200',
};

export const StaffLeavePage = () => {
  const { showToast } = useToast();
  const [staffHrTab, setStaffHrTab] = useState('leaves'); // 'leaves' | 'attendance' | 'salary'
  const [leaves, setLeaves] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const todayStr = new Date().toISOString().split('T')[0];
  const [form, setForm] = useState({
    leave_type: 'casual',
    custom_leave_type: '',
    from_date: todayStr,
    to_date: todayStr,
    reason: '',
  });
  const [proofFile, setProofFile] = useState(null); // { name, type, data }

  const fetchMyLeaves = useCallback(async () => {
    setLoading(true);
    try {
      const res = await leavesApi.getMyLeaves();
      if (res.success) {
        setLeaves(res.data || []);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load leave requests', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    fetchMyLeaves();
  }, [fetchMyLeaves]);

  const handleProofChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast('Proof document must be under 5 MB', 'warning');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setProofFile({
        name: file.name,
        type: file.type || 'application/octet-stream',
        data: reader.result,
      });
    };
    reader.readAsDataURL(file);
  };

  const handleViewProof = async (leaveId) => {
    try {
      const res = await leavesApi.fetchProofBlob(leaveId);
      const blob = res instanceof Blob ? res : new Blob([res?.data || res]);
      const url = window.URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      showToast(err.message || 'Failed to open proof document', 'error');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (form.leave_type === 'custom' && !form.custom_leave_type.trim()) {
      showToast('Please enter your custom leave type', 'warning');
      return;
    }
    if (!form.from_date || !form.to_date || !form.reason.trim()) {
      showToast('Please fill From Date, To Date, and Reason', 'warning');
      return;
    }
    if (form.from_date > form.to_date) {
      showToast('From Date cannot be after To Date', 'warning');
      return;
    }

    setSubmitting(true);
    try {
      const resolvedLeaveType =
        form.leave_type === 'custom' ? form.custom_leave_type.trim() : form.leave_type;
      const res = await leavesApi.applyLeave({
        leave_type: resolvedLeaveType,
        from_date: form.from_date,
        to_date: form.to_date,
        reason: form.reason.trim(),
        proof_file_name: proofFile?.name || undefined,
        proof_mime_type: proofFile?.type || undefined,
        proof_data: proofFile?.data || undefined,
      });
      if (res.success) {
        showToast('Leave request submitted to Super Admin', 'success');
        setForm({
          leave_type: 'casual',
          custom_leave_type: '',
          from_date: todayStr,
          to_date: todayStr,
          reason: '',
        });
        setProofFile(null);
        fetchMyLeaves();
      } else {
        showToast(res.message || 'Failed to submit leave request', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to submit leave request', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-black text-slate-900 flex items-center gap-2.5">
            <CalendarOff className="w-5 h-5 text-[#1565C0]" />
            <span>My Leaves, Attendance &amp; Salary</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Apply for leave, track your attendance marked by Super Admin, and view your salary &amp; payslips.
          </p>
        </div>
        <button
          type="button"
          onClick={fetchMyLeaves}
          className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Unified 3-Tab Staff HR Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3 text-xs">
        {[
          { id: 'leaves', label: `My Leaves (${leaves.length})`, icon: CalendarOff },
          { id: 'attendance', label: 'My Attendance', icon: Calendar },
          { id: 'salary', label: 'My Salary', icon: IndianRupee },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setStaffHrTab(t.id)}
              className={`px-4 py-2 rounded-xl font-bold transition flex items-center gap-2 cursor-pointer ${
                staffHrTab === t.id
                  ? 'bg-[#1565C0] text-white shadow-xs'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {staffHrTab === 'attendance' ? (
        <MyAttendanceTab />
      ) : staffHrTab === 'salary' ? (
        <MySalaryTab />
      ) : (
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Apply Leave Form */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5">
          <h2 className="text-sm font-extrabold text-slate-900 flex items-center gap-2 mb-4">
            <Plus className="w-4 h-4 text-[#1565C0]" />
            <span>New Leave Request</span>
          </h2>
          <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Leave Type *</label>
              <select
                value={form.leave_type}
                onChange={(e) => {
                  const val = e.target.value;
                  setForm((prev) => ({
                    ...prev,
                    leave_type: val,
                    custom_leave_type: val === 'custom' ? prev.custom_leave_type : '',
                  }));
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-medium text-slate-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none"
              >
                {LEAVE_TYPES.map((lt) => (
                  <option key={lt.value} value={lt.value}>{lt.label}</option>
                ))}
              </select>
              {form.leave_type === 'custom' && (
                <input
                  type="text"
                  required
                  value={form.custom_leave_type}
                  onChange={(e) => setForm((prev) => ({ ...prev, custom_leave_type: e.target.value }))}
                  placeholder="Enter leave type (e.g. Marriage Leave, Maternity Leave...)"
                  className="mt-2 w-full px-3 py-2 rounded-xl border border-blue-300 bg-blue-50/40 text-slate-800 font-medium focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none"
                />
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">From Date *</label>
                <input
                  type="date"
                  required
                  value={form.from_date}
                  onChange={(e) => setForm((prev) => ({ ...prev, from_date: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">To Date *</label>
                <input
                  type="date"
                  required
                  min={form.from_date}
                  value={form.to_date}
                  onChange={(e) => setForm((prev) => ({ ...prev, to_date: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Reason *</label>
              <textarea
                rows={3}
                required
                value={form.reason}
                onChange={(e) => setForm((prev) => ({ ...prev, reason: e.target.value }))}
                placeholder="Enter reason for leave..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-slate-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Supporting Document / Proof <span className="text-slate-400 font-normal">(Optional • PDF/Image, max 5MB)</span>
              </label>
              {proofFile ? (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-blue-200 bg-blue-50/50 text-blue-900">
                  <span className="flex items-center gap-1.5 truncate font-semibold">
                    <FileText className="w-3.5 h-3.5 shrink-0 text-blue-600" />
                    <span className="truncate">{proofFile.name}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setProofFile(null)}
                    className="p-0.5 text-slate-500 hover:text-red-600 cursor-pointer shrink-0"
                    title="Remove document"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <label className="flex items-center justify-center gap-2 w-full px-3 py-2.5 rounded-xl border border-dashed border-slate-300 hover:border-blue-400 hover:bg-blue-50/30 text-slate-600 font-semibold cursor-pointer transition">
                  <Upload className="w-3.5 h-3.5 text-blue-600" />
                  <span>Upload Proof Document</span>
                  <input
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg,.webp"
                    onChange={handleProofChange}
                    className="hidden"
                  />
                </label>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 bg-[#1565C0] hover:bg-[#0D47A1] text-white font-bold rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              {submitting ? 'Submitting...' : 'Submit Leave Request'}
            </button>
          </form>
        </div>

        {/* My Leaves History */}
        <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-extrabold text-slate-900">My Leave Applications ({leaves.length})</h2>
          </div>

          {loading ? (
            <div className="p-10"><LoadingSpinner label="Loading leave requests..." /></div>
          ) : leaves.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-400">
              <CalendarOff className="w-9 h-9 mx-auto mb-2 text-slate-300" />
              <p className="font-bold text-slate-600">No leave requests yet</p>
              <p className="mt-1">Use the form on the left to apply for leave.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
                  <tr>
                    <th className="py-3 px-4">Applied On</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Dates</th>
                    <th className="py-3 px-4">Days</th>
                    <th className="py-3 px-4">Reason</th>
                    <th className="py-3 px-4">Proof</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Admin Remark</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leaves.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                        {l.created_at
                          ? new Date(l.created_at).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })
                          : '—'}
                      </td>
                      <td className="py-3 px-4 font-bold text-slate-800 capitalize">{l.leave_type}</td>
                      <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                        {l.from_date} → {l.to_date}
                      </td>
                      <td className="py-3 px-4 font-mono font-bold text-slate-800">{l.days_count || 1}</td>
                      <td className="py-3 px-4 text-slate-600 max-w-xs">{l.reason}</td>
                      <td className="py-3 px-4">
                        {l.has_proof ? (
                          <button
                            type="button"
                            onClick={() => handleViewProof(l.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-bold cursor-pointer"
                            title={l.proof_file_name || 'View proof document'}
                          >
                            <FileText className="w-3 h-3" />
                            <span>View Proof</span>
                          </button>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border ${STATUS_STYLE[l.status] || STATUS_STYLE.pending}`}>
                          {l.status === 'approved' && <CheckCircle2 className="w-3 h-3" />}
                          {l.status === 'rejected' && <XCircle className="w-3 h-3" />}
                          {l.status === 'pending' && <Clock className="w-3 h-3" />}
                          <span>{l.status}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-500 italic">
                        {l.review_note || (l.reviewed_by_name ? `Reviewed by ${l.reviewed_by_name}` : '—')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      )}
    </div>
  );
};

export default StaffLeavePage;
