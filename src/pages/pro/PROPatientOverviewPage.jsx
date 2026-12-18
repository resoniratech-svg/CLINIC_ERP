/* global URLSearchParams */
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import {
  User,
  Stethoscope,
  Pill,
  Receipt,
  CreditCard,
  Package,
  Clock,
  PhoneCall,
  CheckCircle,
  AlertCircle,
  FileText,
  Calendar,
  Building,
  ArrowRight,
  ShieldAlert,
  ShieldCheck,
  Search,
  ExternalLink,
  ChevronRight,
  Plus,
  History,
  Printer,
  Eye,
  CheckSquare,
  Square,
  Edit3,
  RotateCcw,
  X,
  Trash2
} from 'lucide-react';
import { proApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { MedicineSelector } from '../../components/doctor/MedicineSelector';
import { useToast } from '../../context/ToastContext';
import { PROInvoiceModal } from './PROInvoiceModal';
import { PROPaymentModal } from '../../components/common/PROPaymentModal';
import { RefundSlipModal } from './RefundSlipModal';
import { formatCurrency, roundMoney, safeSubtract } from '../../utils/moneyUtils';
import { formatDisplayDate as formatDate } from '../../utils/dateUtils';

const ALLOWED_OVERVIEW_TABS = ['clinical', 'billing_review', 'financials', 'history', 'crm', 'checklist'];

export const PROPatientOverviewPage = () => {
  const { id: paramPatientId } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { showToast } = useToast();

  const urlTabParam = searchParams.get('tab');
  const initialTab = ALLOWED_OVERVIEW_TABS.includes(urlTabParam) ? urlTabParam : 'clinical';

  const [patientId, setPatientId] = useState(paramPatientId || null);
  const [overview, setOverview] = useState(null);
  const [checklist, setChecklist] = useState(null);
  const [loading, setLoading] = useState(!!paramPatientId);
  const [completing, setCompleting] = useState(false);

  // Inline Enroll Package Modal State (opened from Prescriptions & Treatments -> Generate Bill)
  const [showEnrollPkgModal, setShowEnrollPkgModal] = useState(false);
  const [enrollPkgForm, setEnrollPkgForm] = useState({
    package_name: '',
    package_type: 'monthly',
    from_date: new Date().toISOString().split('T')[0],
    to_date: '',
    package_amount: '',
    discount_amount: '0',
    remarks: '',
  });
  const [enrollPkgMeds, setEnrollPkgMeds] = useState([]);
  const [enrollPkgMedToAdd, setEnrollPkgMedToAdd] = useState(null);
  const [enrollingPkg, setEnrollingPkg] = useState(false);

  const handleEnrollAttachDoctorMed = (docItem) => {
    const medId = docItem.medicine_id;
    if (!medId) return;
    const mapped = {
      medicine_id: medId,
      medicine_name: docItem.medicine_name || getMedicineName(docItem),
      generic_name: docItem.generic_name || '',
      strength: docItem.strength || '',
      dosage: docItem.dosage || '1 tab',
      frequency: docItem.frequency || '1 time/day',
      duration_days: docItem.duration_days || 1,
      quantity: docItem.quantity || 1,
      route: docItem.route || 'oral',
    };
    setEnrollPkgMeds((prev) => {
      if (prev.some((m) => m.medicine_id === medId)) {
        return prev.map((m) => (m.medicine_id === medId ? mapped : m));
      }
      return [...prev, mapped];
    });
  };

  const handleEnrollAddSelectedMed = () => {
    if (!enrollPkgMedToAdd) return;
    if (enrollPkgMeds.some((m) => m.medicine_id === enrollPkgMedToAdd.id)) {
      showToast('This medicine is already in the package prescription', 'error');
      return;
    }
    setEnrollPkgMeds((prev) => [
      ...prev,
      {
        medicine_id: enrollPkgMedToAdd.id,
        medicine_name: enrollPkgMedToAdd.medicine_name,
        generic_name: enrollPkgMedToAdd.generic_name || '',
        strength: enrollPkgMedToAdd.strength || '',
        dosage: '1 tab',
        frequency: '1 time/day',
        duration_days: 1,
        quantity: 1,
        route: 'oral',
      },
    ]);
    setEnrollPkgMedToAdd(null);
  };

  const handleEnrollPackageSubmit = async (e) => {
    e.preventDefault();
    if (!patient?.patient_id) return;
    if (!enrollPkgForm.package_name.trim()) {
      showToast('Package Name is required', 'error');
      return;
    }
    const pkgAmtNum = parseFloat(enrollPkgForm.package_amount);
    if (isNaN(pkgAmtNum) || pkgAmtNum < 0) {
      showToast('Please enter a valid Package Amount', 'error');
      return;
    }
    const discAmtNum = Math.max(0, parseFloat(enrollPkgForm.discount_amount || 0) || 0);
    if (discAmtNum > pkgAmtNum) {
      showToast('Discount cannot exceed Package Amount', 'error');
      return;
    }
    if (enrollPkgForm.package_type === 'custom' && !enrollPkgForm.to_date) {
      showToast('Please select To Date for custom duration package', 'error');
      return;
    }
    for (const med of enrollPkgMeds) {
      const dur = parseInt(med.duration_days, 10);
      const qty = parseInt(med.quantity, 10);
      if (isNaN(dur) || dur <= 0) {
        showToast(`Duration for ${med.medicine_name} must be positive`, 'error');
        return;
      }
      if (isNaN(qty) || qty <= 0) {
        showToast(`Quantity for ${med.medicine_name} must be positive`, 'error');
        return;
      }
    }

    setEnrollingPkg(true);
    try {
      const res = await proApi.createPackage({
        ...enrollPkgForm,
        package_name: enrollPkgForm.package_name.trim(),
        patient_id: patient.patient_id,
        package_amount: pkgAmtNum,
        discount_amount: discAmtNum,
        generate_bill: true,
        collect_payment: false,
        prescription_items: enrollPkgMeds.map((m) => ({
          medicine_id: m.medicine_id,
          dosage: String(m.dosage || '1 tab').trim(),
          frequency: String(m.frequency || '1 time/day').trim(),
          duration_days: parseInt(m.duration_days, 10) || 1,
          quantity: parseInt(m.quantity, 10) || 1,
          route: m.route || 'oral',
        })),
      });

      if (res.success) {
        const createdBill = res.data?.bill || null;
        const createdInvoiceId = res.data?.invoice_id || createdBill?.bill_id;
        showToast(
          createdInvoiceId
            ? 'Package enrolled and invoice generated! Please select payment method.'
            : 'Package enrolled successfully!',
          'success'
        );
        setShowEnrollPkgModal(false);
        setEnrollPkgMedToAdd(null);
        await loadOverview(patient.patient_id);

        if (createdBill && parseFloat(createdBill.final_amount || 0) > 0) {
          setPaymentModalBill({
            ...createdBill,
            patient_id: patient.patient_id,
            patient_name: patient.full_name || patient.patient_name || 'Patient',
            paid_amount: 0,
          });
          setShowPaymentModal(true);
        } else if (createdInvoiceId) {
          setSelectedInvoiceId(createdInvoiceId);
          setShowInvoiceModal(true);
        }
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to enroll package', 'error');
    } finally {
      setEnrollingPkg(false);
    }
  };
  const completeLockRef = useRef(false);
  const [activeTab, setActiveTab] = useState(initialTab); // clinical | billing_review | financials | history | crm | checklist
  const [selectedInvoiceId, setSelectedInvoiceId] = useState(null);
  const [selectedReceiptPaymentId, setSelectedReceiptPaymentId] = useState(null);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);

  // Inline payment modal state (replaces navigation to /pro/payments)
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentModalBill, setPaymentModalBill] = useState(null);

  // Refund Slip Modal state
  const [selectedRefundId, setSelectedRefundId] = useState(null);
  const [showRefundSlipModal, setShowRefundSlipModal] = useState(false);

  // Search state when no paramPatientId
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [queuePatients, setQueuePatients] = useState([]);

  // Prescription & Treatment Plan billing selection state
  // selectedBillingIds: Set of "rx-{id}" | "tp-{treatment_id}" — ONLY selection, NEVER source data
  const [selectedBillingIds, setSelectedBillingIds] = useState(new Set());
  // billingItemEdits: { "rx-{id}": {dosage, quantity, frequency, duration_days}, "tp-{id}": {duration, amount} }
  const [billingItemEdits, setBillingItemEdits] = useState({});
  // Which item's Edit panel is expanded (key = "rx-{id}" | "tp-{id}", null = none)
  const [editingItemKey, setEditingItemKey] = useState(null);
  // Whether billing state has been initialized for the current overview
  const [billingInitialized, setBillingInitialized] = useState(false);


  useEffect(() => {
    if (paramPatientId) {
      setPatientId(paramPatientId);
    } else {
      // Load current queue patients for quick selection
      proApi.getPatientQueue().then(res => {
        if (res.success) setQueuePatients(res.data || []);
      }).catch(() => {});
    }
  }, [paramPatientId]);

  useEffect(() => {
    if (paramPatientId) return;
    const term = searchQuery.trim();
    if (!term) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      proApi.searchPatients({ search: term, limit: 15 })
        .then(res => {
          if (!cancelled && res.success) setSearchResults(res.data || []);
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [paramPatientId, searchQuery]);

  const loadOverview = useCallback(async (pid) => {
    if (!pid) return;
    setLoading(true);
    // Reset billing state for new patient
    setSelectedBillingIds(new Set());
    setBillingItemEdits({});
    setEditingItemKey(null);
    setBillingInitialized(false);
    try {
      const [ovRes, chRes] = await Promise.allSettled([
        proApi.getPatientOverview(pid),
        proApi.getPROChecklist(pid)
      ]);

      if (ovRes.status === 'fulfilled' && ovRes.value.success) {
        setOverview(ovRes.value.data);
      } else {
        showToast('Patient overview not found or access denied', 'error');
      }

      if (chRes.status === 'fulfilled' && chRes.value.success) {
        setChecklist(chRes.value.data);
      }
    } catch (err) {
      showToast(err.message || 'Error loading patient 360 overview', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    const t = searchParams.get('tab');
    if (t && ALLOWED_OVERVIEW_TABS.includes(t)) {
      setActiveTab(t);
    }
  }, [searchParams]);

  const handleSelectTab = useCallback((tabId) => {
    setActiveTab(tabId);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', tabId);
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (patientId) {
      loadOverview(patientId);
    }
  }, [patientId, loadOverview]);

  const handleCompletePRO = async () => {
    if (!patientId || completeLockRef.current || completing) return;

    const checklistFlags = checklist?.checklist || {};
    const pendingGateLabels = [
      !checklistFlags.doctor_consultation_completed && 'Doctor Consultation Completed',
      !checklistFlags.billing_completed && 'Treatment / Package Invoice Generated',
      !checklistFlags.payment_or_due_recorded && 'Payment or Outstanding Due Recorded'
    ].filter(Boolean);

    if (checklist && pendingGateLabels.length > 0) {
      showToast(`Pending checklist item(s): ${pendingGateLabels.join(', ')}. Complete them before releasing to Pharmacy.`, 'error');
      handleSelectTab('checklist');
      return;
    }

    completeLockRef.current = true;
    setCompleting(true);
    try {
      const res = await proApi.completePRO(patientId);
      if (res.success) {
        showToast(res.message || 'PRO Completion successful! Prescription released to Pharmacy queue.', 'success');
        // Refresh checklist & overview
        await loadOverview(patientId);
      }
    } catch (err) {
      const serverMissing = err.response?.data?.data?.missing_items;
      const detail = Array.isArray(serverMissing) && serverMissing.length > 0
        ? `Pending checklist item(s): ${serverMissing.join(', ')}`
        : (err.response?.data?.message || err.message || 'Checklist incomplete. Complete treatment billing & payment first.');
      showToast(detail, 'error');
      // Switch to checklist tab to show missing items
      handleSelectTab('checklist');
    } finally {
      completeLockRef.current = false;
      setCompleting(false);
    }
  };

  // If no patient selected, render patient picker / search screen
  if (!patientId) {
    return (
      <div className="space-y-6">
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
          <h1 className="text-xl font-black text-slate-900 flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-[#D32F2F] inline-block" />
            <User className="w-5 h-5 text-[#1565C0]" />
            <span>Select Patient for 360° Overview</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Choose a patient from the active PRO queue or search by Name, Mobile, Reg ID, or Patient ID
          </p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const term = searchQuery.trim();
              if (!term) return;
              if (searchResults.length === 1) {
                navigate(`/pro/patients/${searchResults[0].patient_id}`);
              } else if (/^\d+$/.test(term) && searchResults.length === 0) {
                navigate(`/pro/patients/${term}`);
              } else if (searchResults.length > 0) {
                navigate(`/pro/patients/${searchResults[0].patient_id}`);
              }
            }}
            className="mt-4 flex gap-2 max-w-lg"
          >
            <input
              type="text"
              placeholder="Search by Name, Mobile, Reg ID (e.g. REG-00009), or ID..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="flex-1 px-3 py-2 text-xs rounded-xl border border-slate-200 focus:border-[#1565C0] outline-none"
            />
            <button
              type="submit"
              className="px-4 py-2 btn-brand-gradient text-white font-bold text-xs rounded-xl transition cursor-pointer"
            >
              Open Overview
            </button>
          </form>

          {searchQuery.trim() && (
            <div className="mt-4 pt-4 border-t border-slate-100">
              <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-2.5">
                {searching ? 'Searching patients...' : `Matching Patients (${searchResults.length})`}
              </div>
              {!searching && searchResults.length === 0 ? (
                <p className="text-xs text-slate-400">No patients found matching &ldquo;{searchQuery.trim()}&rdquo;.</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {searchResults.map(pt => (
                    <div
                      key={pt.patient_id}
                      onClick={() => navigate(`/pro/patients/${pt.patient_id}`)}
                      className="p-3 rounded-xl border border-slate-200/80 hover:border-[#1565C0] hover:bg-blue-50/20 cursor-pointer transition flex items-center justify-between"
                    >
                      <div>
                        <div className="text-xs font-bold text-slate-900">{pt.patient_name || pt.full_name}</div>
                        <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                          {pt.registration_id || `#${pt.patient_id}`} • {pt.mobile_number || 'No mobile'}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Current Active Queue Patients */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
          <h2 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-4">
            Recent Patients in Queue
          </h2>
          {queuePatients.length === 0 ? (
            <p className="text-xs text-slate-400">No patients currently in queue.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {queuePatients.map(pt => (
                <div
                  key={pt.appointment_id}
                  onClick={() => navigate(`/pro/patients/${pt.patient_id}`)}
                  className="p-3 rounded-xl border border-slate-200/80 hover:border-[#1565C0] hover:bg-blue-50/20 cursor-pointer transition flex items-center justify-between"
                >
                  <div>
                    <div className="text-xs font-bold text-slate-900">{pt.patient_name}</div>
                    <div className="text-[10px] text-slate-400 font-mono">
                      {pt.registration_id} • Dr. {pt.doctor_name || 'Assigned'}
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (loading) {
    return <LoadingSpinner label="Loading Patient 360° Overview..." />;
  }

  if (!overview) {
    return (
      <div className="bg-white p-12 text-center rounded-2xl border border-slate-200">
        <AlertCircle className="w-8 h-8 text-red-500 mx-auto mb-2" />
        <p className="text-sm font-bold text-slate-700">Patient overview not available</p>
        <Link to="/pro/queue" className="mt-3 inline-block text-xs text-[#1565C0] font-bold hover:underline">
          Return to Patient Queue
        </Link>
      </div>
    );
  }

  const { patient, consultation, prescription, financials, crm, treatment_plans, appointment } = overview;
  const currentVisit = overview.current_visit || null;
  const currentVisitTps = currentVisit ? (currentVisit.treatment_plans || []) : (treatment_plans || []);
  const currentVisitRx = currentVisit ? currentVisit.prescription : prescription;
  const isReadyForHandoff = checklist?.ready_for_pro_completion;

  // proBills — plain computed value (not a hook — hooks cannot appear after conditional early returns)
  const proBills = (financials?.bills || []).filter(b => b.bill_type !== 'consultation' && b.status !== 'refunded' && b.status !== 'cancelled');
  const computedTotalPaid = roundMoney(proBills.reduce((sum, b) => sum + parseFloat(b.paid_amount || 0), 0));
  const computedTotalBilled = roundMoney(proBills.reduce((sum, b) => sum + parseFloat(b.final_amount || 0), 0));
  const computedBalanceDue = Math.max(0, safeSubtract(computedTotalBilled, computedTotalPaid));
  const totalOutstandingDue = checklist?.metadata?.balance_due !== undefined
    ? roundMoney(Math.max(computedBalanceDue, Number(checklist.metadata.balance_due) || 0))
    : computedBalanceDue;

  // Build prefilled Create Bill URL strictly scoped to CURRENT visit unbilled items only
  const buildPrefilledCreateBillUrl = (returnTab = 'checklist') => {
    const params = new URLSearchParams();
    params.set('patient_id', patient?.patient_id || patientId);
    const activeApptId = currentVisit?.appointment_id || appointment?.appointment_id;
    if (activeApptId) params.set('appointment_id', activeApptId);
    if (consultation?.doctor_id) params.set('doctor_id', consultation.doctor_id);

    const activeUnbilledPlans = currentVisitTps.filter(tp => tp.billing_status !== 'billed' && !tp.is_billed);
    const candidatePlans = activeUnbilledPlans;
    const visitPkgs = currentVisit?.packages?.length ? currentVisit.packages : (crm?.packages || []);
    const activePkg = visitPkgs.find(
      pk => !pk.already_billed && !pk.invoice_id && (!pk.billing_status || pk.billing_status === 'unbilled') && pk.payment_status === 'unpaid'
    );

    if (activePkg && candidatePlans.length === 0) {
      params.set('bill_type', 'package');
      params.set('package_id', activePkg.package_id);
    } else {
      params.set('bill_type', 'treatment');
    }

    const unbilledRxItems = (currentVisitRx?.items || []).filter(item => !item.is_billed);
    if (currentVisitRx?.prescription_id && unbilledRxItems.length > 0) {
      params.set('prescription_id', currentVisitRx.prescription_id);
      params.set('rx_items', JSON.stringify(unbilledRxItems.map(item => ({
        id: item.id,
        medicine_name: getMedicineName(item),
        quantity: item.quantity ?? 1,
        dosage: item.dosage ?? '',
        frequency: item.frequency ?? '',
        duration_days: item.duration_days ?? ''
      }))));
    }

    if (candidatePlans.length > 0) {
      params.set('tp_items', JSON.stringify(candidatePlans.map(tp => ({
        treatment_id: tp.treatment_id,
        treatment_name: tp.treatment_name,
        treatment_type: tp.treatment_type || 'Treatment',
        doctor_id: tp.doctor_id || consultation?.doctor_id || '',
        duration: tp.duration ?? '',
        duration_unit: tp.duration_unit ?? 'days',
        amount: ''
      }))));
      if (candidatePlans.length === 1) {
        params.set('treatment_name', candidatePlans[0].treatment_name);
        params.set('treatment_type', candidatePlans[0].treatment_type || 'Treatment');
      }
    }

    params.set('returnTo', `/pro/patients/${patient?.patient_id || patientId}?tab=${returnTab}`);
    return `/pro/billing/new?${params.toString()}`;
  };

  // Compute operational stage
  const apptStatus = appointment?.appointment_status || appointment?.status || 'booked';
  const consultStatus = consultation?.consultation_status || 'pending';
  const isDoctorDone = consultStatus === 'completed' || ['doctor_completed', 'pro_pending', 'pro_completed', 'completed'].includes(apptStatus) || !!checklist?.doctor_consultation_completed;
  const isProDone = apptStatus === 'pro_completed' || apptStatus === 'completed';

  // Helper to reliably extract the authoritative medicine name from prescription item
  const getMedicineName = (item) => {
    if (!item) return '';
    if (item.medicine_name) return item.medicine_name;
    if (item.name) return item.name;
    if (item.product_name) return item.product_name;
    if (item.medicine_details?.name) return item.medicine_details.name;
    // Fallback: look up in historical prescriptions where medicine_master was joined
    if (overview?.history?.prescriptions) {
      for (const p of overview.history.prescriptions) {
        const match = (p.items || []).find(pi => pi.id === item.id || (pi.medicine_id === item.medicine_id && pi.medicine_name));
        if (match?.medicine_name) return match.medicine_name;
      }
    }
    return item.medicine_id ? `Medicine #${item.medicine_id}` : 'Medicine';
  };

  const openEnrollPackageModal = () => {
    const rxList = Array.isArray(prescription?.items) ? prescription.items : (Array.isArray(currentVisit?.prescription?.items) ? currentVisit.prescription.items : []);
    const selectedRx = rxList.filter(item => !item.is_billed && (selectedBillingIds.size === 0 || selectedBillingIds.has(`rx-${item.id}`)));
    const seenMedIds = new Set();
    const prefilledMeds = [];
    for (const item of selectedRx) {
      const medId = item.medicine_id;
      if (!medId || seenMedIds.has(medId)) continue;
      seenMedIds.add(medId);
      const edits = billingItemEdits[`rx-${item.id}`] || {};
      prefilledMeds.push({
        medicine_id: medId,
        medicine_name: edits.medicine_name || getMedicineName(item),
        generic_name: item.generic_name || '',
        strength: item.strength || '',
        dosage: edits.dosage ?? item.dosage ?? '1 tab',
        frequency: edits.frequency ?? item.frequency ?? '1 time/day',
        duration_days: edits.duration_days ?? item.duration_days ?? 1,
        quantity: edits.quantity ?? item.quantity ?? 1,
        route: item.route || 'oral',
      });
    }
    setEnrollPkgForm({
      package_name: '',
      package_type: 'monthly',
      from_date: new Date().toISOString().split('T')[0],
      to_date: '',
      package_amount: '',
      discount_amount: '0',
      remarks: '',
    });
    setEnrollPkgMeds(prefilledMeds);
    setEnrollPkgMedToAdd(null);
    setShowEnrollPkgModal(true);
  };

  // One-time initialize billing state when opening the tab for the first time for this patient
  // Does NOT re-run on subsequent tab clicks — preserves user's checkbox selections
  const initBillingReviewOnce = () => {
    if (billingInitialized) return; // already initialized — don't reset user's selections
    const rxItems = (currentVisitRx?.items || []).filter(it => !it.is_billed);
    const tpItems = currentVisitTps.filter(tp => tp.billing_status !== 'billed' && !tp.is_billed);
    const initialSelected = new Set();
    const initialEdits = {};
    rxItems.forEach(item => {
      const key = `rx-${item.id}`;
      initialSelected.add(key);
      initialEdits[key] = {
        medicine_name: getMedicineName(item),
        dosage: item.dosage || '',
        quantity: item.quantity || 1,
        frequency: item.frequency || '',
        duration_days: item.duration_days || '',
      };
    });
    tpItems.forEach(tp => {
      const key = `tp-${tp.treatment_id}`;
      initialSelected.add(key);
      initialEdits[key] = {
        duration: tp.duration || '',
        duration_unit: tp.duration_unit || 'days',
        amount: '',
      };
    });
    setSelectedBillingIds(initialSelected);
    setBillingItemEdits(initialEdits);
    setBillingInitialized(true);
  };

  return (
    <div className="space-y-6">
      {/* Top Patient Demographics Banner */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#1565C0] to-[#0D47A1] text-white font-black text-xl flex items-center justify-center shadow-xs">
              {patient?.full_name?.charAt(0) || 'P'}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg font-black text-slate-900">{patient?.full_name}</h1>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-[#1565C0] border border-blue-200">
                  ID: #{patient?.patient_id}
                </span>
                <span className="font-mono text-xs font-bold text-slate-500">
                  {patient?.registration_id}
                </span>
                {totalOutstandingDue > 0.01 && (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('financials')}
                    className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-red-100 text-red-700 border border-red-200 hover:bg-red-200/70 transition cursor-pointer"
                    title="View Billing & Dues"
                  >
                    Due: {formatCurrency(totalOutstandingDue)}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-500 mt-1 flex-wrap">
                <span>{patient?.age ? `${patient.age} yrs` : 'Age N/A'}</span>
                <span>•</span>
                <span className="capitalize">{patient?.gender || 'Gender N/A'}</span>
                <span>•</span>
                <span>📞 {patient?.mobile_number || 'No phone'}</span>
                <span>•</span>
                <span>📍 {patient?.village || patient?.mandal || 'Location N/A'}</span>
              </div>
            </div>
          </div>

          {/* Quick Action Buttons */}
          <div className="flex items-center gap-2 flex-wrap w-full md:w-auto justify-end">
            {financials?.bills?.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectedInvoiceId(financials.bills[0].bill_id);
                  setShowInvoiceModal(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold text-xs transition border border-slate-200/80 cursor-pointer"
              >
                <Receipt className="w-3.5 h-3.5 text-[#1565C0]" />
                <span>View Invoice</span>
              </button>
            )}
            <button
              type="button"
              onClick={openEnrollPackageModal}
              className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-[#1565C0] rounded-xl font-bold text-xs transition border border-blue-200/60 cursor-pointer"
            >
              Enroll Package &amp; Bill
            </button>
            <button
              onClick={handleCompletePRO}
              disabled={completing}
              className={`flex items-center gap-1.5 px-4 py-1.5 rounded-xl font-bold text-xs shadow-xs transition disabled:opacity-60 cursor-pointer ${
                isReadyForHandoff
                  ? 'btn-brand-gradient text-white shadow-red-500/20'
                  : 'bg-[#1565C0] hover:bg-[#0D47A1] text-white'
              }`}
            >
              <CheckCircle className="w-3.5 h-3.5" />
              <span>{completing ? 'Completing...' : 'Complete PRO Handoff'}</span>
            </button>
          </div>
        </div>

        {/* Operational Workflow Stage Pipeline */}
        <div className="mt-4 pt-3.5 border-t border-slate-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-slate-500 uppercase tracking-wider text-[10px]">Patient Workflow Stage:</span>
            {isProDone ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                <CheckCircle className="w-3 h-3 text-emerald-600" />
                <span>PRO Completed · Released to Pharmacy</span>
              </span>
            ) : isDoctorDone ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-100 text-[#1565C0] border border-blue-200">
                <Clock className="w-3 h-3 text-[#1565C0] animate-pulse" />
                <span>Doctor Completed · Ready for PRO</span>
              </span>
            ) : apptStatus === 'in_consultation' ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                <Stethoscope className="w-3 h-3 text-amber-700" />
                <span>In Consultation with Doctor</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                <User className="w-3 h-3 text-slate-500" />
                <span>Reception Check-in (Fee Paid)</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 text-[11px] font-medium text-slate-400 overflow-x-auto w-full sm:w-auto py-0.5">
            <span className="flex items-center gap-1 text-emerald-700 font-bold whitespace-nowrap">
              <CheckCircle className="w-3 h-3 text-emerald-600" />
              <span>1. Reception</span>
            </span>
            <span>→</span>
            <span className={`flex items-center gap-1 whitespace-nowrap ${isDoctorDone ? 'text-emerald-700 font-bold' : 'text-slate-600'}`}>
              {isDoctorDone ? <CheckCircle className="w-3 h-3 text-emerald-600" /> : <Clock className="w-3 h-3" />}
              <span>2. Doctor</span>
            </span>
            <span>→</span>
            <span className={`flex items-center gap-1 whitespace-nowrap ${isProDone ? 'text-emerald-700 font-bold' : isDoctorDone ? 'text-[#1565C0] font-bold' : 'text-slate-400'}`}>
              {isProDone ? <CheckCircle className="w-3 h-3 text-emerald-600" /> : <Clock className="w-3 h-3 text-[#1565C0]" />}
              <span>3. PRO (Review &amp; Billing)</span>
            </span>
            <span>→</span>
            <span className={`flex items-center gap-1 whitespace-nowrap ${isProDone ? 'text-emerald-700 font-bold' : 'text-slate-400'}`}>
              <span>4. Pharmacy</span>
            </span>
          </div>
        </div>
      </div>

      {/* Prominent Doctor PRO Instructions Alert Banner */}
      {consultation?.pro_required && (
        <div className="p-4 bg-amber-50 border border-amber-300 rounded-2xl flex items-start gap-3 shadow-xs">
          <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <span className="font-black text-amber-900 text-xs uppercase tracking-wide">
                Special Doctor Attention Flagged for PRO
              </span>
              {consultation.pro_priority && (
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                  consultation.pro_priority === 'high' || consultation.pro_priority === 'urgent'
                    ? 'bg-red-100 text-red-800 border border-red-200'
                    : 'bg-amber-100 text-amber-800 border border-amber-200'
                }`}>
                  Priority: {consultation.pro_priority}
                </span>
              )}
            </div>
            <p className="text-xs text-amber-800 mt-1 font-medium">
              {consultation.pro_instructions || consultation.pro_reason || 'Special patient attention needed according to consulting doctor.'}
            </p>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-200 pb-1">
        {[
          { id: 'clinical', label: 'Doctor Clinical Info', icon: Stethoscope },
          {
            id: 'billing_review',
            label: `Prescriptions & Treatments (${(prescription?.items?.length || 0) + (treatment_plans?.length || 0)})`,
            icon: Edit3,
          },
          {
            id: 'financials',
            label: `Billing & Dues (${proBills.filter((b) => safeSubtract(b.final_amount, b.paid_amount) > 0.01).length})`,
            icon: Receipt,
          },
          { id: 'history', label: 'Patient Journey & History', icon: History },
          { id: 'crm', label: 'CRM & Calls', icon: PhoneCall },
          { id: 'checklist', label: 'Completion Checklist', icon: CheckCircle },
        ].map(tab => {
          const Icon = tab.icon;
          const isTabActive = activeTab === tab.id || (tab.id === 'billing_review' && (activeTab === 'prescription' || activeTab === 'packages'));
          return (
            <button
              key={tab.id}
              onClick={() => { handleSelectTab(tab.id); if (tab.id === 'billing_review') initBillingReviewOnce(); }}
              className={`flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl transition cursor-pointer whitespace-nowrap ${
                isTabActive
                  ? 'bg-[#D32F2F] text-white shadow-xs shadow-red-500/20'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB CONTENT 1: Clinical Info */}
      {activeTab === 'clinical' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <Stethoscope className="w-4 h-4 text-emerald-600" />
              <span>Doctor Consultation Details</span>
            </h2>
            <div className="text-xs text-slate-500">
              Assigned Doctor: <strong className="text-slate-800">{consultation?.doctor_name || 'Doctor'}</strong>
            </div>
          </div>

          {!consultation ? (
            <p className="text-xs text-slate-400 py-4 text-center">No consultation record found for this patient.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 bg-slate-50 rounded-xl space-y-1">
                <span className="font-bold text-slate-500 uppercase text-[10px]">Chief Complaint</span>
                <p className="text-slate-900 font-medium">{consultation.chief_complaint || 'Not recorded'}</p>
              </div>

              <div className="p-3.5 bg-slate-50 rounded-xl space-y-1">
                <span className="font-bold text-slate-500 uppercase text-[10px]">Primary Diagnosis</span>
                <p className="text-slate-900 font-bold text-[#1565C0]">
                  {consultation.primary_diagnosis_text || 'None'}
                </p>
                {consultation.secondary_diagnosis_text && (
                  <p className="text-slate-500 text-[11px]">
                    Secondary: {consultation.secondary_diagnosis_text}
                  </p>
                )}
              </div>

              <div className="p-3.5 bg-slate-50 rounded-xl space-y-1">
                <span className="font-bold text-slate-500 uppercase text-[10px]">Symptoms</span>
                <p className="text-slate-800">{consultation.symptoms || 'None recorded'}</p>
              </div>

              <div className="p-3.5 bg-slate-50 rounded-xl space-y-1">
                <span className="font-bold text-slate-500 uppercase text-[10px]">Follow-up Recommendation</span>
                <p className="text-slate-800">
                  {consultation.followup_recommended ? (
                    <span className="font-bold text-emerald-700">
                      Recommended: {consultation.followup_recommended_date ? new Date(consultation.followup_recommended_date).toLocaleDateString() : 'Yes'}
                    </span>
                  ) : (
                    'None'
                  )}
                </p>
                {consultation.followup_instructions && (
                  <p className="text-slate-500 text-[11px]">{consultation.followup_instructions}</p>
                )}
              </div>

              <div className="md:col-span-2 p-3.5 bg-slate-50 rounded-xl space-y-1">
                <span className="font-bold text-slate-500 uppercase text-[10px]">Doctor&apos;s Private Notes</span>
                <p className="text-slate-800 whitespace-pre-line">{consultation.doctor_notes || 'None recorded'}</p>
              </div>

              {consultation.pro_required && (
                <div className="md:col-span-2 p-3.5 bg-amber-50 border border-amber-200 rounded-xl space-y-1">
                  <span className="font-bold text-amber-800 uppercase text-[10px]">Special PRO Instructions from Doctor</span>
                  <p className="text-amber-900 font-medium">{consultation.pro_instructions || consultation.pro_reason || 'Special patient attention needed'}</p>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* MERGED TAB: Prescriptions, Treatment Plans & Packages (Unified Review & Billing) */}
      {['billing_review', 'prescription', 'packages'].includes(activeTab) && (() => {
        const rxItems = currentVisitRx?.items || [];
        const tpItems = currentVisitTps;
        const currentTpIdSet = new Set(tpItems.map(tp => tp.treatment_id));
        const historicalRx = (overview.history?.prescriptions || []).filter(p => !currentVisitRx || p.prescription_id !== currentVisitRx.prescription_id);
        const historicalTp = (treatment_plans || []).filter(tp => !currentTpIdSet.has(tp.treatment_id));
        const totalItems = rxItems.length + tpItems.length;
        const totalSelected = selectedBillingIds.size;
        const anySelected = totalSelected > 0;

        // Unified items collection — normalizes prescriptions and treatment plans into one list
        const unifiedItems = [
          ...rxItems.map(item => {
            const key = `rx-${item.id}`;
            const edits = billingItemEdits[key] || {};
            const displayName = edits.medicine_name || getMedicineName(item);
            return {
              id: key,
              sourceType: 'prescription',
              sourceId: item.id,
              name: displayName,
              badgeLabel: item.covered_by_package
                ? 'Prescription · Covered by Package'
                : item.is_billed
                  ? 'Prescription · Billed'
                  : 'Prescription',
              badgeClass: item.is_billed ? 'bg-slate-100 text-slate-500 border-slate-200' : 'bg-blue-50 text-[#1565C0] border-blue-100',
              isBilled: Boolean(item.is_billed),
              data: item,
            };
          }),
          ...tpItems.map(tp => ({
            id: `tp-${tp.treatment_id}`,
            sourceType: 'treatment_plan',
            sourceId: tp.treatment_id,
            name: tp.treatment_name,
            badgeLabel: (tp.billing_status === 'billed' || tp.is_billed) ? 'Treatment · Billed' : 'Treatment Plan',
            badgeClass: (tp.billing_status === 'billed' || tp.is_billed) ? 'bg-slate-100 text-slate-500 border-slate-200' : 'bg-emerald-50 text-emerald-700 border-emerald-100',
            isBilled: tp.billing_status === 'billed' || Boolean(tp.is_billed),
            data: tp,
          }))
        ];

        // Toggle a single item's selection — NEVER mutates source arrays
        const toggleItem = (key) => {
          const matched = unifiedItems.find(u => u.id === key);
          if (matched?.isBilled) return;
          setSelectedBillingIds(prev => {
            const next = new Set(prev);
            if (next.has(key)) { next.delete(key); } else { next.add(key); }
            return next;
          });
        };

        const selectAll = () => {
          setSelectedBillingIds(new Set(unifiedItems.filter(it => !it.isBilled).map(it => it.id)));
        };

        const selectNone = () => setSelectedBillingIds(new Set());

        // Update edit fields for an item — preserves selection state
        const updateEdit = (key, field, value) => {
          setBillingItemEdits(prev => ({
            ...prev,
            [key]: { ...(prev[key] || {}), [field]: value }
          }));
        };

        const toggleEditPanel = (key) => {
          setEditingItemKey(prev => prev === key ? null : key);
        };

        const handleGenerateBill = () => {
          const selectedRx = rxItems.filter(item => !item.is_billed && selectedBillingIds.has(`rx-${item.id}`));
          const seenMedIds = new Set();
          const prefilledMeds = [];
          for (const item of selectedRx) {
            const medId = item.medicine_id;
            if (!medId || seenMedIds.has(medId)) continue;
            seenMedIds.add(medId);
            const edits = billingItemEdits[`rx-${item.id}`] || {};
            prefilledMeds.push({
              medicine_id: medId,
              medicine_name: edits.medicine_name || getMedicineName(item),
              generic_name: item.generic_name || '',
              strength: item.strength || '',
              dosage: edits.dosage ?? item.dosage ?? '1 tab',
              frequency: edits.frequency ?? item.frequency ?? '1 time/day',
              duration_days: edits.duration_days ?? item.duration_days ?? 1,
              quantity: edits.quantity ?? item.quantity ?? 1,
              route: item.route || 'oral',
            });
          }
          setEnrollPkgForm({
            package_name: '',
            package_type: 'monthly',
            from_date: new Date().toISOString().split('T')[0],
            to_date: '',
            package_amount: '',
            discount_amount: '0',
            remarks: '',
          });
          setEnrollPkgMeds(prefilledMeds);
          setEnrollPkgMedToAdd(null);
          setShowEnrollPkgModal(true);
        };

        return (
          <div className="space-y-6">
            <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs">
              {/* Header: Exactly ONE Generate Bill button */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between p-5 border-b border-slate-100 gap-3">
                <div>
                  <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                    <Edit3 className="w-4 h-4 text-[#D32F2F]" />
                    <span>Prescription &amp; Treatment Plan</span>
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Select doctor-prescribed medicines and treatments to include in billing. Edit details before generating the bill.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  {prescription?.prescription_id && (
                    <Link
                      to={`/pro/prescriptions/${prescription.prescription_id}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-[#1565C0] rounded-xl font-bold text-xs transition border border-blue-200/60"
                      title="Open dedicated prescription editor"
                    >
                      <Pill className="w-3.5 h-3.5 text-[#1565C0]" />
                      <span>Prescription Editor</span>
                      <ExternalLink className="w-3 h-3 text-[#1565C0]" />
                    </Link>
                  )}
                  {totalItems === 0 ? (
                    <button
                      type="button"
                      onClick={handleGenerateBill}
                      className="flex items-center gap-2 px-4 py-2 rounded-xl font-bold text-xs shadow-xs transition cursor-pointer shrink-0 btn-brand-gradient text-white"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Package</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleGenerateBill}
                      disabled={!anySelected}
                      className={`flex items-center gap-2 px-4 py-2 rounded-xl font-bold text-xs shadow-xs transition cursor-pointer shrink-0 ${
                        anySelected ? 'btn-brand-gradient text-white' : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                      }`}
                    >
                      <Receipt className="w-3.5 h-3.5" />
                      <span>Generate Bill with Package →</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Toolbar: count + Select All / Clear */}
              {totalItems > 0 && (
                <div className="flex items-center justify-between px-5 py-2.5 bg-slate-50/60 border-b border-slate-100 text-[11px] font-bold">
                  <span className="text-slate-600">
                    <span className="text-[#1565C0]">{totalSelected}</span>
                    <span className="text-slate-400"> of {totalItems} selected</span>
                  </span>
                  <div className="flex gap-3">
                    <button onClick={selectAll} className="text-[#1565C0] hover:underline cursor-pointer">Select All</button>
                    <span className="text-slate-300">|</span>
                    <button onClick={selectNone} className="text-slate-400 hover:text-slate-700 hover:underline cursor-pointer">Clear</button>
                  </div>
                </div>
              )}

              {/* Unified flat item list — ALL items always visible, selection state controls check only */}
              {totalItems === 0 ? (
                <div className="p-10 text-center space-y-3">
                  <Pill className="w-8 h-8 text-slate-200 mx-auto" />
                  <p className="text-xs text-slate-400 font-medium">No prescription medicines or treatment plans recorded for this patient.</p>
                  <button
                    type="button"
                    onClick={handleGenerateBill}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl font-bold text-xs shadow-xs transition cursor-pointer btn-brand-gradient text-white"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Package</span>
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {unifiedItems.map(item => {
                    const key = item.id;
                    const isSelected = selectedBillingIds.has(key);
                    const isEditing = editingItemKey === key;
                    const edits = billingItemEdits[key] || {};
                    const isRx = item.sourceType === 'prescription';
                    const rxData = isRx ? item.data : null;
                    const tpData = !isRx ? item.data : null;

                    return (
                      <div key={key}>
                        {/* Main row */}
                        <div className={`px-5 py-3.5 flex items-center gap-3 ${item.isBilled ? 'opacity-65 bg-slate-50/50' : ''}`}>
                          {/* Checkbox */}
                          <button
                            onClick={() => toggleItem(key)}
                            disabled={item.isBilled}
                            className={`shrink-0 ${item.isBilled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                            title={item.isBilled ? 'Already billed on an invoice' : isSelected ? 'Uncheck to exclude from bill' : 'Check to include in bill'}
                          >
                            {item.isBilled ? (
                              <CheckCircle className="w-4 h-4 text-emerald-600" />
                            ) : isSelected ? (
                              <CheckSquare className="w-4 h-4 text-[#1565C0]" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-300 hover:text-slate-500" />
                            )}
                          </button>

                          {/* Type badge */}
                          <span className={`shrink-0 px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wide border ${item.badgeClass}`}>
                            {item.badgeLabel}
                          </span>

                          {/* Item details */}
                          <div className="flex-1 min-w-0">
                            <div className="font-bold text-slate-900 text-xs">
                              {item.name}
                            </div>
                            {isRx ? (
                              <div className="text-[11px] text-slate-400 mt-0.5">
                                {edits.dosage || rxData.dosage || '—'} &nbsp;•&nbsp; {edits.frequency || rxData.frequency || '—'} &nbsp;•&nbsp; {edits.duration_days || rxData.duration_days || '—'} days &nbsp;•&nbsp; Qty: {edits.quantity || rxData.quantity || 1}
                              </div>
                            ) : (
                              <div className="text-[11px] text-slate-400 mt-0.5 capitalize">
                                {tpData.treatment_type || 'Treatment'} &nbsp;•&nbsp; {edits.duration || tpData.duration || 'N/A'} {edits.duration_unit || tpData.duration_unit || 'days'}
                                {edits.amount ? ` • ₹${edits.amount}` : ''}
                                {tpData.instructions && (
                                  <span className="block text-slate-500 text-[10px] italic mt-0.5">
                                    Dr. Note: {tpData.instructions}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Edit button — always visible, not conditional on checkbox */}
                          <button
                            onClick={() => toggleEditPanel(key)}
                            className={`shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
                              isEditing
                                ? 'bg-slate-200 border-slate-300 text-slate-700'
                                : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                            }`}
                          >
                            <Edit3 className="w-3 h-3" />
                            {isEditing ? 'Close' : 'Edit'}
                          </button>
                        </div>

                        {/* Inline Edit panel — expands below row, does NOT affect checkbox */}
                        {isEditing && isRx && (
                          <div className="mx-5 mb-3 p-4 bg-blue-50/60 border border-blue-100 rounded-xl">
                            <div className="text-[10px] font-black text-[#1565C0] uppercase tracking-wide mb-3">
                              Edit Prescription Details
                            </div>
                            <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-[11px]">
                              <div className="col-span-2 md:col-span-2">
                                <label className="block text-slate-500 font-medium mb-1">Medicine Name</label>
                                <input
                                  type="text"
                                  value={edits.medicine_name ?? getMedicineName(rxData)}
                                  onChange={e => updateEdit(key, 'medicine_name', e.target.value)}
                                  placeholder="Medicine name"
                                  className="w-full px-2 py-1 border border-slate-200 rounded-lg outline-none focus:border-[#1565C0] text-slate-800 bg-white text-[11px]"
                                />
                              </div>
                              <div>
                                <label className="block text-slate-500 font-medium mb-1">Dosage</label>
                                <input
                                  type="text"
                                  value={edits.dosage ?? rxData.dosage ?? ''}
                                  onChange={e => updateEdit(key, 'dosage', e.target.value)}
                                  placeholder="e.g. 1 tab"
                                  className="w-full px-2 py-1 border border-slate-200 rounded-lg outline-none focus:border-[#1565C0] text-slate-800 bg-white text-[11px]"
                                />
                              </div>
                              <div>
                                <label className="block text-slate-500 font-medium mb-1">Frequency</label>
                                <input
                                  type="text"
                                  value={edits.frequency ?? rxData.frequency ?? ''}
                                  onChange={e => updateEdit(key, 'frequency', e.target.value)}
                                  placeholder="e.g. 3 times/day"
                                  className="w-full px-2 py-1 border border-slate-200 rounded-lg outline-none focus:border-[#1565C0] text-slate-800 bg-white text-[11px]"
                                />
                              </div>
                              <div>
                                <label className="block text-slate-500 font-medium mb-1">Duration (days)</label>
                                <input
                                  type="number" min="1"
                                  value={edits.duration_days ?? rxData.duration_days ?? ''}
                                  onChange={e => updateEdit(key, 'duration_days', e.target.value)}
                                  className="w-full px-2 py-1 border border-slate-200 rounded-lg outline-none focus:border-[#1565C0] text-slate-800 bg-white text-[11px]"
                                />
                              </div>
                              <div className="col-span-2 md:col-span-1">
                                <label className="block text-slate-500 font-medium mb-1">Quantity</label>
                                <input
                                  type="number" min="1"
                                  value={edits.quantity ?? rxData.quantity ?? 1}
                                  onChange={e => updateEdit(key, 'quantity', parseInt(e.target.value) || 1)}
                                  className="w-full px-2 py-1 border border-slate-200 rounded-lg outline-none focus:border-[#1565C0] text-slate-800 bg-white text-[11px]"
                                />
                              </div>
                            </div>
                            <div className="mt-2 text-[10px] text-blue-400">
                              ✓ Changes are saved automatically. Selection state is not affected by editing.
                            </div>
                          </div>
                        )}

                        {/* Inline Edit panel for Treatment Plan */}
                        {isEditing && !isRx && (
                          <div className="mx-5 mb-3 p-4 bg-emerald-50/60 border border-emerald-100 rounded-xl">
                            <div className="text-[10px] font-black text-emerald-700 uppercase tracking-wide mb-3">
                              Edit Treatment Plan Details
                            </div>
                            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-[11px]">
                              <div>
                                <label className="block text-slate-500 font-medium mb-1">Duration</label>
                                <input
                                  type="number" min="1"
                                  value={edits.duration ?? tpData.duration ?? ''}
                                  onChange={e => updateEdit(key, 'duration', e.target.value)}
                                  placeholder="e.g. 7"
                                  className="w-full px-2 py-1 border border-slate-200 rounded-lg outline-none focus:border-emerald-500 text-slate-800 bg-white text-[11px]"
                                />
                              </div>
                              <div>
                                <label className="block text-slate-500 font-medium mb-1">Unit</label>
                                <select
                                  value={edits.duration_unit ?? tpData.duration_unit ?? 'days'}
                                  onChange={e => updateEdit(key, 'duration_unit', e.target.value)}
                                  className="w-full px-2 py-1 border border-slate-200 rounded-lg outline-none focus:border-emerald-500 text-slate-800 bg-white text-[11px]"
                                >
                                  <option value="days">Days</option>
                                  <option value="weeks">Weeks</option>
                                  <option value="months">Months</option>
                                </select>
                              </div>
                              <div>
                                <label className="block text-slate-500 font-medium mb-1">Billing Amount (₹)</label>
                                <input
                                  type="number" min="0" step="1"
                                  value={edits.amount ?? ''}
                                  onChange={e => updateEdit(key, 'amount', e.target.value)}
                                  placeholder="0"
                                  className="w-full px-2 py-1 border border-slate-200 rounded-lg outline-none focus:border-emerald-500 text-slate-800 bg-white text-[11px]"
                                />
                              </div>
                            </div>
                            <div className="mt-2 text-[10px] text-emerald-500">
                              ✓ Changes are saved automatically. Selection state is not affected by editing.
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Footer — status count only, no duplicate button */}
              {totalItems > 0 && (
                <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/40">
                  <span className="text-[11px] text-slate-400">
                    {totalSelected} of {totalItems} current-visit item{totalItems !== 1 ? 's' : ''} selected for billing
                  </span>
                </div>
              )}
            </div>

            {/* Read-only Historical Visits (Prescriptions & Treatments from prior visits stay visible in history) */}
            {(historicalRx.length > 0 || historicalTp.length > 0) && (
              <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-3">
                <h3 className="text-xs font-black text-slate-700 uppercase tracking-wider flex items-center gap-2">
                  <History className="w-4 h-4 text-slate-500" />
                  <span>Previous Visits Prescriptions &amp; Treatment History ({historicalRx.length + historicalTp.length})</span>
                </h3>
                <div className="space-y-2 text-xs">
                  {historicalTp.map(tp => (
                    <div key={`hist-tp-${tp.treatment_id}`} className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-slate-800">{tp.treatment_name}</span>
                        <span className="text-slate-500 ml-2 capitalize">({tp.treatment_type || 'Treatment'} · {tp.visit_date || formatDate(tp.created_at)})</span>
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        tp.billing_status === 'billed' || tp.is_billed ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'
                      }`}>
                        {tp.billing_status === 'billed' || tp.is_billed ? `BILLED${tp.billed_in_bill_number ? ` (#${tp.billed_in_bill_number})` : ''}` : 'UNBILLED'}
                      </span>
                    </div>
                  ))}
                  {historicalRx.map(pr => (
                    <div key={`hist-rx-${pr.prescription_id}`} className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-800">Prescription #{pr.prescription_id} • {pr.doctor_name ? `Dr. ${pr.doctor_name}` : 'Doctor'}</span>
                        <span className="text-[11px] text-slate-400">{formatDate(pr.created_at)}</span>
                      </div>
                      <div className="text-[11px] text-slate-600">
                        {(pr.items || []).map(it => `${it.medicine_name || 'Medicine'} (${it.dosage || '-'})`).join(', ') || 'No medicine items'}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Section: Enrolled CRM Packages (Only shown when patient actually has active packages) */}
            {crm?.packages && crm.packages.length > 0 && (
              <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                      <Package className="w-4 h-4 text-[#1565C0]" />
                      <span>Enrolled Health Packages ({crm.packages.length})</span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Active commercial health package enrolled for this patient.
                    </p>
                  </div>
                  <Link
                    to="/pro/packages"
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 text-[#1565C0] hover:bg-blue-100 rounded-xl text-xs font-bold transition border border-blue-200/60"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Manage Packages</span>
                  </Link>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {crm.packages.map(pkg => (
                    <div key={pkg.package_id} className="p-4 rounded-xl border border-slate-200/80 bg-slate-50/50 space-y-2 text-xs">
                      <div className="flex justify-between items-start">
                        <span className="font-bold text-slate-900">{pkg.package_name}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-[#1565C0] border border-blue-200/60 capitalize">
                          {pkg.status}
                        </span>
                      </div>
                      <div className="text-slate-500 text-[11px]">
                        {pkg.package_type?.toUpperCase()} • {pkg.from_date} to {pkg.to_date}
                      </div>
                      <div className="pt-2 border-t border-slate-200 flex justify-between items-center font-bold">
                        <span className="text-slate-600">Final Amount:</span>
                        <span className="text-[#D32F2F]">{formatCurrency(pkg.final_amount)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* TAB CONTENT 4: Financials & Dues */}
      {activeTab === 'financials' && (
        <div className="space-y-6">
          {/* SECTION 1: PRO Responsibility — Treatment & Package Invoicing */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-[#D32F2F]" />
                  <span>Action Required: Treatment &amp; Procedure Billing</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-[#1565C0] border border-blue-200">
                    PRO Responsibility
                  </span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Generate invoices &amp; record payments for Doctor-prescribed treatments and clinical procedures.
                </p>
              </div>
              <button
                type="button"
                onClick={openEnrollPackageModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 btn-brand-gradient rounded-xl text-xs font-bold text-white transition shadow-xs shrink-0 self-start sm:self-auto cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Enroll Package / Bill</span>
              </button>
            </div>

            {proBills.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200/80 text-xs">
                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Total Billed</span>
                  <span className="font-mono font-black text-slate-900">{formatCurrency(computedTotalBilled)}</span>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Total Paid</span>
                  <span className="font-mono font-black text-emerald-700">{formatCurrency(computedTotalPaid)}</span>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Due Amount</span>
                  <span className={`font-mono font-black ${totalOutstandingDue > 0.01 ? 'text-red-600' : 'text-emerald-700'}`}>
                    {formatCurrency(totalOutstandingDue)}
                  </span>
                </div>
              </div>
            )}

            {/* Unbilled Current-Visit Treatment Plans Notification Callout */}
            {(() => {
              const awaitTps = currentVisitTps.filter(tp => tp.billing_status !== 'billed' && !tp.is_billed);
              if (awaitTps.length === 0) return null;
              return (
                <div className="p-3.5 bg-blue-50/60 border border-blue-200 rounded-xl space-y-2">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className="text-xs font-bold text-[#1565C0] flex items-center gap-1.5">
                      <Stethoscope className="w-3.5 h-3.5" />
                      <span>Current Visit Treatments Awaiting Invoicing ({awaitTps.length})</span>
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {awaitTps.map(tp => {
                      const singleParams = new URLSearchParams();
                      singleParams.set('patient_id', patient.patient_id);
                      if (currentVisit?.appointment_id) singleParams.set('appointment_id', currentVisit.appointment_id);
                      singleParams.set('doctor_id', tp.doctor_id || consultation?.doctor_id || '');
                      singleParams.set('bill_type', 'treatment');
                      singleParams.set('tp_items', JSON.stringify([{
                        treatment_id: tp.treatment_id,
                        treatment_name: tp.treatment_name,
                        treatment_type: tp.treatment_type || 'Treatment',
                        doctor_id: tp.doctor_id || consultation?.doctor_id || '',
                        duration: tp.duration ?? '',
                        duration_unit: tp.duration_unit ?? 'days',
                        amount: ''
                      }]));
                      singleParams.set('treatment_name', tp.treatment_name);
                      singleParams.set('treatment_type', tp.treatment_type || 'Treatment');
                      singleParams.set('returnTo', `/pro/patients/${patient.patient_id}?tab=financials`);
                      return (
                        <div key={tp.treatment_id} className="p-2.5 bg-white rounded-lg border border-blue-100 flex items-center justify-between gap-2 text-xs">
                          <div>
                            <div className="font-bold text-slate-900">{tp.treatment_name}</div>
                            <div className="text-[10px] text-slate-500">Duration: {tp.duration || 'N/A'} {tp.duration_unit || 'days'}</div>
                          </div>
                          <button
                            type="button"
                            onClick={openEnrollPackageModal}
                            className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-[#1565C0] rounded-lg text-[11px] font-bold transition border border-blue-200 shrink-0 cursor-pointer"
                          >
                            + Bill / Package
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* Active PRO Treatment & Package Bills */}
            {(() => {
              if (proBills.length === 0) {
                return (
                  <div className="p-6 text-center bg-slate-50/60 rounded-xl border border-dashed border-slate-200 space-y-1">
                    <Receipt className="w-6 h-6 text-slate-400 mx-auto" />
                    <p className="text-xs font-bold text-slate-700">No Treatment or Package Invoices Created Yet</p>
                    <p className="text-[11px] text-slate-400">
                      Use the &ldquo;New Treatment Bill&rdquo; button above or select a prescribed treatment plan to generate a bill.
                    </p>
                  </div>
                );
              }

              return (
                <div className="border border-slate-100 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50/80 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                      <tr>
                        <th className="py-2.5 px-3">Bill Number</th>
                        <th className="py-2.5 px-3">Category</th>
                        <th className="py-2.5 px-3">Package Name</th>
                        <th className="py-2.5 px-3 text-right">Total</th>
                        <th className="py-2.5 px-3 text-right">Paid</th>
                        <th className="py-2.5 px-3 text-right">Due Balance</th>
                        <th className="py-2.5 px-3 text-center">Status</th>
                        <th className="py-2.5 px-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {proBills.map(b => {
                        const total = parseFloat(b.final_amount || 0);
                        const paid = parseFloat(b.paid_amount || 0);
                        const due = Math.max(0, total - paid);
                        const isPaid = due <= 0 || b.payment_status === 'paid';

                        return (
                          <tr key={b.bill_id} className="hover:bg-slate-50/70 transition">
                            <td className="py-3 px-3 font-mono font-bold text-slate-900">{b.bill_number}</td>
                            <td className="py-3 px-3 capitalize">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700">
                                {b.bill_type}
                              </span>
                            </td>
                            <td className="py-3 px-3 font-semibold text-slate-800">
                              {b.package_name || crm?.packages?.find(p => p.package_id === b.package_id)?.package_name || '—'}
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-bold text-slate-800">{formatCurrency(total)}</td>
                            <td className="py-3 px-3 text-right font-mono font-bold text-emerald-700">{formatCurrency(paid)}</td>
                            <td className="py-3 px-3 text-right font-mono font-bold text-red-600">{formatCurrency(due)}</td>
                            <td className="py-3 px-3 text-center">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                isPaid
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : paid > 0
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-red-100 text-red-800'
                              }`}>
                                {isPaid ? 'PAID' : paid > 0 ? 'PARTIAL' : 'UNPAID'}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedInvoiceId(b.bill_id);
                                    setShowInvoiceModal(true);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold transition cursor-pointer border border-slate-200"
                                  title="View Itemized Invoice"
                                >
                                  <Receipt className="w-3 h-3 text-[#1565C0]" />
                                  <span>Invoice</span>
                                </button>
                                {!isPaid ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPaymentModalBill(b);
                                      setShowPaymentModal(true);
                                    }}
                                    className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold shadow-xs transition cursor-pointer"
                                  >
                                    Collect Payment
                                  </button>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 font-bold px-1.5">
                                    <CheckCircle className="w-3.5 h-3.5" />
                                    <span>Settled</span>
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              );
            })()}
          </div>

          {/* SECTION 2: Historical & Completed Invoices (Receptionist Consultation Fee & Settled Records) */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>Historical &amp; Completed Invoices</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                    Read-Only Reference
                  </span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Settled package/treatment invoices and Reception consultation fee records (read-only reference).
                </p>
              </div>
            </div>

            {(() => {
              const historicalInvoices = (financials?.bills || []).filter(b => {
                if (b.bill_type === 'consultation') return true;
                const total = parseFloat(b.final_amount || 0);
                const paid = parseFloat(b.paid_amount || 0);
                return (total - paid <= 0.01 || b.payment_status === 'paid') && b.status !== 'cancelled' && b.status !== 'refunded';
              });
              if (historicalInvoices.length === 0) {
                return (
                  <p className="text-xs text-slate-400 py-3 text-center">No completed or historical invoices recorded.</p>
                );
              }

              return (
                <div className="border border-slate-100 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50/80 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                      <tr>
                        <th className="py-2.5 px-3">Invoice #</th>
                        <th className="py-2.5 px-3">Category</th>
                        <th className="py-2.5 px-3">Package Name</th>
                        <th className="py-2.5 px-3">Handled By / Date</th>
                        <th className="py-2.5 px-3 text-right">Settled Amount</th>
                        <th className="py-2.5 px-3 text-center">Status</th>
                        <th className="py-2.5 px-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {historicalInvoices.map(b => {
                        const isConsult = b.bill_type === 'consultation';
                        const pkgName = b.package_name || crm?.packages?.find(p => p.package_id === b.package_id)?.package_name;
                        return (
                          <tr key={`hist-${b.bill_id}`} className="bg-slate-50/30 hover:bg-slate-50 transition">
                            <td className="py-3 px-3 font-mono font-bold text-slate-900">{b.bill_number}</td>
                            <td className="py-3 px-3">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                                isConsult
                                  ? 'bg-purple-50 text-purple-700 border-purple-200'
                                  : 'bg-blue-50 text-blue-700 border-blue-200'
                              }`}>
                                {isConsult ? 'Consultation Fee' : b.bill_type}
                              </span>
                            </td>
                            <td className="py-3 px-3 font-semibold text-slate-800">
                              {pkgName || '—'}
                            </td>
                            <td className="py-3 px-3 text-[11px] text-slate-500">
                              <strong className="text-slate-700">{b.created_by_name || (isConsult ? 'Receptionist' : 'PRO')}</strong> ({b.created_by_role || (isConsult ? 'receptionist' : 'pro')})
                              {b.created_at && ` • ${new Date(b.created_at).toLocaleDateString()}`}
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-black text-slate-900">
                              {formatCurrency(b.final_amount)}
                            </td>
                            <td className="py-3 px-3 text-center">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 uppercase">
                                <CheckCircle className="w-3 h-3 text-emerald-600" />
                                <span>
                                  {isConsult
                                    ? (parseFloat(b.final_amount || 0) === 0 ? 'Free Consultation' : 'Paid at Reception')
                                    : 'Paid'}
                                </span>
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedInvoiceId(b.bill_id);
                                    setShowInvoiceModal(true);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold transition cursor-pointer border border-slate-200"
                                >
                                  <Receipt className="w-3 h-3 text-[#1565C0]" />
                                  <span>View Invoice</span>
                                </button>
                                {isConsult && (
                                  <span className="px-2 py-1 bg-slate-100 text-slate-600 rounded-lg text-[10px] font-semibold border border-slate-200/80">
                                    Read-Only
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              );
            })()}

            {/* SECTION 3: Payment Receipts History */}
            <div className="pt-4 border-t border-slate-100 space-y-3">
              <h3 className="text-xs font-bold text-slate-800 flex items-center gap-2">
                <CreditCard className="w-3.5 h-3.5 text-emerald-600" />
                <span>Payment Receipts History ({financials?.payments?.length || 0})</span>
              </h3>
              {(!financials?.payments || financials.payments.length === 0) ? (
                <p className="text-xs text-slate-400 py-3 text-center bg-slate-50/50 rounded-xl">No payment receipts recorded yet.</p>
              ) : (
                <div className="border border-slate-100 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50/80 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
                      <tr>
                        <th className="py-2.5 px-3">Receipt #</th>
                        <th className="py-2.5 px-3">Date</th>
                        <th className="py-2.5 px-3">Method</th>
                        <th className="py-2.5 px-3 text-right">Amount</th>
                        <th className="py-2.5 px-3 text-center">Status</th>
                        <th className="py-2.5 px-3 text-right">Receipt</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {financials.payments.map(p => {
                        const paid = parseFloat(p.amount || 0);
                        const refunded = parseFloat(p.refunded_amount || 0);
                        const isFullyRefunded = refunded >= paid || p.status === 'refunded';
                        const isPartiallyRefunded = refunded > 0 && refunded < paid;

                        return (
                          <tr key={p.payment_id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-3 font-mono font-bold text-slate-900">REC-{p.payment_id}</td>
                            <td className="py-2.5 px-3 text-slate-500">
                              {p.payment_date ? new Date(p.payment_date).toLocaleDateString() : '—'}
                            </td>
                            <td className="py-2.5 px-3 capitalize">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700">
                                {p.payment_method?.replace('_', ' ')}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700">
                              {formatCurrency(p.amount)}
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              {isFullyRefunded ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700">Refunded</span>
                              ) : isPartiallyRefunded ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">Partially Refunded ({formatCurrency(refunded)})</span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">Success</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {p.bill_id && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedInvoiceId(p.bill_id);
                                    setSelectedReceiptPaymentId(p.payment_id);
                                    setShowInvoiceModal(true);
                                  }}
                                  className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-[#1565C0] border border-blue-200 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition cursor-pointer"
                                >
                                  <Receipt className="w-3 h-3" />
                                  <span>Receipt</span>
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* SECTION 4: Refunds & Credit Vouchers */}
            {financials?.refunds && financials.refunds.length > 0 && (
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <h3 className="text-xs font-bold text-slate-800 flex items-center gap-2">
                  <RotateCcw className="w-3.5 h-3.5 text-red-600" />
                  <span>Processed Refunds &amp; Credit Vouchers ({financials.refunds.length})</span>
                </h3>
                <div className="border border-slate-100 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50/80 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase">
                      <tr>
                        <th className="py-2.5 px-3">Refund #</th>
                        <th className="py-2.5 px-3">Date</th>
                        <th className="py-2.5 px-3">Receipt</th>
                        <th className="py-2.5 px-3">Method</th>
                        <th className="py-2.5 px-3 text-right">Refund Amount</th>
                        <th className="py-2.5 px-3">Reason</th>
                        <th className="py-2.5 px-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {financials.refunds.map(r => (
                        <tr key={r.refund_id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-3 font-mono font-bold text-red-700">{r.refund_number}</td>
                          <td className="py-2.5 px-3 text-slate-500">
                            {r.created_at ? new Date(r.created_at).toLocaleDateString() : '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-700">REC-{r.payment_id}</td>
                          <td className="py-2.5 px-3">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-700">
                              {r.refund_method?.replace('_', ' ')}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold text-red-600">
                            {formatCurrency(r.amount)}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 max-w-xs truncate">{r.reason}</td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRefundId(r.refund_id);
                                setShowRefundSlipModal(true);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition border border-slate-200 cursor-pointer"
                            >
                              <Printer className="w-3 h-3 text-blue-700" />
                              <span>Slip</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB CONTENT 5: Patient Journey & Complete History */}
      {activeTab === 'history' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-6">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <History className="w-4 h-4 text-[#1565C0]" />
                <span>Patient Journey &amp; Operational History</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Complete longitudinal timeline of appointments, doctor consultations, prescriptions, and pharmacy status.
              </p>
            </div>
          </div>

          {/* Complete Summary & Dated History (matching Receptionist Complete History) */}
          {(() => {
            const histConsults = overview?.history?.consultations || [];
            const histAppts = overview?.history?.appointments || [];
            const histPackages = overview?.history?.packages || crm?.packages || [];
            const histPayments = (financials?.payments || []).filter(p => p.status === 'success');
            const totalAllPaid = roundMoney(histPayments.reduce((s, p) => s + parseFloat(p.amount || 0), 0)) || computedTotalPaid;

            return (
              <div className="space-y-4">
                {/* 4 Summary Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3.5 rounded-2xl bg-blue-50/70 border border-blue-200/80">
                    <span className="text-[10px] font-bold uppercase text-blue-700 block">Total Consultations</span>
                    <span className="text-xl font-black text-blue-950 font-mono mt-0.5 block">
                      {histConsults.length || histAppts.length}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-indigo-50/70 border border-indigo-200/80">
                    <span className="text-[10px] font-bold uppercase text-indigo-700 block">Enrolled Packages</span>
                    <span className="text-xl font-black text-indigo-950 font-mono mt-0.5 block">
                      {histPackages.length}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200/80">
                    <span className="text-[10px] font-bold uppercase text-emerald-700 block">Total Paid</span>
                    <span className="text-xl font-black text-emerald-900 font-mono mt-0.5 block">
                      {formatCurrency(totalAllPaid)}
                    </span>
                  </div>
                  <div className={`p-3.5 rounded-2xl border ${totalOutstandingDue > 0.01 ? 'bg-red-50/80 border-red-200' : 'bg-slate-50 border-slate-200'}`}>
                    <span className={`text-[10px] font-bold uppercase block ${totalOutstandingDue > 0.01 ? 'text-red-700' : 'text-slate-500'}`}>Total Due</span>
                    <span className={`text-xl font-black font-mono mt-0.5 block ${totalOutstandingDue > 0.01 ? 'text-red-700' : 'text-slate-800'}`}>
                      {formatCurrency(totalOutstandingDue)}
                    </span>
                  </div>
                </div>

                {/* Enrolled Packages & Renewal Dates */}
                <div className="border border-slate-200/80 rounded-2xl p-4 space-y-2.5">
                  <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider">
                    Enrolled Packages &amp; Renewal Dates ({histPackages.length})
                  </h3>
                  {histPackages.length === 0 ? (
                    <p className="text-xs text-slate-400">No packages enrolled yet.</p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                      {histPackages.map(pkg => (
                        <div key={pkg.package_id} className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 flex items-center justify-between gap-2">
                          <div>
                            <div className="font-bold text-slate-900">{pkg.package_name}</div>
                            <div className="text-[10px] text-slate-500 mt-0.5">
                              Start: <span className="font-mono">{pkg.from_date ? String(pkg.from_date).slice(0, 10) : '—'}</span>
                              {' • '}
                              <span className="text-indigo-700 font-bold">
                                Renewal: <span className="font-mono">{pkg.to_date ? String(pkg.to_date).slice(0, 10) : '—'}</span>
                              </span>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-mono font-bold text-slate-900">{formatCurrency(pkg.final_amount)}</div>
                            <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold capitalize mt-0.5 ${
                              pkg.status === 'active'
                                ? 'bg-emerald-100 text-emerald-700'
                                : pkg.status === 'expired'
                                ? 'bg-amber-100 text-amber-700'
                                : 'bg-slate-200 text-slate-700'
                            }`}>
                              {pkg.status}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Doctor Consultations & Payments History */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="border border-slate-200/80 rounded-2xl p-4 space-y-2.5">
                    <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider">
                      Doctor Consultations ({histConsults.length || histAppts.length})
                    </h3>
                    {(histConsults.length > 0 ? histConsults : histAppts).length === 0 ? (
                      <p className="text-xs text-slate-400">No consultations recorded.</p>
                    ) : (
                      <div className="space-y-2 max-h-56 overflow-y-auto">
                        {(histConsults.length > 0 ? histConsults : histAppts).map((item, idx) => {
                          const dt = item.consultation_date || item.appointment_date || item.created_at;
                          return (
                            <div key={item.consultation_id || item.appointment_id || idx} className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2">
                              <div>
                                <div className="font-bold text-slate-900">
                                  {item.doctor_name ? `Dr. ${item.doctor_name}` : 'Doctor Consultation'}
                                </div>
                                <div className="text-[10px] text-slate-500">
                                  {dt ? new Date(dt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                                  {item.chief_complaint ? ` • ${item.chief_complaint}` : ''}
                                </div>
                              </div>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 capitalize shrink-0">
                                {item.consultation_status || item.status || 'completed'}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="border border-slate-200/80 rounded-2xl p-4 space-y-2.5">
                    <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider">
                      Payments History ({histPayments.length})
                    </h3>
                    {histPayments.length === 0 ? (
                      <p className="text-xs text-slate-400">No payments recorded yet.</p>
                    ) : (
                      <div className="space-y-2 max-h-56 overflow-y-auto">
                        {histPayments.map(p => (
                          <div key={p.payment_id} className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2">
                            <div>
                              <div className="font-mono font-bold text-slate-900">
                                REC-{p.payment_id} • {p.bill_number || `Bill #${p.bill_id}`}
                              </div>
                              <div className="text-[10px] text-slate-500 uppercase">
                                {p.payment_date ? new Date(p.payment_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                                {' • '}
                                {p.payment_method?.replace('_', ' ')}
                              </div>
                            </div>
                            <span className="font-mono font-black text-emerald-700 shrink-0">
                              {formatCurrency(p.amount)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Stepper Pipeline */}
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/70">
            <h3 className="text-xs font-bold text-slate-700 mb-3 uppercase tracking-wider">
              Cross-Department Care Pipeline
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-2.5 rounded-xl bg-white border border-emerald-200 text-emerald-900 shadow-2xs">
                <div className="flex items-center gap-1.5 font-bold text-[11px] text-emerald-700">
                  <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                  <span>1. Reception</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-1 font-medium">
                  Registration &amp; consultation fee paid
                </div>
              </div>

              <div className={`p-2.5 rounded-xl bg-white border shadow-2xs ${
                isDoctorDone ? 'border-emerald-200 text-emerald-900' : 'border-amber-200 text-amber-900'
              }`}>
                <div className={`flex items-center gap-1.5 font-bold text-[11px] ${
                  isDoctorDone ? 'text-emerald-700' : 'text-amber-700'
                }`}>
                  {isDoctorDone ? <CheckCircle className="w-3.5 h-3.5 text-emerald-600" /> : <Clock className="w-3.5 h-3.5" />}
                  <span>2. Doctor Consultation</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-1 font-medium">
                  {consultation?.doctor_name ? `Dr. ${consultation.doctor_name}` : 'Clinical Consultation'}
                </div>
              </div>

              <div className={`p-2.5 rounded-xl bg-white border shadow-2xs ${
                financials?.bills?.some(b => b.bill_type !== 'consultation')
                  ? 'border-emerald-200 text-emerald-900'
                  : 'border-blue-200 text-blue-900'
              }`}>
                <div className="flex items-center gap-1.5 font-bold text-[11px] text-[#1565C0]">
                  {financials?.bills?.some(b => b.bill_type !== 'consultation') ? (
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Receipt className="w-3.5 h-3.5" />
                  )}
                  <span>3. PRO Billing &amp; Dues</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-1 font-medium">
                  Treatment / package invoicing
                </div>
              </div>

              <div className={`p-2.5 rounded-xl bg-white border shadow-2xs ${
                isProDone ? 'border-emerald-200 text-emerald-900' : 'border-slate-200 text-slate-600'
              }`}>
                <div className={`flex items-center gap-1.5 font-bold text-[11px] ${
                  isProDone ? 'text-emerald-700' : 'text-slate-500'
                }`}>
                  {isProDone ? <CheckCircle className="w-3.5 h-3.5 text-emerald-600" /> : <Pill className="w-3.5 h-3.5" />}
                  <span>4. Pharmacy Dispensing</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-1 font-medium">
                  {isProDone ? 'Unlocked for Dispensing' : 'Awaiting PRO release'}
                </div>
              </div>
            </div>
          </div>

          {/* Past Consultations History */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
              <Stethoscope className="w-3.5 h-3.5 text-emerald-600" />
              <span>Doctor Consultations History ({overview?.history?.consultations?.length || 0})</span>
            </h3>
            {(!overview?.history?.consultations || overview.history.consultations.length === 0) ? (
              <p className="text-xs text-slate-400 py-3 text-center bg-slate-50 rounded-xl">No past consultations on record.</p>
            ) : (
              <div className="border border-slate-100 rounded-xl overflow-hidden divide-y divide-slate-100 text-xs">
                {overview.history.consultations.map(c => (
                  <div key={c.consultation_id} className="p-3.5 hover:bg-slate-50/60 transition flex flex-col sm:flex-row justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <strong className="text-slate-900">Dr. {c.doctor_name || 'Consultant'}</strong>
                        {c.created_at && (
                          <span className="text-[11px] text-slate-500">
                            • {new Date(c.created_at).toLocaleDateString()} {new Date(c.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        )}
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 capitalize">
                          {c.status || 'completed'}
                        </span>
                      </div>
                      <div className="text-slate-600 text-[11px]">
                        <strong>Complaint:</strong> {c.chief_complaint || 'None recorded'}
                      </div>
                      <div className="text-[#1565C0] font-bold text-[11px]">
                        <strong>Diagnosis:</strong> {c.primary_diagnosis_text || 'None'}
                      </div>
                    </div>
                    {c.followup_recommended && (
                      <div className="text-right text-[11px] text-emerald-700 font-semibold shrink-0">
                        Follow-up: {c.followup_recommended_date ? new Date(c.followup_recommended_date).toLocaleDateString() : 'Yes'}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Past Prescriptions History */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
              <Pill className="w-3.5 h-3.5 text-[#1565C0]" />
              <span>Prescription Records ({overview?.history?.prescriptions?.length || 0})</span>
            </h3>
            {(!overview?.history?.prescriptions || overview.history.prescriptions.length === 0) ? (
              <p className="text-xs text-slate-400 py-3 text-center bg-slate-50 rounded-xl">No past prescriptions on record.</p>
            ) : (
              <div className="border border-slate-100 rounded-xl overflow-hidden divide-y divide-slate-100 text-xs">
                {overview.history.prescriptions.map(rx => (
                  <div key={rx.prescription_id} className="p-3.5 hover:bg-slate-50/60 transition space-y-2">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-slate-900">Rx #{rx.prescription_id}</span>
                        {rx.created_at && (
                          <span className="text-[11px] text-slate-500">
                            • {new Date(rx.created_at).toLocaleDateString()}
                          </span>
                        )}
                        {rx.doctor_name && (
                          <span className="text-[11px] text-slate-600 font-medium">
                            by Dr. {rx.doctor_name}
                          </span>
                        )}
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        rx.pharmacy_status === 'dispensed'
                          ? 'bg-emerald-100 text-emerald-800'
                          : rx.pharmacy_status === 'partial'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-blue-100 text-[#1565C0]'
                      }`}>
                        Pharmacy: {rx.pharmacy_status || 'Pending'}
                      </span>
                    </div>

                    {rx.items && rx.items.length > 0 && (
                      <div className="bg-slate-50 rounded-lg p-2 space-y-1">
                        {rx.items.map(it => (
                          <div key={it.id} className="flex items-center justify-between text-[11px] text-slate-700">
                            <span>
                              <strong>{getMedicineName(it)}</strong> — {it.dosage || '1 tab'}, {it.frequency || '1/day'}, {it.duration_days || 5} days
                            </span>
                            <span className="font-mono text-slate-500">
                              Qty: {it.quantity || 1} {it.dispense_status ? `(${it.dispense_status})` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Past Appointments */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-purple-600" />
              <span>Appointments Log ({overview?.history?.appointments?.length || 0})</span>
            </h3>
            {(!overview?.history?.appointments || overview.history.appointments.length === 0) ? (
              <p className="text-xs text-slate-400 py-3 text-center bg-slate-50 rounded-xl">No appointments on record.</p>
            ) : (
              <div className="border border-slate-100 rounded-xl overflow-hidden divide-y divide-slate-100 text-xs">
                {overview.history.appointments.map(a => (
                  <div key={a.appointment_id} className="p-3 flex items-center justify-between flex-wrap gap-2 hover:bg-slate-50/60 transition">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-slate-900">Appt #{a.appointment_id}</span>
                      <span className="text-[11px] text-slate-500">
                        {a.appointment_date ? new Date(a.appointment_date).toLocaleDateString() : ''} {a.appointment_time || ''}
                      </span>
                      {a.doctor_name && (
                        <span className="text-[11px] text-slate-700 font-medium">
                          with Dr. {a.doctor_name}
                        </span>
                      )}
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 capitalize">
                      {a.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB CONTENT 6: CRM & Calls */}
      {activeTab === 'crm' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <PhoneCall className="w-4 h-4 text-blue-600" />
              <span>CRM History & Follow-ups</span>
            </h2>
            <Link
              to={`/pro/crm/calls?patient_id=${patient.patient_id}`}
              className="text-xs text-blue-600 font-bold hover:underline"
            >
              Log Call Outcome
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="border border-slate-100 rounded-xl p-3 space-y-2">
              <span className="font-bold text-slate-700 block">Calls History ({crm?.calls?.length || 0})</span>
              {crm?.calls?.length === 0 ? (
                <p className="text-slate-400 text-[11px]">No call records.</p>
              ) : (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {crm.calls.map(c => {
                    const callDt = c.call_date || c.created_at;
                    return (
                      <div key={c.call_id} className="p-2 bg-slate-50 rounded-lg text-[11px]">
                        <div className="flex justify-between font-bold">
                          <span className="capitalize">{c.interaction_type} • {c.call_purpose?.replace('_', ' ')}</span>
                          <span className="text-blue-700 capitalize">{c.call_status?.replace('_', ' ')}</span>
                        </div>
                        {callDt && (
                          <div className="text-[10px] text-slate-400 font-medium mt-0.5">
                            {new Date(callDt).toLocaleString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                              hour12: true,
                            })}
                          </div>
                        )}
                        {c.remarks && <p className="text-slate-500 mt-0.5">{c.remarks}</p>}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="border border-slate-100 rounded-xl p-3 space-y-2">
              <span className="font-bold text-slate-700 block">Follow-up Tasks ({crm?.followups?.length || 0})</span>
              {crm?.followups?.length === 0 ? (
                <p className="text-slate-400 text-[11px]">No follow-up tasks.</p>
              ) : (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {crm.followups.map(f => (
                    <div key={f.id} className="p-2 bg-slate-50 rounded-lg text-[11px] flex justify-between">
                      <div>
                        <span className="font-bold capitalize">{f.category}</span>
                        <div className="text-slate-400 text-[10px]">Due: {f.due_date}</div>
                      </div>
                      <span className="font-bold text-amber-700 uppercase text-[10px]">{f.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT 7: Checklist & Handoff */}
      {activeTab === 'checklist' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <CheckCircle className="w-4 h-4 text-emerald-600" />
                <span>PRO Patient Completion Checklist</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                All mandatory checklist gates must be verified before releasing the patient to Pharmacy
              </p>
            </div>
            <button
              onClick={handleCompletePRO}
              disabled={completing}
              className={`px-4 py-2 rounded-xl text-xs font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-60 ${
                isReadyForHandoff ? 'btn-brand-gradient' : 'bg-[#1565C0] hover:bg-[#0D47A1]'
              }`}
            >
              {completing ? 'Releasing...' : 'Complete PRO & Release to Pharmacy'}
            </button>
          </div>

          <div className="space-y-2.5 text-xs">
            {(() => {
              const latestBill = proBills?.[0] || null;
              const billingDone = Boolean(checklist?.checklist?.billing_completed);
              const metaPaid = checklist?.metadata?.total_paid ?? checklist?.metadata?.payment_amount;
              const metaDue = checklist?.metadata?.balance_due ?? checklist?.metadata?.due_amount;
              const resolvedPaid = roundMoney(metaPaid !== undefined ? Number(metaPaid) : computedTotalPaid);
              const resolvedDue = Math.max(0, roundMoney(metaDue !== undefined ? Number(metaDue) : computedBalanceDue));

              const paymentSubtext = (() => {
                if (!checklist?.checklist?.payment_or_due_recorded) {
                  return billingDone
                    ? 'Click to record payment or outstanding due'
                    : 'Generate invoice first, then record payment or due';
                }
                if (resolvedDue <= 0.01) {
                  return resolvedPaid > 0 ? `Fully Paid · ${formatCurrency(resolvedPaid)}` : 'Fully Paid';
                }
                if (resolvedPaid > 0) {
                  return `Paid: ${formatCurrency(resolvedPaid)} | Due: ${formatCurrency(resolvedDue)}`;
                }
                return `Outstanding Due Recorded: ${formatCurrency(resolvedDue)}`;
              })();

              const handlePendingInvoiceClick = () => {
                openEnrollPackageModal();
              };

              const handlePendingPaymentClick = () => {
                if (!billingDone && proBills.length === 0) {
                  showToast('Generate the treatment/package invoice first', 'warning');
                  openEnrollPackageModal();
                  return;
                }
                const targetBill = proBills.find(b => safeSubtract(b.final_amount, b.paid_amount) > 0.01) || latestBill;
                const billIdToPay = targetBill?.bill_id || checklist?.metadata?.bill_id;
                if (!billIdToPay) {
                  showToast('Generate the treatment/package invoice first', 'warning');
                  openEnrollPackageModal();
                  return;
                }
                setPaymentModalBill(targetBill || { bill_id: billIdToPay });
                setShowPaymentModal(true);
              };

              const rows = [
                {
                  key: 'doctor_consultation_completed',
                  label: 'Doctor Consultation Completed',
                  subtitle: checklist?.metadata?.doctor_name
                    ? `Consulting: Dr. ${checklist.metadata.doctor_name}`
                    : consultation?.doctor_name
                    ? `Consulting: Dr. ${consultation.doctor_name}`
                    : 'Assigned Consulting Doctor'
                },
                {
                  key: 'diagnosis_reviewed',
                  label: 'Clinical Diagnosis Reviewed',
                  subtitle: (checklist?.metadata?.primary_diagnosis || checklist?.metadata?.diagnosis)
                    ? `Diagnosis: ${checklist.metadata.primary_diagnosis || checklist.metadata.diagnosis}`
                    : consultation?.primary_diagnosis_text
                    ? `Diagnosis: ${consultation.primary_diagnosis_text}`
                    : 'Clinical diagnosis confirmed'
                },
                {
                  key: 'prescription_reviewed',
                  label: 'Prescription Item Details Reviewed',
                  subtitle: checklist?.metadata?.prescription_id
                    ? `Prescription #${checklist.metadata.prescription_id} (${checklist.metadata.prescription_items_count || 0} items)`
                    : prescription?.prescription_id
                    ? `Prescription #${prescription.prescription_id} (${prescription.items?.length || 0} items)`
                    : 'Prescription item review'
                },
                {
                  key: 'treatment_package_confirmed',
                  label: 'Treatment Plan Details Confirmed',
                  subtitle: (crm?.packages?.length || 0) > 0
                    ? `${(checklist?.metadata?.treatment_plans_count || treatment_plans?.length || 0)} Treatment Plan(s) / ${crm.packages.length} Package(s)`
                    : `${(checklist?.metadata?.treatment_plans_count || treatment_plans?.length || 0)} Prescribed Treatment Plan(s)`
                },
                {
                  key: 'billing_completed',
                  label: 'Treatment / Package Invoice Generated',
                  subtitle: checklist?.metadata?.bill_number
                    ? `Invoice #${checklist.metadata.bill_number} · Total: ${formatCurrency(checklist.metadata.bill_final_amount)}`
                    : latestBill?.bill_number
                    ? `Invoice #${latestBill.bill_number} · Total: ${formatCurrency(latestBill.final_amount)}`
                    : 'No treatment / package invoice generated yet',
                  pendingActionLabel: 'Generate Invoice',
                  onPendingClick: handlePendingInvoiceClick,
                  onCompletedClick: (latestBill?.bill_id || checklist?.metadata?.bill_id)
                    ? () => {
                        setSelectedInvoiceId(latestBill?.bill_id || checklist?.metadata?.bill_id);
                        setSelectedReceiptPaymentId(null);
                        setShowInvoiceModal(true);
                      }
                    : null
                },
                {
                  key: 'payment_or_due_recorded',
                  label: 'Payment or Outstanding Due Recorded',
                  subtitle: paymentSubtext,
                  pendingActionLabel: 'Record Payment',
                  onPendingClick: handlePendingPaymentClick
                }
              ];

              return rows.map(item => {
                const ok = Boolean(checklist?.checklist?.[item.key]);
                const isInteractivePending = !ok && typeof item.onPendingClick === 'function';
                const isInteractiveCompleted = ok && typeof item.onCompletedClick === 'function';
                const isInteractive = isInteractivePending || isInteractiveCompleted;
                const onRowActivate = isInteractivePending
                  ? item.onPendingClick
                  : isInteractiveCompleted
                  ? item.onCompletedClick
                  : undefined;

                return (
                  <div
                    key={item.key}
                    role={isInteractive ? 'button' : undefined}
                    tabIndex={isInteractive ? 0 : undefined}
                    onClick={onRowActivate}
                    onKeyDown={isInteractive ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onRowActivate();
                      }
                    } : undefined}
                    className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 transition ${
                      ok
                        ? `bg-emerald-50/60 border-emerald-200 text-emerald-900 ${
                            isInteractiveCompleted ? 'cursor-pointer hover:bg-emerald-100/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600' : ''
                          }`
                        : `bg-amber-50/60 border-amber-200 text-amber-900 ${
                            isInteractivePending ? 'cursor-pointer hover:bg-amber-100/80 hover:border-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1565C0]' : ''
                          }`
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {ok ? (
                        <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900">{item.label}</div>
                        <div className={`text-[11px] mt-0.5 ${ok ? 'text-emerald-700' : 'text-amber-700'}`}>
                          {item.subtitle}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {isInteractivePending && item.pendingActionLabel && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#1565C0]">
                          <span>{item.pendingActionLabel}</span>
                          <ArrowRight className="w-3 h-3" />
                        </span>
                      )}
                      <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full shrink-0 ${
                        ok ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-amber-100 text-amber-800 border border-amber-300'
                      }`}>
                        {ok ? 'COMPLETED' : 'PENDING'}
                      </span>
                    </div>
                  </div>
                );
              });
            })()}
          </div>
        </div>
      )}

      {/* Global Invoice / Receipt Modal */}
      <PROInvoiceModal
        billId={selectedInvoiceId}
        paymentId={selectedReceiptPaymentId}
        isOpen={showInvoiceModal}
        onClose={() => {
          setShowInvoiceModal(false);
          setSelectedInvoiceId(null);
          setSelectedReceiptPaymentId(null);
        }}
      />

      {/* Inline Payment Modal — no page navigation */}
      {showPaymentModal && paymentModalBill && (
        <PROPaymentModal
          isOpen={showPaymentModal}
          bill={paymentModalBill}
          billId={paymentModalBill.bill_id}
          onPaymentRecorded={() => {
            setShowPaymentModal(false);
            setPaymentModalBill(null);
            showToast('Payment recorded successfully!', 'success');
            // Refresh Patient 360 so financials tab shows updated status
            if (patientId) loadOverview(patientId);
          }}
          onClose={() => {
            setShowPaymentModal(false);
            setPaymentModalBill(null);
          }}
        />
      )}

      {/* Inline Enroll Patient in Package Modal (inside Patient 360° Overview) */}
      {showEnrollPkgModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50 shrink-0">
              <div className="flex items-center gap-2">
                <Package className="w-5 h-5 text-[#1565C0]" />
                <div>
                  <h3 className="text-base font-extrabold text-slate-900">Enroll Patient in Package</h3>
                  <p className="text-xs text-slate-500">
                    Patient: <span className="font-bold text-slate-700">{patient.full_name}</span> • {patient.registration_id || `#${patient.patient_id}`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowEnrollPkgModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleEnrollPackageSubmit} className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Package Name *</label>
                <input
                  type="text"
                  required
                  value={enrollPkgForm.package_name}
                  onChange={(e) => setEnrollPkgForm((prev) => ({ ...prev, package_name: e.target.value }))}
                  placeholder="e.g. Annual Homeopathy Care Plan"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Package Type *</label>
                  <select
                    value={enrollPkgForm.package_type}
                    onChange={(e) => setEnrollPkgForm((prev) => ({ ...prev, package_type: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="monthly">Monthly (30 Days)</option>
                    <option value="quarterly">Quarterly (90 Days)</option>
                    <option value="half_yearly">Half-Yearly (180 Days)</option>
                    <option value="yearly">Yearly (365 Days)</option>
                    <option value="custom">Custom Duration</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">From Date *</label>
                  <input
                    type="date"
                    required
                    value={enrollPkgForm.from_date}
                    onChange={(e) => setEnrollPkgForm((prev) => ({ ...prev, from_date: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              {enrollPkgForm.package_type === 'custom' && (
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">To Date *</label>
                  <input
                    type="date"
                    required
                    value={enrollPkgForm.to_date}
                    onChange={(e) => setEnrollPkgForm((prev) => ({ ...prev, to_date: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Package Amount (₹) *</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={enrollPkgForm.package_amount}
                    onChange={(e) => setEnrollPkgForm((prev) => ({ ...prev, package_amount: e.target.value }))}
                    placeholder="e.g. 15000"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Discount Amount (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={enrollPkgForm.discount_amount}
                    onChange={(e) => setEnrollPkgForm((prev) => ({ ...prev, discount_amount: e.target.value }))}
                    placeholder="0"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none font-mono"
                  />
                </div>
              </div>

              {/* Doctor's Prescribed Medicines Quick-Attach */}
              {(prescription?.items?.length > 0 || history?.prescriptions?.length > 0) && (
                <div className="p-3 bg-blue-50/60 border border-blue-200 rounded-xl space-y-2">
                  <div className="text-[11px] font-extrabold text-blue-900 flex items-center gap-1.5">
                    <Pill className="w-3.5 h-3.5 text-blue-600" />
                    <span>Doctor&apos;s Prescribed Medicines (Click to Attach / Update)</span>
                  </div>
                  {prescription?.items?.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {prescription.items.map((item, idx) => (
                        <button
                          key={`cur-${idx}`}
                          type="button"
                          onClick={() => handleEnrollAttachDoctorMed(item)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-blue-100 text-blue-800 border border-blue-200 text-[11px] font-semibold cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>{item.medicine_name || getMedicineName(item)} ({item.quantity || 1} qty • {item.duration_days || 1}d)</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Prescription Medicine Selector */}
              <div className="space-y-2 pt-2 border-t border-slate-100">
                <label className="block text-[11px] font-bold text-slate-700 uppercase">
                  Prescription <span className="text-slate-400 font-normal lowercase">(editable)</span>
                </label>
                <div className="flex items-center gap-2">
                  <div className="flex-1">
                    <MedicineSelector
                      selectedMedicine={enrollPkgMedToAdd}
                      onSelectMedicine={(med) => setEnrollPkgMedToAdd(med)}
                      onClear={() => setEnrollPkgMedToAdd(null)}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleEnrollAddSelectedMed}
                    disabled={!enrollPkgMedToAdd}
                    className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold disabled:opacity-40 cursor-pointer shrink-0"
                  >
                    + Add to Prescription
                  </button>
                </div>

                {enrollPkgMeds.length === 0 ? (
                  <div className="p-4 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                    No medicines added to this package yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {enrollPkgMeds.map((med, idx) => (
                      <div key={med.medicine_id || idx} className="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
                        <div className="flex items-center justify-between">
                          <div>
                            <span className="font-bold text-slate-800">{med.medicine_name}</span>
                            {med.strength && <span className="ml-1.5 text-[11px] text-slate-500">({med.strength})</span>}
                          </div>
                          <button
                            type="button"
                            onClick={() => setEnrollPkgMeds((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1 text-red-500 hover:bg-red-50 rounded cursor-pointer"
                            title="Remove medicine"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500">Dosage</label>
                            <input
                              type="text"
                              value={med.dosage}
                              onChange={(e) => setEnrollPkgMeds((prev) => prev.map((m, i) => (i === idx ? { ...m, dosage: e.target.value } : m)))}
                              className="w-full px-2 py-1 border border-slate-200 rounded-lg text-xs bg-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500">Frequency</label>
                            <input
                              type="text"
                              value={med.frequency}
                              onChange={(e) => setEnrollPkgMeds((prev) => prev.map((m, i) => (i === idx ? { ...m, frequency: e.target.value } : m)))}
                              className="w-full px-2 py-1 border border-slate-200 rounded-lg text-xs bg-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500">Duration (Days)</label>
                            <input
                              type="number"
                              min="1"
                              value={med.duration_days}
                              onChange={(e) => setEnrollPkgMeds((prev) => prev.map((m, i) => (i === idx ? { ...m, duration_days: e.target.value } : m)))}
                              className="w-full px-2 py-1 border border-slate-200 rounded-lg text-xs bg-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500">Quantity</label>
                            <input
                              type="number"
                              min="1"
                              value={med.quantity}
                              onChange={(e) => setEnrollPkgMeds((prev) => prev.map((m, i) => (i === idx ? { ...m, quantity: e.target.value } : m)))}
                              className="w-full px-2 py-1 border border-slate-200 rounded-lg text-xs bg-white"
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Remarks (Optional)</label>
                <input
                  type="text"
                  value={enrollPkgForm.remarks}
                  onChange={(e) => setEnrollPkgForm((prev) => ({ ...prev, remarks: e.target.value }))}
                  placeholder="Optional notes..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowEnrollPkgModal(false)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={enrollingPkg}
                  className="px-4 py-2 text-xs font-bold text-white btn-brand-gradient rounded-xl shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {enrollingPkg ? 'Enrolling...' : 'Enroll Package'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
