import React, { useState, useEffect, useCallback } from 'react';
import { leavesApi } from '../../api';
import { useToast } from '../../context/ToastContext';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { CalendarOff, CheckCircle2, XCircle, Clock, Search, RefreshCw, X, FileText, Users, IndianRupee } from 'lucide-react';
import { AttendanceMarkingTab, SalaryPayrollTab } from './SuperAdminHrTabs';

const STATUS_STYLE = {
  pending: 'bg-amber-100 text-amber-800 border-amber-200',
  approved: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  rejected: 'bg-red-100 text-red-700 border-red-200',
};

const ROLE_LABELS = {
  doctor: 'Doctor',
  receptionist: 'Receptionist',
  pro_manager: 'PRO Manager',
  pharmacy: 'Pharmacy',
  executive: 'Executive',
};

export const LeaveManagementPage = () => {
  const { showToast } = useToast();
  const [hrTab, setHrTab] = useState('attendance'); // 'attendance' | 'leaves' | 'salary'
  const [leaves, setLeaves] = useState([]);
  const [counts, setCounts] = useState({ total: 0, pending: 0, approved: 0, rejected: 0 });
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('all');
  const [roleFilter, setRoleFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');

  const [reviewTarget, setReviewTarget] = useState(null); // { leave, action: 'approved' | 'rejected' }
  const [reviewNote, setReviewNote] = useState('');
  const [reviewing, setReviewing] = useState(false);

  const fetchLeaves = useCallback(async () => {
    setLoading(true);
    try {
      const res = await leavesApi.getAllLeaves({
        status: statusFilter,
        role: roleFilter,
        search: searchTerm.trim() || undefined,
      });
      if (res.success && res.data) {
        setLeaves(res.data.leaves || []);
        setCounts(res.data.counts || { total: 0, pending: 0, approved: 0, rejected: 0 });
      }
    } catch (err) {
      showToast(err.message || 'Failed to load leave requests', 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, roleFilter, searchTerm, showToast]);

  useEffect(() => {
    const t = setTimeout(() => {
      fetchLeaves();
    }, 200);
    return () => clearTimeout(t);
  }, [fetchLeaves]);

  const handleConfirmReview = async (e) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setReviewing(true);
    try {
      const res = await leavesApi.reviewLeave(reviewTarget.leave.id, {
        status: reviewTarget.action,
        review_note: reviewNote.trim() || undefined,
      });
      if (res.success) {
        showToast(`Leave request ${reviewTarget.action} successfully`, 'success');
        setReviewTarget(null);
        setReviewNote('');
        fetchLeaves();
      } else {
        showToast(res.message || 'Failed to update leave request', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to review leave request', 'error');
    } finally {
      setReviewing(false);
    }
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

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-black text-slate-900 flex items-center gap-2.5">
            <CalendarOff className="w-5 h-5 text-red-600" />
            <span>Staff Leave Management</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Review, approve, or reject leave requests submitted across Doctor, Receptionist, PRO, Pharmacy, and Executive portals.
          </p>
        </div>
        <button
          type="button"
          onClick={fetchLeaves}
          className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Unified 3-Tab HR Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3 text-xs">
        {[
          { id: 'attendance', label: 'Attendance Marking', icon: Users },
          { id: 'leaves', label: `Leaves (${counts.pending > 0 ? `${counts.pending} Pending` : counts.total})`, icon: CalendarOff },
          { id: 'salary', label: 'Salary', icon: IndianRupee },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setHrTab(t.id)}
              className={`px-4 py-2 rounded-xl font-bold transition flex items-center gap-2 cursor-pointer ${
                hrTab === t.id
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {hrTab === 'attendance' ? (
        <AttendanceMarkingTab />
      ) : hrTab === 'salary' ? (
        <SalaryPayrollTab />
      ) : (
      <>
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[
          { key: 'all', label: 'Total Requests', val: counts.total, color: 'text-slate-900' },
          { key: 'pending', label: 'Pending Approval', val: counts.pending, color: 'text-amber-600' },
          { key: 'approved', label: 'Approved', val: counts.approved, color: 'text-emerald-600' },
          { key: 'rejected', label: 'Rejected', val: counts.rejected, color: 'text-red-600' },
        ].map((card) => (
          <button
            key={card.key}
            type="button"
            onClick={() => setStatusFilter(card.key)}
            className={`text-left bg-white p-4 rounded-2xl border transition cursor-pointer ${
              statusFilter === card.key ? 'border-blue-500 ring-2 ring-blue-500/15' : 'border-slate-200/80 hover:border-slate-300'
            }`}
          >
            <div className="text-[11px] font-bold text-slate-400 uppercase">{card.label}</div>
            <div className={`text-2xl font-black mt-1 ${card.color}`}>{card.val}</div>
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white font-semibold text-slate-700 focus:outline-none"
          >
            <option value="all">All Statuses</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </select>

          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white font-semibold text-slate-700 focus:outline-none"
          >
            <option value="all">All Roles</option>
            <option value="doctor">Doctor</option>
            <option value="receptionist">Receptionist</option>
            <option value="pro_manager">PRO Manager</option>
            <option value="pharmacy">Pharmacy</option>
            <option value="executive">Executive</option>
          </select>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search by staff name, ID, reason..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs focus:ring-2 focus:ring-blue-500/20 focus:outline-none"
          />
        </div>
      </div>

      {/* Leaves Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-12"><LoadingSpinner label="Loading leave requests..." /></div>
        ) : leaves.length === 0 ? (
          <div className="p-12 text-center text-xs text-slate-400">
            <CalendarOff className="w-10 h-10 mx-auto mb-2 text-slate-300" />
            <p className="font-bold text-slate-600">No leave requests found</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
                <tr>
                  <th className="py-3.5 px-4">Applied On</th>
                  <th className="py-3.5 px-4">Staff Member</th>
                  <th className="py-3.5 px-4">Role / Branch</th>
                  <th className="py-3.5 px-4">Leave Type</th>
                  <th className="py-3.5 px-4">Dates</th>
                  <th className="py-3.5 px-4">Days</th>
                  <th className="py-3.5 px-4">Reason</th>
                  <th className="py-3.5 px-4">Proof</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {leaves.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-4 text-slate-600 whitespace-nowrap">
                      {l.created_at
                        ? new Date(l.created_at).toLocaleDateString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })
                        : '—'}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-bold text-slate-900">{l.staff_name}</div>
                      <div className="text-[10px] font-mono text-slate-400">{l.employee_id || `User #${l.user_id}`}</div>
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-bold text-[10px] uppercase">
                        {ROLE_LABELS[l.role] || l.role}
                      </span>
                      <div className="text-[10px] text-slate-400 mt-0.5">{l.branch_name || 'Main Branch'}</div>
                    </td>
                    <td className="py-3.5 px-4 font-semibold text-slate-700 capitalize">{l.leave_type}</td>
                    <td className="py-3.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                      {l.from_date} → {l.to_date}
                    </td>
                    <td className="py-3.5 px-4 font-mono font-bold text-slate-900">{l.days_count || 1}</td>
                    <td className="py-3.5 px-4 text-slate-600 max-w-xs">{l.reason}</td>
                    <td className="py-3.5 px-4">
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
                    <td className="py-3.5 px-4">
                      <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border ${STATUS_STYLE[l.status] || STATUS_STYLE.pending}`}>
                        {l.status === 'approved' && <CheckCircle2 className="w-3 h-3" />}
                        {l.status === 'rejected' && <XCircle className="w-3 h-3" />}
                        {l.status === 'pending' && <Clock className="w-3 h-3" />}
                        <span>{l.status}</span>
                      </span>
                      {l.review_note && (
                        <div className="text-[10px] text-slate-400 italic mt-0.5 max-w-[160px] truncate" title={l.review_note}>
                          Note: {l.review_note}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      {l.status === 'pending' ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setReviewTarget({ leave: l, action: 'approved' });
                              setReviewNote('');
                            }}
                            className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold cursor-pointer"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReviewTarget({ leave: l, action: 'rejected' });
                              setReviewNote('');
                            }}
                            className="px-2.5 py-1 bg-red-600 hover:bg-red-700 text-white rounded-lg text-[11px] font-bold cursor-pointer"
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400 font-medium">
                          {l.reviewed_by_name ? `By ${l.reviewed_by_name}` : 'Reviewed'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Approve / Reject Confirmation Modal */}
      {reviewTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-md w-full overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <h3 className="text-sm font-extrabold text-slate-900">
                {reviewTarget.action === 'approved' ? 'Approve Leave Request' : 'Reject Leave Request'}
              </h3>
              <button
                type="button"
                onClick={() => setReviewTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmReview} className="p-5 space-y-3 text-xs">
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1">
                <div className="font-bold text-slate-900">{reviewTarget.leave.staff_name} ({ROLE_LABELS[reviewTarget.leave.role] || reviewTarget.leave.role})</div>
                <div className="text-slate-600 font-mono">{reviewTarget.leave.from_date} → {reviewTarget.leave.to_date} ({reviewTarget.leave.days_count || 1} day(s))</div>
                <div className="text-slate-500 italic">{reviewTarget.leave.reason}</div>
                {reviewTarget.leave.has_proof && (
                  <button
                    type="button"
                    onClick={() => handleViewProof(reviewTarget.leave.id)}
                    className="mt-1 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-bold cursor-pointer"
                  >
                    <FileText className="w-3 h-3" />
                    <span>View Attached Proof ({reviewTarget.leave.proof_file_name || 'Document'})</span>
                  </button>
                )}
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Admin Remark (Optional)</label>
                <textarea
                  rows={2}
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  placeholder="Optional approval/rejection note..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs focus:ring-2 focus:ring-blue-500/20 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReviewTarget(null)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={reviewing}
                  className={`px-4 py-2 text-xs font-bold text-white rounded-xl cursor-pointer disabled:opacity-50 ${
                    reviewTarget.action === 'approved' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  {reviewing ? 'Saving...' : reviewTarget.action === 'approved' ? 'Confirm Approve' : 'Confirm Reject'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
};

export default LeaveManagementPage;
