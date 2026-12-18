import React, { useEffect, useState } from 'react';
import { Modal } from '../../components/common/Modal';
import { receptionistApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { useToast } from '../../context/ToastContext';
import {
  User,
  Calendar,
  Clock,
  RotateCcw,
  DollarSign,
  PhoneCall,
  UserCheck,
  FileText,
  AlertCircle,
  Stethoscope,
  Building,
  CheckCircle2,
  XCircle,
  History,
  Edit2,
  Pill,
  Package,
  Receipt,
  CreditCard
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { EditPatientModal } from '../../components/common/EditPatientModal';
import { ReassignDoctorModal } from '../../components/common/ReassignDoctorModal';

export const PatientOverviewModal = ({ isOpen, onClose, patientId, onActionTriggered }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [isEditingPatient, setIsEditingPatient] = useState(false);
  const [reassignAppt, setReassignAppt] = useState(null);
  const { showToast } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    if (isOpen && patientId) {
      fetchOverview();
    } else {
      setData(null);
    }
  }, [isOpen, patientId]);

  const fetchOverview = async () => {
    setLoading(true);
    try {
      const res = await receptionistApi.getPatientOverview(patientId);
      if (res.success) {
        setData(res.data);
      }
    } catch (err) {
      showToast(err.message || 'Failed to fetch patient overview', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleCheckin = async (appointmentId) => {
    try {
      const res = await receptionistApi.checkinAppointment(appointmentId);
      if (res.success) {
        showToast('Patient successfully checked-in! Added to doctor waiting queue.', 'success');
        fetchOverview();
        if (onActionTriggered) onActionTriggered();
      }
    } catch (err) {
      showToast(err.message || 'Check-in failed', 'error');
    }
  };

  if (!isOpen) return null;

  const profile = data?.patient || data?.profile || {};
  const patientName = profile.full_name || profile.patient_name || 'Patient';
  const regExpiry = profile.registration_expiry || profile.expiry_date;
  const todayStr = new Date().toISOString().split('T')[0];
  const isExpired = profile.registration_status === 'expired' || 
    (regExpiry ? String(regExpiry).slice(0, 10) < todayStr : false);

  const formatDocName = (name) => {
    if (!name || name === 'Unassigned') return 'Unassigned';
    const trimmed = String(name).trim();
    if (trimmed === 'General OPD') return 'General OPD';
    return trimmed.startsWith('Dr.') ? trimmed : `Dr. ${trimmed}`;
  };

  const visits = data?.previous_visits || data?.recent_visits || [];

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Patient Medical & Operational Overview: ${patientName}`}
      maxWidth="max-w-4xl"
    >
      {loading ? (
        <div className="py-12">
          <LoadingSpinner label="Compiling 360° patient records..." />
        </div>
      ) : !data ? (
        <div className="py-12 text-center text-slate-500 text-xs">
          Patient record not found.
        </div>
      ) : (
        <div className="space-y-6 text-xs text-slate-700">
          {/* Header ID Card */}
          <div className="bg-gradient-to-r from-blue-50 to-indigo-50/50 p-4 rounded-2xl border border-blue-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white font-bold flex items-center justify-center text-lg shrink-0 shadow-md shadow-blue-500/20">
                {patientName?.charAt(0) || 'P'}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-bold text-sm text-slate-900">{patientName}</h3>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      isExpired ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    {isExpired ? 'EXPIRED' : 'ACTIVE'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                  Reg ID: <span className="font-bold text-blue-700">{profile.registration_id || `REG-${String(profile.patient_id).padStart(5, '0')}`}</span> • ID: #{profile.patient_id}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setIsEditingPatient(true)}
                className="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-bold text-xs rounded-xl shadow-xs transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <Edit2 className="w-3.5 h-3.5" />
                <span>Edit Details</span>
              </button>

              <button
                onClick={() => {
                  onClose();
                  navigate('/receptionist/appointments', { state: { patient: profile } });
                }}
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
              >
                + Book Appointment
              </button>

              <button
                onClick={() => {
                  onClose();
                  navigate('/receptionist/renewals', { state: { patient: profile } });
                }}
                className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
              >
                🔄 Renew
              </button>

              <button
                onClick={() => {
                  onClose();
                  navigate('/receptionist/crm', { state: { patient: profile } });
                }}
                className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
              >
                📞 Log Call
              </button>
            </div>
          </div>

          {/* Quick Metrics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 bg-white rounded-2xl border border-slate-200">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Mobile Number</span>
              <span className="font-mono font-bold text-slate-800">{profile.mobile_number}</span>
            </div>

            <div className="p-3 bg-white rounded-2xl border border-slate-200">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Demographics</span>
              <span className="font-medium text-slate-800">
                {profile.age ? `${profile.age} yrs` : '—'} • {profile.gender || '—'}
              </span>
            </div>

            <div className="p-3 bg-white rounded-2xl border border-slate-200">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Village / Mandal</span>
              <span className="font-medium text-slate-800">{profile.village || profile.village_mandal || 'Karimnagar'}</span>
            </div>

            <div className="p-3 bg-white rounded-2xl border border-slate-200">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Outstanding Due</span>
              <span className={`font-mono font-bold ${data?.due_amount > 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                ₹{data?.due_amount || 0}
              </span>
            </div>
          </div>

          {/* Previous Visit & Follow-up Readiness Status */}
          {data?.previous_visit_status && (
            <div className={`p-4 rounded-2xl border ${
              data.previous_visit_status.is_ready_for_followup
                ? 'bg-emerald-50/60 border-emerald-200'
                : !data.previous_visit_status.has_previous_visit
                ? 'bg-slate-50 border-slate-200'
                : 'bg-amber-50/60 border-amber-200'
            } space-y-3`}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5 text-blue-600" />
                    <span>Previous Visit & Follow-Up Readiness</span>
                  </span>
                  {data.previous_visit_status.appointment_date && (
                    <span className="text-[10px] text-slate-500 font-mono">
                      (Visit Date: {String(data.previous_visit_status.appointment_date).slice(0, 10)})
                    </span>
                  )}
                </div>

                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold inline-flex items-center gap-1 ${
                  data.previous_visit_status.is_ready_for_followup
                    ? 'bg-emerald-100 text-emerald-800'
                    : !data.previous_visit_status.has_previous_visit
                    ? 'bg-slate-100 text-slate-700'
                    : 'bg-amber-100 text-amber-800'
                }`}>
                  {data.previous_visit_status.is_ready_for_followup ? (
                    <>
                      <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                      <span>Ready for Follow-Up</span>
                    </>
                  ) : !data.previous_visit_status.has_previous_visit ? (
                    <span>New Patient (No Previous Visits)</span>
                  ) : (
                    <>
                      <AlertCircle className="w-3 h-3 text-amber-600" />
                      <span>Previous Visit Incomplete</span>
                    </>
                  )}
                </span>
              </div>

              {data.previous_visit_status.pending_reason && (
                <div className="text-[11px] p-2.5 bg-amber-100/70 border border-amber-200 rounded-xl text-amber-900 font-medium flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>{data.previous_visit_status.pending_reason}</span>
                </div>
              )}

              {/* Step progression chips */}
              {data.previous_visit_status.steps && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
                  {data.previous_visit_status.steps.map((step, sIdx) => (
                    <div
                      key={sIdx}
                      className={`p-2 rounded-xl border text-center text-[10px] ${
                        step.completed
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-amber-50 border-amber-200 text-amber-800'
                      }`}
                    >
                      <div className="font-bold truncate">{step.name}</div>
                      <div className="mt-0.5 flex items-center justify-center gap-1 font-semibold uppercase tracking-wider text-[9px]">
                        {step.completed ? (
                          <>
                            <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />
                            <span>Done</span>
                          </>
                        ) : (
                          <>
                            <Clock className="w-2.5 h-2.5 text-amber-600" />
                            <span>Pending</span>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Clinical & Appointment Status */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Upcoming Appointment */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
              <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-blue-600" />
                <span>Upcoming Appointment</span>
              </span>

              {data?.upcoming_appointment ? (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-bold text-slate-900 block">
                        {formatDocName(data.upcoming_appointment.doctor_name)}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {String(data.upcoming_appointment.appointment_date).slice(0, 10)} at {data.upcoming_appointment.appointment_time?.slice(0, 5)}
                      </span>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800 capitalize">
                      {data.upcoming_appointment.status}
                    </span>
                  </div>

                  {data.upcoming_appointment.status === 'scheduled' && (
                    <button
                      onClick={() => handleCheckin(data.upcoming_appointment.appointment_id)}
                      className="w-full mt-2 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>Check-in Patient Now (Waiting Queue)</span>
                    </button>
                  )}

                  {['scheduled', 'waiting', 'confirmed', 'checked_in', 'pending'].includes(data.upcoming_appointment.status?.toLowerCase()) && (
                    <button
                      onClick={() => setReassignAppt(data.upcoming_appointment)}
                      className="w-full mt-1.5 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Reassign / Reschedule Doctor</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="text-slate-400 text-xs py-3">No upcoming appointment scheduled.</div>
              )}
            </div>

            {/* Doctor Assignment & Validity */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
              <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                <Stethoscope className="w-3.5 h-3.5 text-indigo-600" />
                <span>Primary Doctor & Validity</span>
              </span>
              <div className="pt-1 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-500">Primary Doctor:</span>
                  <span className="font-bold text-slate-900">{formatDocName(profile.current_doctor_name)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Registration Date:</span>
                  <span className="font-mono text-slate-800">{profile.registration_date ? profile.registration_date.slice(0, 10) : '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Validity Expiry:</span>
                  <span className="font-mono font-bold text-slate-800">{profile.expiry_date ? profile.expiry_date.slice(0, 10) : '—'}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Complete History Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-2xl bg-blue-50/60 border border-blue-200">
              <span className="text-[10px] font-bold uppercase text-blue-700 block">Doctor Consultations</span>
              <span className="text-lg font-black text-blue-900">{data.consultation_count ?? visits.length}</span>
            </div>
            <div className="p-3 rounded-2xl bg-indigo-50/60 border border-indigo-200">
              <span className="text-[10px] font-bold uppercase text-indigo-700 block">PRO Packages</span>
              <span className="text-lg font-black text-indigo-900">{data.packages?.length || 0}</span>
            </div>
            <div className="p-3 rounded-2xl bg-emerald-50/60 border border-emerald-200">
              <span className="text-[10px] font-bold uppercase text-emerald-700 block">Total Paid</span>
              <span className="text-lg font-black text-emerald-800 font-mono">
                ₹{Number(data.financial_summary?.total_paid || 0).toLocaleString('en-IN')}
              </span>
            </div>
            <div className="p-3 rounded-2xl bg-red-50/60 border border-red-200">
              <span className="text-[10px] font-bold uppercase text-red-700 block">Total Due</span>
              <span className="text-lg font-black text-red-700 font-mono">
                ₹{Number(data.financial_summary?.total_due ?? data.due_amount ?? 0).toLocaleString('en-IN')}
              </span>
            </div>
          </div>

          {/* Past Consultations & Visits (View-only) */}
          <div className="space-y-2">
            <h4 className="font-bold text-slate-800 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-slate-500" />
              <span>Doctor Consultations History ({data.consultation_count ?? visits.length})</span>
            </h4>

            {visits.length === 0 ? (
              <div className="p-4 text-center bg-slate-50 rounded-2xl border border-slate-100 text-slate-400 text-xs">
                No past visit records found for this patient.
              </div>
            ) : (
              <div className="max-h-56 overflow-y-auto rounded-2xl border border-slate-200 divide-y divide-slate-100">
                {visits.map((v, i) => (
                  <div key={i} className="p-3 bg-white hover:bg-slate-50 flex items-center justify-between gap-3 text-xs">
                    <div>
                      <span className="font-bold text-slate-900">{formatDocName(v.doctor_name)}</span>
                      <span className="text-[11px] text-slate-500 block font-mono">
                        {v.appointment_date ? String(v.appointment_date).slice(0, 10) : '—'}
                        {v.appointment_time ? ` • ${String(v.appointment_time).slice(0, 5)}` : ''}
                        {' • '}
                        {v.appointment_type ? `${v.appointment_type} consultation` : 'Consultation'}
                      </span>
                      {(v.primary_diagnosis_text || v.chief_complaint) && (
                        <span className="text-[11px] text-slate-600 block mt-0.5">
                          {v.primary_diagnosis_text ? `Dx: ${v.primary_diagnosis_text}` : v.chief_complaint}
                        </span>
                      )}
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-700 shrink-0">
                      {v.status?.replace('_', ' ') || 'Completed'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* PRO Enrolled Packages */}
          <div className="space-y-2">
            <h4 className="font-bold text-indigo-800 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
              <Package className="w-3.5 h-3.5 text-indigo-600" />
              <span>PRO Enrolled Packages ({data.packages?.length || 0})</span>
            </h4>
            {(!data.packages || data.packages.length === 0) ? (
              <div className="p-4 text-center bg-slate-50 rounded-2xl border border-slate-100 text-slate-400 text-xs">
                No PRO packages enrolled for this patient.
              </div>
            ) : (
              <div className="max-h-56 overflow-y-auto rounded-2xl border border-indigo-200 divide-y divide-indigo-100">
                {data.packages.map((pkg) => (
                  <div key={pkg.package_id} className="p-3 bg-white hover:bg-indigo-50/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="space-y-0.5">
                      <div className="font-bold text-slate-900 flex items-center gap-2">
                        <span>{pkg.package_name}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-indigo-100 text-indigo-800">
                          {pkg.status}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5 font-mono">
                        <span>Enrolled: <strong>{pkg.from_date || '—'}</strong></span>
                        <span>End: <strong>{pkg.to_date || '—'}</strong></span>
                        <span className="text-indigo-700">Renewal: <strong>{pkg.renewal_date || '—'}</strong></span>
                      </div>
                      <div className="text-[10px] text-slate-400">PRO: {pkg.pro_name || 'PRO'}</div>
                    </div>
                    <div className="text-right font-mono text-[11px] shrink-0 space-y-0.5">
                      <div className="text-slate-700">Total: <strong>₹{Number(pkg.final_amount || 0).toLocaleString('en-IN')}</strong></div>
                      <div className="text-emerald-700">Paid: <strong>₹{Number(pkg.paid_amount || 0).toLocaleString('en-IN')}</strong></div>
                      <div className={pkg.due_amount > 0 ? 'text-red-600 font-bold' : 'text-slate-400'}>
                        Due: ₹{Number(pkg.due_amount || 0).toLocaleString('en-IN')}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Billing & Payment History (Dates, Paid & Due) */}
          <div className="space-y-2">
            <h4 className="font-bold text-emerald-800 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
              <Receipt className="w-3.5 h-3.5 text-emerald-600" />
              <span>Invoices &amp; Payments History ({data.bills?.length || 0} Invoices • {data.payments?.length || 0} Payments)</span>
            </h4>
            {(!data.bills || data.bills.length === 0) ? (
              <div className="p-4 text-center bg-slate-50 rounded-2xl border border-slate-100 text-slate-400 text-xs">
                No billing or payment records found.
              </div>
            ) : (
              <div className="max-h-56 overflow-y-auto rounded-2xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase">
                    <tr>
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 px-3">Invoice #</th>
                      <th className="py-2 px-3">Type</th>
                      <th className="py-2 px-3 text-right">Total</th>
                      <th className="py-2 px-3 text-right">Paid</th>
                      <th className="py-2 px-3 text-right">Due</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.bills.map((b) => (
                      <tr key={b.bill_id} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                          {b.created_at ? new Date(b.created_at).toLocaleDateString('en-IN') : '—'}
                        </td>
                        <td className="py-2 px-3 font-mono font-bold text-slate-800">{b.bill_number}</td>
                        <td className="py-2 px-3 capitalize text-slate-600">{b.bill_type}</td>
                        <td className="py-2 px-3 text-right font-mono text-slate-800">₹{Number(b.final_amount || 0).toLocaleString('en-IN')}</td>
                        <td className="py-2 px-3 text-right font-mono font-bold text-emerald-700">₹{Number(b.paid_amount || 0).toLocaleString('en-IN')}</td>
                        <td className={`py-2 px-3 text-right font-mono font-bold ${b.due_amount > 0 ? 'text-red-600' : 'text-slate-400'}`}>
                          ₹{Number(b.due_amount || 0).toLocaleString('en-IN')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {data.payments?.length > 0 && (
              <div className="max-h-44 overflow-y-auto rounded-2xl border border-emerald-200 divide-y divide-emerald-100">
                {data.payments.map((py) => (
                  <div key={py.payment_id} className="px-3 py-2 bg-emerald-50/30 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <CreditCard className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <div>
                        <span className="font-mono font-bold text-slate-900">REC-{py.payment_id}</span>
                        <span className="text-slate-500 ml-2 uppercase text-[10px] font-bold">{py.payment_method?.replace('_', ' ')}</span>
                        <span className="block text-[10px] text-slate-400">
                          {py.payment_date ? new Date(py.payment_date).toLocaleString('en-IN') : '—'} • {py.bill_number || 'Invoice'} • By {py.received_by_name}
                        </span>
                      </div>
                    </div>
                    <span className="font-mono font-black text-emerald-700">₹{Number(py.amount || 0).toLocaleString('en-IN')}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Edit Patient Demographic Details Modal */}
      <EditPatientModal
        isOpen={isEditingPatient}
        onClose={() => setIsEditingPatient(false)}
        patient={profile}
        onPatientUpdated={() => {
          setIsEditingPatient(false);
          fetchOverview();
          if (onActionTriggered) onActionTriggered();
        }}
      />

      {/* Reassign / Reschedule Doctor Modal */}
      {reassignAppt && (
        <ReassignDoctorModal
          isOpen={!!reassignAppt}
          onClose={() => setReassignAppt(null)}
          appointment={reassignAppt}
          onReassigned={() => {
            setReassignAppt(null);
            fetchOverview();
            if (onActionTriggered) onActionTriggered();
          }}
        />
      )}
    </Modal>
  );
};
