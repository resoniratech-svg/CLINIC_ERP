import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { doctorApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { Modal } from '../../components/common/Modal';
import { useToast } from '../../context/ToastContext';
import { getTodayDateString } from '../../utils/dateUtils';
import { ClipboardList, Search, Pencil, Filter, RefreshCw, AlertTriangle } from 'lucide-react';

const statusColors = {
  draft: 'bg-amber-100 text-amber-700',
  completed: 'bg-emerald-100 text-emerald-700',
};

export const ConsultationHistoryPage = () => {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [consultations, setConsultations] = useState([]);
  const [clarifications, setClarifications] = useState([]);
  const [activeClarificationModal, setActiveClarificationModal] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const todayStr = getTodayDateString();
  const [dateFilter, setDateFilter] = useState(todayStr);
  const [statusFilter, setStatusFilter] = useState('');
  const dateInputRef = useRef(null);
  const isTodaySelected = dateFilter === todayStr;

  const fetch = async () => {
    setLoading(true);
    try {
      const params = {};
      if (dateFilter) params.date = dateFilter;
      if (statusFilter) params.status = statusFilter;
      const [res, clarRes] = await Promise.allSettled([
        doctorApi.getConsultationHistory(params),
        doctorApi.getClarifications({ status: 'open' }),
      ]);
      if (res.status === 'fulfilled' && res.value?.success) setConsultations(res.value.data || []);
      if (clarRes.status === 'fulfilled' && clarRes.value?.success) setClarifications(clarRes.value.data || []);
    } catch {
      showToast('Failed to load consultation history', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetch(); }, [dateFilter, statusFilter]);

  const filtered = consultations.filter(c =>
    !search ||
    c.patient_name?.toLowerCase().includes(search.toLowerCase()) ||
    c.registration_id?.toLowerCase().includes(search.toLowerCase()) ||
    c.primary_diagnosis_name?.toLowerCase().includes(search.toLowerCase()) ||
    c.primary_diagnosis_text?.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-black text-slate-900 flex items-center gap-2">
            <ClipboardList className="w-6 h-6 text-emerald-600" /> Consultation History
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">All consultations conducted</p>
        </div>
        <button onClick={fetch} className="flex items-center gap-1.5 px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold text-xs rounded-xl border border-emerald-200">
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </button>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-48 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search patient or diagnosis..." className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 focus:border-emerald-400 outline-none" />
        </div>
        <div
          className="relative inline-flex items-center"
          onClick={() => {
            if (dateInputRef.current?.showPicker) {
              try {
                dateInputRef.current.showPicker();
              } catch {
                dateInputRef.current.focus();
              }
            } else {
              dateInputRef.current?.focus();
            }
          }}
        >
          <input
            ref={dateInputRef}
            type="date"
            value={dateFilter}
            onChange={e => setDateFilter(e.target.value)}
            className={`px-3 py-2 text-xs rounded-xl border border-slate-200 outline-none focus:border-emerald-400 bg-white cursor-pointer ${
              isTodaySelected ? 'text-transparent select-none' : 'text-slate-700'
            }`}
          />
          {isTodaySelected && (
            <span className="pointer-events-none absolute left-3 text-xs font-bold text-emerald-700 bg-white pr-2">
              Today
            </span>
          )}
        </div>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="px-3 py-2 text-xs rounded-xl border border-slate-200 outline-none focus:border-emerald-400 bg-white">
          <option value="">All Status</option>
          <option value="draft">Draft</option>
          <option value="completed">Completed</option>
        </select>
        {(dateFilter || statusFilter) && (
          <button onClick={() => { setDateFilter(''); setStatusFilter(''); }} className="text-xs text-red-600 hover:text-red-700 font-bold px-2">Clear</button>
        )}
        <button
          type="button"
          onClick={() => setActiveClarificationModal({ isAll: true, items: clarifications })}
          className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
            clarifications.length > 0
              ? 'bg-amber-100 hover:bg-amber-200 text-amber-900 border-amber-300'
              : 'bg-slate-50 hover:bg-slate-100 text-slate-500 border-slate-200'
          }`}
        >
          <AlertTriangle className={`w-3.5 h-3.5 ${clarifications.length > 0 ? 'text-amber-700' : 'text-slate-400'}`} />
          <span>Pharmacy Clarifications ({clarifications.length})</span>
        </button>
      </div>

      {loading ? (
        <LoadingSpinner label="Loading consultation history..." />
      ) : filtered.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-12 text-center">
          <ClipboardList className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <p className="text-sm font-bold text-slate-500">No consultations found</p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">Consultations ({filtered.length})</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-100">
                  <th className="px-4 py-3 text-left font-bold text-slate-600">Patient</th>
                  <th className="px-4 py-3 text-left font-bold text-slate-600">Diagnosis</th>
                  <th className="px-4 py-3 text-left font-bold text-slate-600">Chief Complaint</th>
                  <th className="px-4 py-3 text-left font-bold text-slate-600">Date</th>
                  <th className="px-4 py-3 text-left font-bold text-slate-600">Status</th>
                  <th className="px-4 py-3 text-left font-bold text-slate-600">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map(c => {
                  const rowClarifications = clarifications.filter(
                    (cl) =>
                      (cl.consultation_id && Number(cl.consultation_id) === Number(c.consultation_id)) ||
                      (cl.appointment_id && c.appointment_id && Number(cl.appointment_id) === Number(c.appointment_id))
                  );
                  return (
                  <tr key={c.consultation_id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">{c.patient_name}</div>
                      <div className="text-[10px] text-slate-400">{c.registration_id}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{c.primary_diagnosis_name || c.primary_diagnosis_text || '—'}</td>
                    <td className="px-4 py-3 text-slate-600 max-w-[180px] truncate">{c.chief_complaint || '—'}</td>
                    <td className="px-4 py-3 text-slate-500">{new Date(c.created_at).toLocaleDateString('en-IN')}</td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${statusColors[c.status] || 'bg-slate-100 text-slate-600'}`}>
                        {c.status?.toUpperCase()}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        {rowClarifications.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setActiveClarificationModal({ consultation: c, items: rowClarifications })}
                            className="flex items-center gap-1 px-2.5 py-1.5 bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 text-[10px] font-bold rounded-lg transition-colors cursor-pointer"
                          >
                            <AlertTriangle className="w-3 h-3 text-amber-700" />
                            <span>Pharmacy Clarification ({rowClarifications.length})</span>
                          </button>
                        )}
                        <button
                          onClick={() => navigate(`/doctor/consultation/${c.consultation_id}`)}
                          className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-bold rounded-lg transition-colors cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" /> Edit
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal
        isOpen={Boolean(activeClarificationModal)}
        onClose={() => setActiveClarificationModal(null)}
        title={
          activeClarificationModal?.isAll
            ? `Pharmacy Clarifications (${activeClarificationModal.items.length})`
            : `Pharmacy Clarification • ${activeClarificationModal?.consultation?.patient_name || ''}`
        }
        maxWidth="max-w-lg"
      >
        {activeClarificationModal && (
          <div className="space-y-4 text-xs text-slate-700">
            {activeClarificationModal.items.length === 0 ? (
              <div className="py-8 text-center text-slate-400">
                No pending pharmacy clarifications.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                {activeClarificationModal.items.map((cl) => (
                  <div
                    key={cl.id}
                    onClick={() => {
                      if (activeClarificationModal.isAll && cl.consultation_id) {
                        setActiveClarificationModal(null);
                        navigate(`/doctor/consultation/${cl.consultation_id}`);
                      }
                    }}
                    className={`p-3 bg-amber-50/70 border border-amber-200 rounded-xl space-y-1.5 ${
                      activeClarificationModal.isAll && cl.consultation_id ? 'cursor-pointer hover:bg-amber-100/70 transition-colors' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-900">
                        {cl.medicine_name || 'Prescription Medicine'}
                        {cl.medicine_strength ? ` (${cl.medicine_strength})` : ''}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700 uppercase">
                        {cl.priority || 'normal'}
                      </span>
                    </div>
                    {activeClarificationModal.isAll && (
                      <div className="text-[11px] font-semibold text-slate-700">
                        Patient: {cl.patient_name || `Patient #${cl.patient_id}`}
                        {cl.created_at ? ` • ${new Date(cl.created_at).toLocaleDateString('en-IN')}` : ''}
                      </div>
                    )}
                    <p className="text-slate-700 leading-relaxed">{cl.description}</p>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[10px] text-slate-500">
                        Raised by: <span className="font-semibold">{cl.raised_by_name || 'Pharmacist'}</span>
                      </span>
                      {activeClarificationModal.isAll && cl.consultation_id && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveClarificationModal(null);
                            navigate(`/doctor/consultation/${cl.consultation_id}`);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Edit Consultation</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setActiveClarificationModal(null)}
                className="px-3.5 py-2 rounded-xl text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 cursor-pointer"
              >
                Close
              </button>
              {!activeClarificationModal.isAll && (
                <button
                  type="button"
                  onClick={() => {
                    const consultId = activeClarificationModal.consultation.consultation_id;
                    setActiveClarificationModal(null);
                    navigate(`/doctor/consultation/${consultId}`);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Edit Prescription</span>
                </button>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
