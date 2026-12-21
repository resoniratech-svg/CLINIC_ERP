import React, { useState, useEffect, useMemo } from 'react';
import { useLocation, Link } from 'react-router-dom';
import { receptionistApi, proApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { Modal } from '../../components/common/Modal';
import { AutocompleteSearch } from '../../components/common/AutocompleteSearch';
import { useToast } from '../../context/ToastContext';
import { formatDisplayDate } from '../../utils/dateUtils';
import {
  PhoneCall,
  Plus,
  Search,
  Calendar,
  Clock,
  User,
  CheckCircle2,
  PhoneForwarded,
  RotateCcw,
  AlertCircle,
  X,
  Sparkles,
  ArrowRight,
  Filter,
  CheckSquare,
  Eye,
  History
} from 'lucide-react';

const PURPOSE_LABELS = {
  followup: 'Follow-up',
  package_renewal: 'Package Renewal',
  renewal: 'Registration Renewal',
  due_payment: 'Due Payment',
  acq: 'ACQ Care Plan',
  ocnr: 'OC/NR Attrition',
  appointment: 'Appointment Confirmation',
  general_enquiry: 'General Enquiry',
  callback: 'Scheduled Callback',
  patient_feedback: 'Patient Feedback',
  other: 'Other',
};

const STATUS_BADGES = {
  connected: { label: 'Connected', bg: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  callback_requested: { label: 'Callback Requested', bg: 'bg-amber-100 text-amber-800 border-amber-200' },
  busy: { label: 'Line Busy', bg: 'bg-orange-100 text-orange-800 border-orange-200' },
  not_connected: { label: 'Not Connected', bg: 'bg-slate-100 text-slate-700 border-slate-200' },
  switched_off: { label: 'Switched Off', bg: 'bg-rose-100 text-rose-800 border-rose-200' },
  interested: { label: 'Interested', bg: 'bg-blue-100 text-blue-800 border-blue-200' },
  not_interested: { label: 'Not Interested', bg: 'bg-slate-100 text-slate-500 border-slate-200' },
  appointment_booked: { label: 'Appointment Booked', bg: 'bg-teal-100 text-teal-800 border-teal-200' },
  followup_required: { label: 'Followup Required', bg: 'bg-indigo-100 text-indigo-800 border-indigo-200' },
  completed: { label: 'Completed', bg: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  closed: { label: 'Closed', bg: 'bg-slate-100 text-slate-600 border-slate-200' },
};

export const ReceptionistCrmPage = () => {
  const location = useLocation();
  const isProPortal = location.pathname.startsWith('/pro');
  const { showToast } = useToast();

  const [calls, setCalls] = useState([]);
  const [packageRenewals, setPackageRenewals] = useState([]);
  const [proTodayCalls, setProTodayCalls] = useState([]);
  const [proRenewalsQueue, setProRenewalsQueue] = useState({ expired_packages: [], renewals: [] });
  const [proAcqPatients, setProAcqPatients] = useState([]);
  const [proOcnrPatients, setProOcnrPatients] = useState([]);
  const [renewalModal, setRenewalModal] = useState(null); // { patient_id, patient_name, package_id, package_name, renewal_amount, call_status, remarks }
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [tableSearchTerm, setTableSearchTerm] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(!!location.state?.patient);
  const [submitting, setSubmitting] = useState(false);

  // Search for patient in call modal
  const [searchPtTerm, setSearchPtTerm] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [selectedPatient, setSelectedPatient] = useState(
    location.state?.patient
      ? {
          patient_id: location.state.patient.patient_id,
          full_name: location.state.patient.patient_name || location.state.patient.full_name,
          registration_id: location.state.patient.registration_id || 'REG-PATIENT',
          mobile_number: location.state.patient.mobile_number,
        }
      : null
  );
  const [searchingPt, setSearchingPt] = useState(false);

  const [formData, setFormData] = useState({
    interaction_type: 'outbound',
    call_purpose: location.state?.callPurpose || 'followup',
    call_status: 'connected',
    callback_date: '',
    callback_time: '11:00:00',
    remarks: '',
  });

  const fetchCalls = async () => {
    setLoading(true);
    try {
      const res = isProPortal
        ? await proApi.getMyCallRecords()
        : await receptionistApi.getCallRecords();
      if (res.success) {
        setCalls(res.data || []);
      }
    } catch (err) {
      showToast(err.message || 'Failed to fetch CRM call logs', 'error');
    } finally {
      setLoading(false);
    }
  };

  const fetchPackageRenewals = async () => {
    try {
      const res = isProPortal
        ? await proApi.getPackageRenewals()
        : await receptionistApi.getPackageRenewals();
      if (res.success) {
        setPackageRenewals(res.data || []);
      }
    } catch {
      // keep existing renewals list on transient failure
    }
  };

  const fetchProCrmData = async () => {
    if (!isProPortal) return;
    try {
      const [todayRes, renRes, acqRes, ocnrRes] = await Promise.allSettled([
        proApi.getTodayCalls(),
        proApi.getRenewalsQueue(),
        proApi.getACQPatients(),
        proApi.getOCNRPatients(),
      ]);
      if (todayRes.status === 'fulfilled' && todayRes.value?.success) {
        setProTodayCalls(Array.isArray(todayRes.value.data) ? todayRes.value.data : []);
      }
      if (renRes.status === 'fulfilled' && renRes.value?.success && renRes.value.data) {
        setProRenewalsQueue({
          expired_packages: renRes.value.data.expired_packages || [],
          renewals: renRes.value.data.renewals || [],
        });
      }
      if (acqRes.status === 'fulfilled' && acqRes.value?.success) {
        setProAcqPatients(Array.isArray(acqRes.value.data) ? acqRes.value.data : []);
      }
      if (ocnrRes.status === 'fulfilled' && ocnrRes.value?.success) {
        setProOcnrPatients(Array.isArray(ocnrRes.value.data) ? ocnrRes.value.data : []);
      }
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    fetchCalls();
    fetchPackageRenewals();
    fetchProCrmData();
  }, []);

  const handleSearchPatient = async () => {
    if (!searchPtTerm.trim()) {
      showToast('Please enter a mobile number, name, or registration ID', 'warning');
      return;
    }
    setSearchingPt(true);
    try {
      const res = isProPortal
        ? await proApi.searchCrmPatients({ search: searchPtTerm.trim() })
        : await receptionistApi.searchPatients({ search: searchPtTerm.trim() });
      if (res.success && res.data?.patients?.length > 0) {
        setSearchResults(res.data.patients);
        if (res.data.patients.length === 1) {
          setSelectedPatient(res.data.patients[0]);
          setSearchResults([]);
        }
      } else {
        setSearchResults([]);
        showToast('No patient found matching search term', 'warning');
      }
    } catch (e) {
      showToast('Search failed', 'error');
    } finally {
      setSearchingPt(false);
    }
  };

  const handleOpenRowLogCall = (callRow) => {
    if (callRow.patient_id || callRow.lead_id) {
      setSelectedPatient({
        patient_id: callRow.patient_id || null,
        lead_id: callRow.lead_id || null,
        full_name: callRow.patient_name || callRow.lead_name || 'Registered Patient',
        registration_id: callRow.patient_id
          ? (callRow.patient_registration_id || `Patient #${callRow.patient_id}`)
          : `Lead #${callRow.lead_id}`,
        mobile_number: callRow.patient_mobile || callRow.lead_mobile || '',
      });
    } else {
      setSelectedPatient(null);
    }
    setSearchResults([]);
    setSearchPtTerm('');
    setFormData({
      interaction_type: callRow.interaction_type || 'outbound',
      call_purpose: callRow.call_purpose || 'followup',
      call_status: 'connected',
      callback_date: '',
      callback_time: '11:00:00',
      remarks: '',
    });
    setIsModalOpen(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedPatient) {
      showToast('Please search and select a patient first', 'warning');
      return;
    }
    if (formData.call_status === 'callback_requested' && !formData.callback_date) {
      showToast('Callback date is required when status is Callback Requested', 'warning');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        patient_id: selectedPatient.patient_id || undefined,
        lead_id: selectedPatient.lead_id || undefined,
        interaction_type: formData.interaction_type,
        call_purpose: formData.call_purpose,
        call_status: formData.call_status,
        callback_date: formData.call_status === 'callback_requested' ? formData.callback_date : null,
        callback_time: formData.call_status === 'callback_requested' ? formData.callback_time : null,
        remarks: formData.remarks.trim() || null,
      };
      const res = isProPortal
        ? await proApi.logMyCallRecord(payload)
        : await receptionistApi.logCallRecord(payload);

      if (res.success) {
        showToast(
          formData.call_status === 'callback_requested'
            ? 'Call record logged & automated callback task scheduled!'
            : 'Call record logged successfully!',
          'success'
        );
        setIsModalOpen(false);
        setSelectedPatient(null);
        setSearchPtTerm('');
        setSearchResults([]);
        setFormData({
          interaction_type: 'outbound',
          call_purpose: 'followup',
          call_status: 'connected',
          callback_date: '',
          callback_time: '11:00:00',
          remarks: '',
        });
        fetchCalls();
        fetchPackageRenewals();
        fetchProCrmData();
      }
    } catch (err) {
      showToast(err.message || 'Failed to log call', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Tab counts
  const tabCounts = useMemo(() => {
    let callbacks = 0;
    let followup = 0;
    let renewal = 0;
    let dues = 0;

    calls.forEach((c) => {
      if (c.call_status === 'callback_requested' || c.call_purpose === 'callback') callbacks++;
      if (c.call_purpose === 'followup' || c.call_status === 'followup_required') followup++;
      if (c.call_purpose === 'renewal' || c.call_purpose === 'package_renewal') renewal++;
      if (c.call_purpose === 'due_payment') dues++;
    });

    return {
      all: calls.length,
      callbacks,
      followup,
      renewal,
      dues,
    };
  }, [calls]);

  const filteredCalls = useMemo(() => {
    return calls.filter((c) => {
      // 1. Tab filtering
      let matchesTab = true;
      if (activeTab === 'callbacks') {
        matchesTab = c.call_status === 'callback_requested' || c.call_purpose === 'callback';
      } else if (activeTab === 'followup') {
        matchesTab = c.call_purpose === 'followup' || c.call_status === 'followup_required';
      } else if (activeTab === 'renewal') {
        matchesTab = c.call_purpose === 'renewal' || c.call_purpose === 'package_renewal';
      } else if (activeTab === 'dues') {
        matchesTab = c.call_purpose === 'due_payment';
      }

      if (!matchesTab) return false;

      // 2. Call Status filtering
      if (statusFilter !== 'all' && c.call_status !== statusFilter) return false;

      // 2b. Date range filtering (IST YYYY-MM-DD)
      if (fromDate || toDate) {
        if (!c.created_at) return false;
        const recordDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
          new Date(c.created_at)
        );
        if (fromDate && recordDate < fromDate) return false;
        if (toDate && recordDate > toDate) return false;
      }

      // 3. Search filtering
      if (!tableSearchTerm.trim()) return true;
      const term = tableSearchTerm.toLowerCase().trim();
      const patientName = (c.patient_name || c.lead_name || '').toLowerCase();
      const handlerName = (c.handled_by_name || '').toLowerCase();
      const handlerRole = (c.handled_by_role || c.lead_source_portal || '').toLowerCase();
      const remarks = (c.remarks || '').toLowerCase();
      const callId = String(c.call_id);
      const purpose = (c.call_purpose || '').toLowerCase();
      const status = (c.call_status || '').toLowerCase();

      return (
        patientName.includes(term) ||
        handlerName.includes(term) ||
        handlerRole.includes(term) ||
        remarks.includes(term) ||
        callId.includes(term) ||
        purpose.includes(term) ||
        status.includes(term)
      );
    });
  }, [calls, activeTab, statusFilter, fromDate, toDate, tableSearchTerm]);

  const filteredPackageRenewals = useMemo(() => {
    return packageRenewals.filter((pkg) => {
      if (fromDate && pkg.renewal_date && pkg.renewal_date < fromDate) return false;
      if (toDate && pkg.renewal_date && pkg.renewal_date > toDate) return false;
      if (tableSearchTerm.trim()) {
        const term = tableSearchTerm.toLowerCase();
        const matchName = pkg.patient_name?.toLowerCase().includes(term);
        const matchReg = pkg.registration_id?.toLowerCase().includes(term);
        const matchPkg = pkg.package_name?.toLowerCase().includes(term);
        const matchMobile = pkg.mobile_number?.toLowerCase().includes(term);
        if (!matchName && !matchReg && !matchPkg && !matchMobile) return false;
      }
      return true;
    });
  }, [packageRenewals, fromDate, toDate, tableSearchTerm]);

  const formatScheduleText = (dateStr, timeStr) => {
    if (!dateStr) return '—';
    const displayDate = formatDisplayDate(dateStr);
    const timeFormatted = timeStr ? `${timeStr.slice(0, 5)} hrs` : '';
    return timeFormatted ? `${displayDate} at ${timeFormatted}` : displayDate;
  };

  const formatCallDateTime = (dtStr) => {
    if (!dtStr) return '—';
    const d = new Date(dtStr);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  };

  const [overviewGroup, setOverviewGroup] = useState(null);

  const groupedCalls = useMemo(() => {
    const map = new Map();
    for (const c of filteredCalls) {
      const groupKey = c.lead_id
        ? `lead-${c.lead_id}`
        : c.patient_id
          ? `patient-${c.patient_id}`
          : c.lead_name
            ? `leadname-${String(c.lead_name).trim().toLowerCase()}`
            : `call-${c.call_id}`;
      if (!map.has(groupKey)) {
        map.set(groupKey, { key: groupKey, latest: c, history: [c] });
      } else {
        map.get(groupKey).history.push(c);
      }
    }
    return Array.from(map.values());
  }, [filteredCalls]);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-200 shadow-2xs">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <PhoneCall className="w-5 h-5 text-red-600" />
            <span>CRM Telecalling & Patient Retention</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Log outbound/inbound patient communications, follow-ups, renewal reminders, and automated callbacks.
          </p>
        </div>

        <button
          onClick={() => {
            setIsModalOpen(true);
            setSearchResults([]);
          }}
          className="flex items-center gap-2 px-4 py-2.5 bg-red-600 hover:bg-red-700 active:bg-red-800 text-white rounded-xl text-xs font-bold shadow-md shadow-red-500/20 transition-all cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>+ Log Patient Call</span>
        </button>
      </div>

      {/* Tabs Toolbar & Table Search */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 pb-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: 'all', label: 'All Call Records', count: tabCounts.all },
            ...(isProPortal ? [{ id: 'today_calls', label: "Today's Calls", count: proTodayCalls.length }] : []),
            { id: 'callbacks', label: 'Callbacks', count: tabCounts.callbacks },
            { id: 'followup', label: 'Follow-ups', count: tabCounts.followup },
            {
              id: 'renewal',
              label: 'Renewals',
              count: packageRenewals.length + tabCounts.renewal + (isProPortal ? (proRenewalsQueue.expired_packages || []).length : 0),
            },
            { id: 'dues', label: 'Due Reminders', count: tabCounts.dues },
            ...(isProPortal
              ? [
                  { id: 'acq', label: 'ACQ Patients', count: proAcqPatients.length },
                  { id: 'ocnr', label: 'OC / NR Patients', count: proOcnrPatients.length },
                ]
              : []),
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 rounded-xl font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                activeTab === tab.id
                  ? 'bg-red-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
                  activeTab === tab.id
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-200 text-slate-700'
                }`}
              >
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        {/* Call Status Filter, Calendar Date Range (From - To) & Live Search */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full lg:w-auto flex-wrap">
          <div className="flex items-center gap-1.5">
            <div className="relative flex items-center">
              <span className="text-[10px] font-bold text-slate-400 uppercase mr-1">From</span>
              <input
                type="date"
                value={fromDate}
                max={toDate || undefined}
                onChange={(e) => setFromDate(e.target.value)}
                aria-label="From date"
                title="From date"
                className="w-36 px-2.5 py-1.5 text-xs rounded-xl border border-slate-300 bg-white font-semibold text-slate-700 focus:ring-2 focus:ring-red-500 focus:outline-none cursor-pointer"
              />
            </div>
            <div className="relative flex items-center">
              <span className="text-[10px] font-bold text-slate-400 uppercase mr-1">To</span>
              <input
                type="date"
                value={toDate}
                min={fromDate || undefined}
                onChange={(e) => setToDate(e.target.value)}
                aria-label="To date"
                title="To date"
                className="w-36 px-2.5 py-1.5 text-xs rounded-xl border border-slate-300 bg-white font-semibold text-slate-700 focus:ring-2 focus:ring-red-500 focus:outline-none cursor-pointer"
              />
            </div>
            {(fromDate || toDate) && (
              <button
                type="button"
                onClick={() => {
                  setFromDate('');
                  setToDate('');
                }}
                title="Clear date range"
                className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="relative">
            <Filter className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400 pointer-events-none" />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by call status"
              className="w-full sm:w-44 pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-300 bg-white font-semibold text-slate-700 focus:ring-2 focus:ring-red-500 focus:outline-none cursor-pointer"
            >
              <option value="all">All Statuses</option>
              {Object.entries(STATUS_BADGES).map(([value, info]) => (
                <option key={value} value={value}>
                  {info.label}
                </option>
              ))}
            </select>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
            <input
              type="text"
              value={tableSearchTerm}
              onChange={(e) => setTableSearchTerm(e.target.value)}
              placeholder="Search records by name, ID, notes..."
              className="w-full pl-9 pr-3 py-1.5 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-red-500 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* PRO CRM Tabs: Today's Calls, ACQ Patients, OC / NR Patients, and Renewals Queue */}
      {isProPortal && activeTab === 'today_calls' ? (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/60">
            <h2 className="text-sm font-black text-slate-900">Today&apos;s Calls ({proTodayCalls.length})</h2>
          </div>
          {proTodayCalls.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">No calls logged today in CRM Hub.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Time</th>
                    <th className="py-3 px-4">Patient</th>
                    <th className="py-3 px-4">Type / Purpose</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Remarks</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {proTodayCalls.map((tc, idx) => (
                    <tr key={tc.call_id || tc.id || idx} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 text-slate-500 whitespace-nowrap">
                        {tc.call_date || tc.created_at ? new Date(tc.call_date || tc.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—'}
                      </td>
                      <td className="py-3 px-4">
                        <Link to={`/pro/patients/${tc.patient_id}`} className="font-bold text-[#1565C0] hover:underline">
                          {tc.patient_name || `Patient #${tc.patient_id}`}
                        </Link>
                      </td>
                      <td className="py-3 px-4 capitalize">{tc.interaction_type} • {tc.call_purpose?.replace(/_/g, ' ')}</td>
                      <td className="py-3 px-4 capitalize font-semibold text-slate-700">{tc.call_status?.replace(/_/g, ' ')}</td>
                      <td className="py-3 px-4 text-slate-600">{tc.remarks || '—'}</td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedPatient({
                              patient_id: tc.patient_id,
                              full_name: tc.patient_name || `Patient #${tc.patient_id}`,
                              registration_id: tc.registration_id || `Patient #${tc.patient_id}`,
                              mobile_number: tc.mobile_number || '',
                            });
                            setSearchResults([]);
                            setSearchPtTerm('');
                            setFormData({
                              interaction_type: 'outbound',
                              call_purpose: tc.call_purpose || 'followup',
                              call_status: 'connected',
                              callback_date: '',
                              callback_time: '11:00:00',
                              remarks: '',
                            });
                            setIsModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#D32F2F] hover:bg-red-700 text-white rounded-xl text-[11px] font-bold transition shadow-2xs cursor-pointer"
                        >
                          <PhoneCall className="w-3 h-3" />
                          <span>+ Log Call</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : isProPortal && activeTab === 'acq' ? (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/60">
            <h2 className="text-sm font-black text-slate-900">ACQ Patients ({proAcqPatients.length})</h2>
          </div>
          {proAcqPatients.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">No ACQ patients found.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Patient</th>
                    <th className="py-3 px-4">Care Plan / Package</th>
                    <th className="py-3 px-4">Renewal Date</th>
                    <th className="py-3 px-4">Due Amount</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {proAcqPatients.map((a) => {
                    const isPkgDue = a.source_type === 'package_due';
                    return (
                      <tr key={isPkgDue ? `pkg-due-${a.package_id}` : (a.acq_id || a.id)} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <Link to={`/pro/patients/${a.patient_id}`} className="font-bold text-[#1565C0] hover:underline">
                            {a.patient_name || `Patient #${a.patient_id}`}
                          </Link>
                        </td>
                        <td className="py-3 px-4">
                          {isPkgDue ? (
                            <div>
                              <div className="font-semibold text-slate-800">{a.package_name}</div>
                              <div className="text-[10px] text-slate-400">{a.duration_days ? `${a.duration_days} Days` : a.package_type}</div>
                            </div>
                          ) : (
                            <span>{a.frequency || 'Monthly Plan'}</span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono">{a.renewal_date || a.end_date || '—'}</td>
                        <td className="py-3 px-4 font-mono font-bold text-red-600">{isPkgDue ? `₹${Number(a.due_amount || 0).toFixed(2)}` : '—'}</td>
                        <td className="py-3 px-4 capitalize">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800">{a.status}</span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedPatient({
                                patient_id: a.patient_id,
                                full_name: a.patient_name || `Patient #${a.patient_id}`,
                                registration_id: a.registration_id || `Patient #${a.patient_id}`,
                                mobile_number: a.mobile_number || '',
                              });
                              setSearchResults([]);
                              setSearchPtTerm('');
                              setFormData({
                                interaction_type: 'outbound',
                                call_purpose: isPkgDue ? 'due_payment' : 'acq',
                                call_status: 'connected',
                                callback_date: '',
                                callback_time: '11:00:00',
                                remarks: isPkgDue ? `Package due follow-up: ${a.package_name}` : 'ACQ monthly care plan follow-up',
                              });
                              setIsModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#D32F2F] hover:bg-red-700 text-white rounded-xl text-[11px] font-bold transition shadow-2xs cursor-pointer"
                          >
                            <PhoneCall className="w-3 h-3" />
                            <span>+ Log Call</span>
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
      ) : isProPortal && activeTab === 'ocnr' ? (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/60">
            <h2 className="text-sm font-black text-slate-900">OC / NR Patients ({proOcnrPatients.length})</h2>
          </div>
          {proOcnrPatients.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">No OC / NR records found.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Patient</th>
                    <th className="py-3 px-4">Class</th>
                    <th className="py-3 px-4">Reason</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {proOcnrPatients.map((o) => (
                    <tr key={o.oc_nr_id ? `ocnr-${o.oc_nr_id}` : `consult-${o.patient_id}-${o.id}`} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 text-slate-500">{o.marked_at ? new Date(o.marked_at).toLocaleDateString('en-IN') : '—'}</td>
                      <td className="py-3 px-4">
                        <Link to={`/pro/patients/${o.patient_id}`} className="font-bold text-[#1565C0] hover:underline">
                          {o.patient_name || `Patient #${o.patient_id}`}
                        </Link>
                        {(o.registration_id || o.mobile_number || o.doctor_name) && (
                          <div className="text-[11px] text-slate-400">
                            {[o.registration_id, o.mobile_number, o.doctor_name ? `Dr. ${o.doctor_name}` : null].filter(Boolean).join(' • ')}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 uppercase font-bold text-slate-900">{o.classification}</td>
                      <td className="py-3 px-4 capitalize text-slate-700">{o.reason?.replace(/_/g, ' ') || 'Not given'}</td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedPatient({
                              patient_id: o.patient_id,
                              full_name: o.patient_name || `Patient #${o.patient_id}`,
                              registration_id: o.registration_id || `Patient #${o.patient_id}`,
                              mobile_number: o.mobile_number || '',
                            });
                            setSearchResults([]);
                            setSearchPtTerm('');
                            setFormData({
                              interaction_type: 'outbound',
                              call_purpose: 'ocnr',
                              call_status: 'connected',
                              callback_date: '',
                              callback_time: '11:00:00',
                              remarks: `OC/NR follow-up (${o.classification?.toUpperCase() || 'OC'}): ${o.reason || ''}`,
                            });
                            setIsModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#D32F2F] hover:bg-red-700 text-white rounded-xl text-[11px] font-bold transition shadow-2xs cursor-pointer"
                        >
                          <PhoneCall className="w-3 h-3" />
                          <span>+ Log Call</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
      <>
      {/* Package & Medicine Renewal Reminders + Recorded Package Renewals (PRO) */}
      {isProPortal && activeTab === 'renewal' && (
        <div className="space-y-4">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xs p-5 space-y-3">
            <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider">
              Package &amp; Medicine Renewal Reminders ({(proRenewalsQueue.expired_packages || []).length})
            </h3>
            {(proRenewalsQueue.expired_packages || []).length === 0 ? (
              <p className="text-xs text-slate-400 py-2">No medicine or package renewal reminders due.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {proRenewalsQueue.expired_packages.map((p) => (
                  <div key={`med-ren-${p.package_id}`} className="py-3 flex items-center justify-between flex-wrap gap-2 text-xs">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-slate-900">{p.package_name}</span>
                        {p.is_med_renewal_due && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                            Medicine Renewal Reminder • {p.min_med_duration_days}d least duration
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Patient: <Link to={`/pro/patients/${p.patient_id}`} className="font-bold text-[#1565C0] hover:underline">{p.patient_name}</Link>
                        {p.is_med_renewal_due && p.med_renewal_date && ` • Medicine Renewal Date: ${p.med_renewal_date}`}
                        {p.to_date && ` • Package Ends: ${p.to_date}`}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedPatient({
                            patient_id: p.patient_id,
                            full_name: p.patient_name,
                            registration_id: p.registration_id || `Patient #${p.patient_id}`,
                            mobile_number: p.mobile_number || '',
                          });
                          setSearchResults([]);
                          setSearchPtTerm('');
                          setFormData({
                            interaction_type: 'outbound',
                            call_purpose: 'package_renewal',
                            call_status: 'connected',
                            callback_date: '',
                            callback_time: '11:00:00',
                            remarks: `Renewal reminder: ${p.package_name}${p.med_renewal_date ? ` (Med renewal: ${p.med_renewal_date})` : ''}`,
                          });
                          setIsModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#D32F2F] hover:bg-red-700 text-white rounded-xl text-[11px] font-bold transition shadow-2xs cursor-pointer"
                      >
                        <PhoneCall className="w-3 h-3" />
                        <span>+ Log Renewal Call</span>
                      </button>
                      <Link
                        to={`/pro/packages?patient_id=${p.patient_id}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[11px] font-bold transition shadow-2xs"
                      >
                        <span>Renew Package</span>
                        <ArrowRight className="w-3 h-3" />
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xs p-5 space-y-3">
            <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider">
              Recorded Package Renewals ({(proRenewalsQueue.renewals || []).length})
            </h3>
            {(proRenewalsQueue.renewals || []).length === 0 ? (
              <p className="text-xs text-slate-400 py-2">No renewals recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
                    <tr>
                      <th className="py-2.5 px-3">Date</th>
                      <th className="py-2.5 px-3">Patient</th>
                      <th className="py-2.5 px-3">Doctor</th>
                      <th className="py-2.5 px-3">Amount</th>
                      <th className="py-2.5 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {proRenewalsQueue.renewals.map((r) => (
                      <tr key={r.id || r.renewal_id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3 font-medium text-slate-700">{r.renewal_date}</td>
                        <td className="py-2.5 px-3">
                          <Link to={`/pro/patients/${r.patient_id}`} className="font-bold text-[#1565C0] hover:underline">
                            {r.patient_name || `Patient #${r.patient_id}`}
                          </Link>
                        </td>
                        <td className="py-2.5 px-3">{r.doctor_name || '—'}</td>
                        <td className="py-2.5 px-3 font-mono font-bold text-emerald-700">₹{Number(r.amount || 0).toFixed(2)}</td>
                        <td className="py-2.5 px-3">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 capitalize">
                            {r.status || 'Renewed'}
                          </span>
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

      {/* Package Renewal Reminders (shown in Renewals tab for both Reception & PRO) */}
      {activeTab === 'renewal' && (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-50/60">
            <div>
              <h2 className="text-sm font-black text-slate-900">
                Package Renewal Reminders ({filteredPackageRenewals.length})
              </h2>
              <p className="text-[11px] text-slate-500">
                Packages expiring within 5 days, due today, or expired. Log a renewal call to update the latest outreach status for Reception &amp; PRO.
              </p>
            </div>
          </div>
          {filteredPackageRenewals.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              No packages due for renewal matching the selected filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Patient</th>
                    <th className="py-3 px-4">Package</th>
                    <th className="py-3 px-4">Renewal Date</th>
                    <th className="py-3 px-4">Last Renewal Call</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredPackageRenewals.map((pkg) => {
                    const days = Number(pkg.days_until_renewal);
                    const dueBadge =
                      days < 0
                        ? { text: `Overdue ${Math.abs(days)}d`, cls: 'bg-red-100 text-red-700 border-red-200' }
                        : days === 0
                        ? { text: 'Due Today', cls: 'bg-amber-100 text-amber-800 border-amber-200' }
                        : { text: `In ${days}d`, cls: 'bg-blue-50 text-blue-700 border-blue-200' };
                    return (
                      <tr key={pkg.package_id} className="hover:bg-slate-50/70 transition">
                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-900">{pkg.patient_name}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {pkg.registration_id || `#${pkg.patient_id}`} • {pkg.mobile_number || '—'}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-800">{pkg.package_name}</div>
                          <div className="text-[10px] uppercase text-slate-400 font-semibold">
                            {pkg.package_type} • {pkg.package_status}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-mono font-bold text-slate-800">{pkg.renewal_date}</div>
                          <span className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold border ${dueBadge.cls}`}>
                            {dueBadge.text}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          {pkg.last_call_id ? (
                            <div className="space-y-0.5">
                              <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 capitalize">
                                {String(pkg.last_call_status || '').replace('_', ' ')}
                              </span>
                              <div className="text-[11px] text-slate-500">
                                {pkg.last_called_by || 'Staff'} • {pkg.last_call_date ? new Date(pkg.last_call_date).toLocaleDateString() : ''}
                              </div>
                              {pkg.last_call_remarks && (
                                <div className="text-[11px] text-slate-600 truncate max-w-[220px]" title={pkg.last_call_remarks}>
                                  {pkg.last_call_remarks}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500">
                              Not Called Yet
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedPatient({
                                  patient_id: pkg.patient_id,
                                  full_name: pkg.patient_name,
                                  registration_id: pkg.registration_id || `Patient #${pkg.patient_id}`,
                                  mobile_number: pkg.mobile_number,
                                });
                                setSearchResults([]);
                                setSearchPtTerm('');
                                setFormData({
                                  interaction_type: 'outbound',
                                  call_purpose: 'package_renewal',
                                  call_status: 'connected',
                                  callback_date: '',
                                  callback_time: '11:00:00',
                                  remarks: `Package renewal follow-up: ${pkg.package_name} (Renewal: ${pkg.renewal_date})`,
                                });
                                setIsModalOpen(true);
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#D32F2F] hover:bg-red-700 text-white rounded-xl text-[11px] font-bold transition shadow-2xs cursor-pointer"
                            >
                              <PhoneCall className="w-3 h-3" />
                              <span>+ Log Renewal Call</span>
                            </button>
                            {isProPortal && (
                              <Link
                                to={`/pro/packages?patient_id=${pkg.patient_id}`}
                                className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[11px] font-bold transition shadow-2xs"
                              >
                                <span>Renew Package</span>
                                <ArrowRight className="w-3 h-3" />
                              </Link>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Calls Table */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-2xs overflow-hidden">
        {loading ? (
          <LoadingSpinner label="Loading CRM call records from database..." />
        ) : filteredCalls.length === 0 ? (
          <div className="p-12 text-center text-slate-400 text-xs space-y-2">
            <PhoneForwarded className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="font-semibold text-slate-600">
              {activeTab === 'renewal'
                ? 'No registration renewal calls logged yet.'
                : activeTab === 'dues'
                ? 'No due payment reminder calls logged yet.'
                : activeTab === 'callbacks'
                ? 'No callback requests logged in this branch.'
                : activeTab === 'followup'
                ? 'No follow-up calls logged yet.'
                : 'No call records found.'}
            </p>
            <p className="text-[11px] text-slate-400">
              {activeTab === 'renewal'
                ? 'Use "+ Log Patient Call" and select Purpose: "Registration Renewal" to log patient renewal outreach.'
                : activeTab === 'dues'
                ? 'Use "+ Log Patient Call" and select Purpose: "Due Payment Reminder" to log collections outreach.'
                : 'Click "+ Log Patient Call" above to record an inbound or outbound call.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <th className="py-3.5 px-4">Call ID & Direction</th>
                  <th className="py-3.5 px-4">Patient / Contact</th>
                  <th className="py-3.5 px-4">Call Purpose</th>
                  <th className="py-3.5 px-4">Call Status</th>
                  <th className="py-3.5 px-4">Callback Schedule</th>
                  <th className="py-3.5 px-4">Handled By</th>
                  <th className="py-3.5 px-4">Remarks</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {groupedCalls.map((group) => {
                  const c = group.latest;
                  const statusInfo = STATUS_BADGES[c.call_status] || {
                    label: c.call_status?.replace('_', ' '),
                    bg: 'bg-slate-100 text-slate-700 border-slate-200',
                  };
                  const purposeLabel = PURPOSE_LABELS[c.call_purpose] || c.call_purpose?.replace('_', ' ');

                  return (
                    <tr key={group.key} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold text-slate-900">#{c.call_id}</span>
                            <span
                              className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-md inline-block ${
                                c.interaction_type === 'inbound'
                                  ? 'bg-blue-100 text-blue-800'
                                  : 'bg-slate-100 text-slate-700'
                              }`}
                            >
                              {c.interaction_type}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 font-medium mt-1">
                            {formatCallDateTime(c.created_at)}
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
                            <span>{c.patient_name || c.lead_name || 'Registered Patient'}</span>
                            {group.history.length > 1 && (
                              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                                {group.history.length} calls
                              </span>
                            )}
                          </div>
                          {c.patient_id && (
                            <div className="text-[10px] text-slate-400 font-mono">Patient #{c.patient_id}</div>
                          )}
                        </td>

                        <td className="py-3.5 px-4">
                          <span className="capitalize font-semibold text-slate-700 bg-slate-50 px-2 py-0.5 rounded-lg border border-slate-200 text-[11px] inline-block">
                            {purposeLabel}
                          </span>
                        </td>

                        <td className="py-3.5 px-4">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold capitalize border inline-block ${statusInfo.bg}`}
                          >
                            {statusInfo.label}
                          </span>
                        </td>

                        <td className="py-3.5 px-4 font-mono text-[11px]">
                          {c.callback_date ? (
                            <span className="text-amber-800 font-semibold bg-amber-50 px-2 py-0.5 rounded-lg border border-amber-200 flex items-center gap-1 w-fit">
                              <Clock className="w-3 h-3 text-amber-600 shrink-0" />
                              <span>{formatScheduleText(c.callback_date, c.callback_time)}</span>
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-slate-700 font-medium">
                          <div className="flex items-center gap-1.5">
                            <User className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <div>
                              <span className="font-semibold text-slate-800 block">{c.handled_by_name || 'Staff User'}</span>
                              {(c.handled_by_role || c.lead_source_portal) && (
                                <span className="text-[10px] text-slate-400 font-medium block">
                                  {({
                                    super_admin: 'Super Admin Portal',
                                    doctor: 'Doctor Portal',
                                    receptionist: 'Receptionist Portal',
                                    pro_manager: 'PRO Portal',
                                    pharmacy: 'Pharmacy Portal',
                                    executive: 'Executive Desk',
                                  }[c.handled_by_role]) || c.lead_source_portal || c.handled_by_role}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 text-slate-500 italic max-w-xs truncate">
                          {c.remarks || '—'}
                        </td>

                        <td className="py-3.5 px-4 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenRowLogCall(c)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold rounded-lg shadow-2xs transition-colors cursor-pointer whitespace-nowrap"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>Log Call</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setOverviewGroup(group)}
                              title="View follow-up history overview"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Overview</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>
      )}

      {/* Record Package Renewal Modal (PRO) */}
      <Modal
        isOpen={!!renewalModal}
        onClose={() => setRenewalModal(null)}
        title={`Record Package Renewal${renewalModal?.patient_name ? `: ${renewalModal.patient_name}` : ''}`}
        maxWidth="max-w-md"
      >
        {renewalModal && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!renewalModal.patient_id || !renewalModal.renewal_amount) {
                showToast('Renewal amount is required', 'error');
                return;
              }
              setSubmitting(true);
              try {
                const res = await proApi.createRenewal({
                  patient_id: parseInt(renewalModal.patient_id, 10),
                  package_id: renewalModal.package_id ? parseInt(renewalModal.package_id, 10) : null,
                  renewal_amount: parseFloat(renewalModal.renewal_amount),
                  call_status: renewalModal.call_status || 'renewed',
                  remarks: renewalModal.remarks || '',
                });
                if (res.success) {
                  showToast('Package renewal recorded successfully', 'success');
                  setRenewalModal(null);
                  fetchProCrmData();
                  fetchPackageRenewals();
                } else {
                  showToast(res.message || 'Failed to record renewal', 'error');
                }
              } catch (err) {
                showToast(err.message || 'Failed to record renewal', 'error');
              } finally {
                setSubmitting(false);
              }
            }}
            className="space-y-4 text-xs text-slate-700"
          >
            {renewalModal.package_name && (
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 font-bold text-slate-800">
                Package: {renewalModal.package_name}
              </div>
            )}
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">Renewal Amount (₹) *</label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={renewalModal.renewal_amount}
                onChange={(e) => setRenewalModal({ ...renewalModal, renewal_amount: e.target.value })}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 font-mono font-bold focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">Remarks</label>
              <textarea
                rows={2}
                value={renewalModal.remarks}
                onChange={(e) => setRenewalModal({ ...renewalModal, remarks: e.target.value })}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRenewalModal(null)}
                className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 rounded-xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl cursor-pointer disabled:opacity-50"
              >
                {submitting ? 'Saving...' : 'Save Renewal'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Log Call Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setSearchResults([]);
        }}
        title="Log Patient CRM Call & Schedule Callback"
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4 text-xs text-slate-700">
          {/* Patient Picker */}
          <div className="p-3.5 bg-red-50/50 rounded-2xl border border-red-200 space-y-2">
            <label className="block text-[11px] font-bold text-red-900 uppercase tracking-wider">
              1. Search & Select Patient *
            </label>

            {!selectedPatient ? (
              <AutocompleteSearch
                searchFn={(term, signal) =>
                  isProPortal
                    ? proApi.searchCrmPatients({ search: term })
                    : receptionistApi.searchPatients({ search: term })
                }
                onSelect={(pt) => {
                  setSelectedPatient(pt);
                  setSearchResults([]);
                  setSearchPtTerm('');
                }}
                placeholder="Search by Mobile, Registration ID, or Name..."
                findButtonColor="bg-red-600 hover:bg-red-700 active:bg-red-800 text-white"
                inputClassName="border-red-300 focus:ring-red-500 rounded-xl"
              />
            ) : (
              <div className="p-3 bg-white rounded-xl border border-red-200 text-xs flex justify-between items-center shadow-2xs">
                <div>
                  <span className="font-bold text-slate-900 block text-sm">
                    {selectedPatient.full_name || selectedPatient.patient_name}
                  </span>
                  <span className="text-slate-500 font-mono text-[11px] block mt-0.5">
                    {selectedPatient.registration_id}
                    {selectedPatient.mobile_number ? ` • ${selectedPatient.mobile_number}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPatient(null);
                    setSearchResults([]);
                    setSearchPtTerm('');
                  }}
                  className="px-2.5 py-1 text-[11px] font-bold text-red-700 bg-red-50 hover:bg-red-100 rounded-lg transition-colors cursor-pointer border border-red-200"
                >
                  Change
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">Interaction Direction *</label>
              <select
                value={formData.interaction_type}
                onChange={(e) => setFormData({ ...formData, interaction_type: e.target.value })}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-red-500 focus:outline-none font-bold"
              >
                <option value="outbound">Outbound (We Called)</option>
                <option value="inbound">Inbound (Patient Called)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">Call Purpose *</label>
              <select
                value={formData.call_purpose}
                onChange={(e) => setFormData({ ...formData, call_purpose: e.target.value })}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-red-500 focus:outline-none capitalize font-medium"
              >
                <option value="followup">Follow-up Call</option>
                <option value="package_renewal">Package Renewal</option>
                <option value="renewal">Registration Renewal</option>
                <option value="due_payment">Due Payment Reminder</option>
                <option value="acq">ACQ Monthly Care Plan</option>
                <option value="ocnr">OC / NR Attrition Check</option>
                <option value="appointment">Appointment Confirmation</option>
                <option value="general_enquiry">General Enquiry</option>
                <option value="callback">Scheduled Callback</option>
                <option value="patient_feedback">Patient Feedback</option>
                <option value="other">Other</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">Call Outcome Status *</label>
            <select
              value={formData.call_status}
              onChange={(e) => setFormData({ ...formData, call_status: e.target.value })}
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-red-500 focus:outline-none font-bold capitalize"
            >
              <option value="connected">Connected / Spoke with Patient</option>
              <option value="callback_requested">Call Back Requested (Creates Task)</option>
              <option value="busy">Line Busy</option>
              <option value="not_connected">Not Connected / Ringing</option>
              <option value="switched_off">Switched Off</option>
              <option value="interested">Patient Interested</option>
              <option value="not_interested">Not Interested</option>
              <option value="appointment_booked">Appointment Booked</option>
              <option value="followup_required">Follow-up Required</option>
              <option value="completed">Completed</option>
              <option value="closed">Closed</option>
            </select>
          </div>

          {/* Conditional Callback Date/Time */}
          {formData.call_status === 'callback_requested' && (
            <div className="p-3 bg-amber-50 rounded-2xl border border-amber-200 space-y-2">
              <span className="text-[11px] font-bold text-amber-900 block flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-amber-700" />
                <span>Callback Schedule (Automatic Task Creation) *</span>
              </span>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-semibold text-amber-800 mb-1">Callback Date *</label>
                  <input
                    type="date"
                    required
                    value={formData.callback_date}
                    onChange={(e) => setFormData({ ...formData, callback_date: e.target.value })}
                    className="w-full px-3 py-1.5 text-xs rounded-xl border border-amber-300 bg-white focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-amber-800 mb-1">Callback Time</label>
                  <input
                    type="time"
                    value={formData.callback_time}
                    onChange={(e) => setFormData({ ...formData, callback_time: e.target.value })}
                    className="w-full px-3 py-1.5 text-xs rounded-xl border border-amber-300 bg-white focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">Call Notes & Remarks</label>
            <input
              type="text"
              value={formData.remarks}
              onChange={(e) => setFormData({ ...formData, remarks: e.target.value })}
              placeholder="e.g. Patient mentioned recovering well, requested callback Wednesday"
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-red-500 focus:outline-none"
            />
          </div>

          <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => {
                setIsModalOpen(false);
                setSearchResults([]);
              }}
              className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl shadow-md cursor-pointer"
            >
              {submitting ? 'Saving...' : 'Save Call Log'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Call & Follow-Up History Overview Modal */}
      {overviewGroup && (
        <Modal
          isOpen={!!overviewGroup}
          onClose={() => setOverviewGroup(null)}
          title={`Follow-Up Overview — ${overviewGroup.latest?.patient_name || overviewGroup.latest?.lead_name || 'Contact'}`}
          maxWidth="max-w-4xl"
        >
          <div className="space-y-4 text-xs">
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <span>{overviewGroup.latest?.patient_name || overviewGroup.latest?.lead_name || 'Registered Patient'}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800">
                    {overviewGroup.history.length} call{overviewGroup.history.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                  {overviewGroup.latest?.patient_id
                    ? `Patient #${overviewGroup.latest.patient_id}`
                    : overviewGroup.latest?.lead_id
                      ? `Lead #${overviewGroup.latest.lead_id}`
                      : 'Contact'}
                  {' • '}Latest Update: {formatCallDateTime(overviewGroup.latest?.created_at)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const target = overviewGroup.latest;
                  setOverviewGroup(null);
                  handleOpenRowLogCall(target);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl shadow-xs cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Log New Call</span>
              </button>
            </div>

            <div className="rounded-2xl border border-slate-200 overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center gap-1.5 font-bold text-slate-700">
                <History className="w-3.5 h-3.5 text-red-600" />
                <span>Complete Follow-Up &amp; Call History ({overviewGroup.history.length})</span>
              </div>
              <div className="overflow-x-auto max-h-[55vh] overflow-y-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50/70 border-b border-slate-100 text-[10px] font-bold text-slate-500 uppercase sticky top-0">
                    <tr>
                      <th className="py-2.5 px-3">Date &amp; Time</th>
                      <th className="py-2.5 px-3">Call ID</th>
                      <th className="py-2.5 px-3">Purpose</th>
                      <th className="py-2.5 px-3">Follow-Up Status</th>
                      <th className="py-2.5 px-3">Callback</th>
                      <th className="py-2.5 px-3">Handled By</th>
                      <th className="py-2.5 px-3">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {overviewGroup.history.map((h) => {
                      const hStatus = STATUS_BADGES[h.call_status] || {
                        label: h.call_status?.replace('_', ' '),
                        bg: 'bg-slate-100 text-slate-700 border-slate-200',
                      };
                      const hPurpose = PURPOSE_LABELS[h.call_purpose] || h.call_purpose?.replace('_', ' ');
                      const portalLabel =
                        ({
                          super_admin: 'Super Admin Portal',
                          doctor: 'Doctor Portal',
                          receptionist: 'Receptionist Portal',
                          pro_manager: 'PRO Portal',
                          pharmacy: 'Pharmacy Portal',
                          executive: 'Executive Desk',
                        }[h.handled_by_role]) || h.lead_source_portal || '';
                      return (
                        <tr key={h.call_id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-3 font-medium text-slate-700 whitespace-nowrap">
                            {formatCallDateTime(h.created_at)}
                          </td>
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-800 whitespace-nowrap">
                            #{h.call_id} ({h.interaction_type})
                          </td>
                          <td className="py-2.5 px-3 capitalize text-slate-600">{hPurpose}</td>
                          <td className="py-2.5 px-3">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold capitalize border inline-block ${hStatus.bg}`}>
                              {hStatus.label}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-600">
                            {h.callback_date ? formatScheduleText(h.callback_date, h.callback_time) : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 font-medium">
                            <div>{h.handled_by_name || 'Staff User'}</div>
                            {portalLabel && <div className="text-[10px] text-slate-400">{portalLabel}</div>}
                          </td>
                          <td className="py-2.5 px-3 text-slate-500 italic">{h.remarks || '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
