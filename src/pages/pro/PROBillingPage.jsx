import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useLocation, useNavigate, Link, useSearchParams } from 'react-router-dom';
import {
  Receipt,
  Plus,
  Trash2,
  Clock,
  CheckCircle,
  AlertCircle,
  RefreshCw,
  ArrowDownRight,
  ShieldCheck,
  History,
  Stethoscope,
  BarChart3,
  TrendingUp,
  Wallet,
  CreditCard,
  Ticket,
  Package,
  Lock,
  Info,
  Search,
  X,
  ChevronDown,
  User,
  ArrowLeft
} from 'lucide-react';
import { proApi, settingsApi, couponsApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { useToast } from '../../context/ToastContext';
import { PROInvoiceModal } from './PROInvoiceModal';
import { PROPaymentModal } from '../../components/common/PROPaymentModal';
import { ErrorBoundary } from '../../components/common/ErrorBoundary';
import { formatCurrency, roundMoney, safeAdd, safeSubtract, safeMultiply, toPaise, fromPaise } from '../../utils/moneyUtils';
import { sanitizeProReturnTo } from '../../utils/navigationUtils';

const PROBillingPageContent = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { showToast } = useToast();

  // Determine active view from path: /pro/billing/new, pending, paid, partial-due, reports, history
  const path = location.pathname;
  const initialTab = path.includes('/new')
    ? 'new'
    : path.includes('/pending')
    ? 'pending'
    : path.includes('/paid')
    ? 'paid'
    : path.includes('/partial-due')
    ? 'partial-due'
    : (path.includes('/reports') || path.includes('/operational-reports'))
    ? 'reports'
    : 'history';

  const [activeTab, setActiveTab] = useState(initialTab);
  const [bills, setBills] = useState([]);
  const [reports, setReports] = useState(null);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState(null);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState(null);

  // Patient live lookup & searchable selector state
  const [patientSearchTerm, setPatientSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [isSearchingPatients, setIsSearchingPatients] = useState(false);
  const [isSelectorOpen, setIsSelectorOpen] = useState(false);
  const dropdownRef = useRef(null);
  const searchInputRef = useRef(null);
  const latestSearchIdRef = useRef(0);

  const [patientLookup, setPatientLookup] = useState({
    loading: false,
    patient: null,
    error: null
  });
  const [availablePackages, setAvailablePackages] = useState([]);
  const [loadingPackages, setLoadingPackages] = useState(false);
  const [prescribedTreatments, setPrescribedTreatments] = useState([]);
  const [currentVisitInfo, setCurrentVisitInfo] = useState(null);
  const [previousVisits, setPreviousVisits] = useState([]);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [consultingDoctor, setConsultingDoctor] = useState(null);
  const [chargeTypesList, setChargeTypesList] = useState([]);
  const hasExplicitPreloadRef = useRef(false);

  // Referral Reward Coupons state
  const [patientCoupons, setPatientCoupons] = useState([]);
  const [loadingCoupons, setLoadingCoupons] = useState(false);
  const [selectedCoupon, setSelectedCoupon] = useState(null);

  // Multi-select treatment plan billing state
  const [selectedPlanIds, setSelectedPlanIds] = useState([]);

  // Inline payment modal state (replaces navigation to /pro/payments)
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentModalBill, setPaymentModalBill] = useState(null);
  const autoOpenedBillRef = useRef(null);

  const rawReturnTo = searchParams.get('returnTo');
  const qPatientIdParam = searchParams.get('patient_id');
  const qBillIdParam = searchParams.get('bill_id');
  const resolvedPatientFallbackId =
    (qPatientIdParam && String(qPatientIdParam).trim()) ||
    (patientLookup?.patient?.patient_id ? String(patientLookup.patient.patient_id) : null) ||
    (paymentModalBill?.patient_id ? String(paymentModalBill.patient_id) : null);

  // If returnTo query param is provided, validate strictly against "/pro/*";
  // reject external/invalid values and fall back cleanly to /pro/patients/:id when known.
  const hasReturnToParam = rawReturnTo !== null && rawReturnTo !== '';
  const returnFallback = resolvedPatientFallbackId ? `/pro/patients/${resolvedPatientFallbackId}` : null;
  const safeReturnTo = hasReturnToParam ? sanitizeProReturnTo(rawReturnTo, returnFallback) : null;

  // Fetch master charge types on mount
  useEffect(() => {
    settingsApi.getMasterData('charge_types', { status: 'active' })
      .then(res => { if (res?.success && Array.isArray(res.data)) setChargeTypesList(res.data); })
      .catch(() => {});
  }, []);


  // New Bill Form State
  const [form, setForm] = useState({
    patient_id: '',
    doctor_id: '1',
    bill_type: 'treatment', // Note: consultation is strictly prohibited for PRO role server-side!
    discount_amount: '0',
    package_id: '',
    items: [
      { item_name: 'Treatment Session', charge_type: 'Treatment', quantity: 1, unit_price: 2000 }
    ]
  });

  const applyPackage = useCallback((selectedPkg) => {
    if (!selectedPkg) return;
    const pkgAmount = parseFloat(selectedPkg.package_amount || selectedPkg.final_amount || 0);
    const discAmount = parseFloat(selectedPkg.discount_amount || 0);
    setForm(prev => ({
      ...prev,
      package_id: selectedPkg.package_id,
      bill_type: 'package',
      doctor_id: selectedPkg.doctor_id ? String(selectedPkg.doctor_id) : prev.doctor_id,
      discount_amount: String(discAmount),
      items: [
        {
          item_name: selectedPkg.package_name || 'Treatment Package',
          charge_type: 'Package',
          quantity: 1,
          unit_price: pkgAmount
        }
      ]
    }));
    setSelectedPlanIds([]);
    setSelectedCoupon(null);
  }, []);

  const verifyPatient = useCallback(async (idToVerify, explicitDoctorId = null, targetPackageId = null, explicitAppointmentId = null, isExplicitPreload = false) => {
    if (!idToVerify || String(idToVerify).trim() === '') {
      setPatientLookup({ loading: false, patient: null, error: null });
      setAvailablePackages([]);
      setPrescribedTreatments([]);
      setCurrentVisitInfo(null);
      setPreviousVisits([]);
      setHistoryExpanded(false);
      setConsultingDoctor(null);
      setPatientCoupons([]);
      setSelectedCoupon(null);
      return;
    }

    setPatientLookup({ loading: true, patient: null, error: null });
    setLoadingPackages(true);

    let pId = parseInt(idToVerify, 10);
    // If idToVerify is not a pure integer (e.g. REG-00002 or patient name/phone), resolve via searchPatients
    if (isNaN(pId) || pId <= 0 || String(idToVerify).trim().toUpperCase().startsWith('REG')) {
      try {
        const sRes = await proApi.searchPatients({ search: String(idToVerify).trim(), limit: 5 });
        if (sRes?.success && sRes.data?.length > 0) {
          pId = sRes.data[0].patient_id;
          setForm(prev => ({ ...prev, patient_id: String(pId) }));
          setPatientSearchTerm(`${sRes.data[0].full_name || sRes.data[0].patient_name} • ID: ${sRes.data[0].patient_id}`);
        } else {
          setPatientLookup({ loading: false, patient: null, error: `Patient "${idToVerify}" not found` });
          setAvailablePackages([]);
          setPrescribedTreatments([]);
          setCurrentVisitInfo(null);
          setPreviousVisits([]);
          setConsultingDoctor(null);
          setPatientCoupons([]);
          setSelectedCoupon(null);
          setLoadingPackages(false);
          return;
        }
      } catch {
        setPatientLookup({ loading: false, patient: null, error: `Patient "${idToVerify}" search failed` });
        setAvailablePackages([]);
        setPrescribedTreatments([]);
        setCurrentVisitInfo(null);
        setPreviousVisits([]);
        setConsultingDoctor(null);
        setPatientCoupons([]);
        setSelectedCoupon(null);
        setLoadingPackages(false);
        return;
      }
    }

    try {
      const ovParams = explicitAppointmentId ? { appointment_id: explicitAppointmentId } : undefined;
      const res = await proApi.getPatientOverview(pId, ovParams);
      if (res?.success && res.data?.patient) {
        setPatientLookup({
          loading: false,
          patient: res.data.patient,
          error: null
        });
        setPatientSearchTerm(`${res.data.patient.full_name || res.data.patient.patient_name} • ID: ${res.data.patient.patient_id}`);

        const cv = res.data.current_visit || null;
        setCurrentVisitInfo(cv);
        setPreviousVisits(Array.isArray(res.data.previous_visits) ? res.data.previous_visits : []);
        setHistoryExpanded(false);

        // Track STRICTLY current visit's doctor-prescribed treatment plans (never old visits)
        const cvTps = cv ? (cv.treatment_plans || []) : (res.data.treatment_plans || []);
        setPrescribedTreatments(cvTps);

        // When invoked directly via New Bill / Patient Search (no explicit URL items), auto-preload ONLY current visit unbilled items
        if (!isExplicitPreload && !hasExplicitPreloadRef.current && !targetPackageId) {
          const unbilledCvTps = cvTps.filter(tp => tp.billing_status !== 'billed' && !tp.is_billed);
          const unbilledCvRx = (cv?.prescription?.items || []).filter(it => !it.is_billed);
          const autoItems = [
            ...unbilledCvRx.map(rxIt => ({
              item_name: rxIt.medicine_name || 'Prescription Medicine',
              description: rxIt.dosage ? `${rxIt.medicine_name} — ${rxIt.dosage}` : rxIt.medicine_name,
              charge_type: 'medicine',
              quantity: rxIt.quantity || 1,
              unit_price: 0,
              rx_item_id: rxIt.id
            })),
            ...unbilledCvTps.map(tp => ({
              item_name: tp.treatment_name || 'Prescribed Treatment',
              description: tp.treatment_name || 'Prescribed Treatment',
              charge_type: tp.treatment_type || 'Treatment',
              quantity: 1,
              unit_price: 0,
              treatment_plan_id: tp.treatment_id
            }))
          ];
          if (autoItems.length > 0) {
            setForm(prev => ({
              ...prev,
              bill_type: 'treatment',
              package_id: '',
              items: autoItems
            }));
            setSelectedPlanIds(unbilledCvTps.map(tp => tp.treatment_id));
          } else {
            setForm(prev => ({
              ...prev,
              package_id: '',
              bill_type: 'treatment',
              items: [{ item_name: 'Treatment Session', charge_type: 'Treatment', quantity: 1, unit_price: 0 }]
            }));
            setSelectedPlanIds([]);
          }
        }

        // Pre-fill doctor attribution from consultation
        const docId = cv?.doctor_id || res.data.consultation?.doctor_id;
        const docName = cv?.doctor_name || res.data.consultation?.doctor_name;
        if (docId) {
          setConsultingDoctor({
            doctor_id: docId,
            doctor_name: docName
          });
          if (!explicitDoctorId) {
            setForm(prev => ({
              ...prev,
              doctor_id: String(docId)
            }));
          }
        }

        // Also fetch packages for this patient with billed/due metadata
        const pkgsFromOverview = Array.isArray(res.data.crm?.packages) ? res.data.crm.packages : null;
        try {
          const pkgRes = await proApi.getPackages({ patient_id: pId });
          if (pkgRes?.success) {
            const rawPkgs = pkgRes.data || [];
            const mergedPkgs = rawPkgs.map(pk => {
              const ovPk = pkgsFromOverview?.find(o => Number(o.package_id) === Number(pk.package_id));
              return ovPk ? { ...pk, ...ovPk } : pk;
            });
            setAvailablePackages(mergedPkgs);
            if (targetPackageId) {
              const matched = mergedPkgs.find(p => String(p.package_id) === String(targetPackageId));
              if (matched) {
                applyPackage(matched);
              }
            }
          }
        } catch {
          setAvailablePackages(pkgsFromOverview || []);
        }

        // Also fetch referral reward coupons for this patient (fault-tolerant & non-blocking)
        setLoadingCoupons(true);
        try {
          if (couponsApi && typeof couponsApi.getPatientCoupons === 'function') {
            const coupRes = await couponsApi.getPatientCoupons(pId);
            if (coupRes?.success && coupRes?.data) {
              setPatientCoupons(coupRes.data.coupons || []);
            } else {
              setPatientCoupons([]);
            }
          } else {
            setPatientCoupons([]);
          }
        } catch (cErr) {
          console.warn('Non-blocking: could not load referral coupons:', cErr);
          setPatientCoupons([]);
        } finally {
          setLoadingCoupons(false);
        }
      } else {
        setPatientLookup({
          loading: false,
          patient: null,
          error: `Patient #${pId} not found in database`
        });
        setAvailablePackages([]);
        setPrescribedTreatments([]);
        setConsultingDoctor(null);
        setPatientCoupons([]);
        setSelectedCoupon(null);
      }
    } catch (err) {
      const errMsg = err?.response?.data?.message || err?.message || 'Patient not found';
      setPatientLookup({
        loading: false,
        patient: null,
        error: errMsg.includes('not found') ? `Patient #${pId} not found in database` : errMsg
      });
      setAvailablePackages([]);
      setPrescribedTreatments([]);
      setConsultingDoctor(null);
      setPatientCoupons([]);
      setSelectedCoupon(null);
    } finally {
      setLoadingPackages(false);
    }
  }, [applyPackage]);

  // Load patients from backend API for live search suggestions
  const loadPatients = useCallback(async (query = '') => {
    const searchId = ++latestSearchIdRef.current;
    setIsSearchingPatients(true);
    try {
      const res = await proApi.searchPatients({ search: (query || '').trim(), limit: 25 });
      if (searchId === latestSearchIdRef.current) {
        if (res?.success) {
          setSearchResults(res.data || []);
        } else {
          setSearchResults([]);
        }
      }
    } catch {
      if (searchId === latestSearchIdRef.current) {
        setSearchResults([]);
      }
    } finally {
      if (searchId === latestSearchIdRef.current) {
        setIsSearchingPatients(false);
      }
    }
  }, []);

  // Debounce search input when dropdown is open
  useEffect(() => {
    if (!isSelectorOpen) return;
    const timer = setTimeout(() => {
      loadPatients(patientSearchTerm);
    }, 250);
    return () => clearTimeout(timer);
  }, [patientSearchTerm, isSelectorOpen, loadPatients]);

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setIsSelectorOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSelectPatient = (pt) => {
    setSelectedPlanIds([]);
    setSelectedCoupon(null);
    setForm(prev => ({ ...prev, patient_id: String(pt.patient_id) }));
    setPatientSearchTerm(`${pt.full_name || pt.patient_name} • ID: ${pt.patient_id}`);
    setIsSelectorOpen(false);
    verifyPatient(pt.patient_id);
  };

  // Handle URL query parameters (e.g. from Patient Overview, Treatment Plans, or Packages)
  useEffect(() => {
    try {
      const qPatientId = searchParams.get('patient_id');
      const qAppointmentId = searchParams.get('appointment_id');
      const qDoctorId = searchParams.get('doctor_id');
      const qPackageId = searchParams.get('package_id');
      let qTreatmentName = searchParams.get('treatment_name');
      let qTreatmentType = searchParams.get('treatment_type');
      const qRxItemsRaw = searchParams.get('rx_items');    // JSON from PRO Billing Review
      const qTpItemsRaw = searchParams.get('tp_items');    // JSON from PRO Billing Review

      if (qTreatmentName && typeof qTreatmentName === 'string') {
        try {
          if (qTreatmentName.includes('%')) {
            qTreatmentName = decodeURIComponent(qTreatmentName);
          }
        } catch {}
      }

      if (qTreatmentType && typeof qTreatmentType === 'string') {
        try {
          if (qTreatmentType.includes('%')) {
            qTreatmentType = decodeURIComponent(qTreatmentType);
          }
        } catch {}
      }

      // Parse rx_items from PRO Billing Review tab
      let parsedRxItems = [];
      if (qRxItemsRaw) {
        try {
          parsedRxItems = JSON.parse(decodeURIComponent(qRxItemsRaw));
        } catch { try { parsedRxItems = JSON.parse(qRxItemsRaw); } catch {} }
      }

      // Parse tp_items from PRO Billing Review tab
      let parsedTpItems = [];
      if (qTpItemsRaw) {
        try {
          parsedTpItems = JSON.parse(decodeURIComponent(qTpItemsRaw));
        } catch { try { parsedTpItems = JSON.parse(qTpItemsRaw); } catch {} }
      }

      if (qPatientId) {
        const cleanPatientId = String(qPatientId).trim();

        // Build bill items from PRO Billing Review selection
        let billingItems = [];

        // Add prescription medicines as line items
        if (parsedRxItems.length > 0) {
          parsedRxItems.forEach(rxItem => {
            billingItems.push({
              item_name: rxItem.medicine_name || 'Prescription Medicine',
              description: rxItem.dosage ? `${rxItem.medicine_name} — ${rxItem.dosage}` : rxItem.medicine_name,
              charge_type: 'medicine',
              quantity: rxItem.quantity || 1,
              unit_price: 0,
              rx_item_id: rxItem.id,
            });
          });
        }

        // Add treatment plan line items
        if (parsedTpItems.length > 0) {
          parsedTpItems.forEach(tpItem => {
            billingItems.push({
              item_name: tpItem.treatment_name || 'Prescribed Treatment',
              description: tpItem.treatment_name || 'Prescribed Treatment',
              charge_type: tpItem.treatment_type || 'Treatment',
              quantity: 1,
              unit_price: tpItem.amount ? parseFloat(tpItem.amount) : 0,
              treatment_plan_id: tpItem.treatment_id,
            });
          });
        }

        // Fallback to legacy single treatment_name param
        if (billingItems.length === 0 && qTreatmentName) {
          billingItems = [{
            item_name: qTreatmentName,
            charge_type: qTreatmentType || 'Treatment',
            quantity: 1,
            unit_price: 2000
          }];
        }

        if (parsedRxItems.length > 0 || parsedTpItems.length > 0 || qTreatmentName || qPackageId) {
          hasExplicitPreloadRef.current = true;
        }
        setForm(prev => ({
          ...prev,
          patient_id: cleanPatientId,
          doctor_id: qDoctorId ? String(qDoctorId).trim() : prev.doctor_id,
          bill_type: qPackageId ? 'package' : 'treatment',
          package_id: qPackageId ? String(qPackageId).trim() : prev.package_id,
          items: billingItems.length > 0 ? billingItems : prev.items
        }));
        setPatientSearchTerm(`Patient #${cleanPatientId}`);
        verifyPatient(
          cleanPatientId,
          qDoctorId ? String(qDoctorId).trim() : null,
          qPackageId ? String(qPackageId).trim() : null,
          qAppointmentId ? String(qAppointmentId).trim() : null,
          billingItems.length > 0 || Boolean(qPackageId)
        );

        // Pre-select treatment plan IDs so the sidebar shows them checked
        if (parsedTpItems.length > 0) {
          setSelectedPlanIds(parsedTpItems.map(tp => tp.treatment_id));
        }
      }
    } catch (err) {
      console.error('Error parsing billing query params:', err);
    }
  }, [searchParams, verifyPatient, applyPackage]);

  // Toggle treatment plan checkbox selection (APPEND/REMOVE - preserves prescriptions & other items!)
  const toggleTreatmentPlan = (tp) => {
    if (!tp) return;
    const planId = tp.treatment_id;
    const isSelected = selectedPlanIds.includes(planId);

    if (isSelected) {
      // Deselect: remove this plan's item, preserving all prescriptions and other items!
      setSelectedPlanIds(prev => prev.filter(id => id !== planId));
      setForm(prev => {
        const remaining = prev.items.filter(it => it.treatment_plan_id !== planId);
        return {
          ...prev,
          items: remaining.length > 0
            ? remaining
            : [{ item_name: 'Treatment Session', charge_type: 'Treatment', quantity: 1, unit_price: 0 }]
        };
      });
    } else {
      // Select: append plan, preserving all prescription items and user-added items!
      setSelectedPlanIds(prev => [...prev, planId]);
      setForm(prev => {
        // Discard ONLY the unedited generic default placeholder row ("Treatment Session" without rx_item_id or treatment_plan_id)
        const isDefaultPlaceholder = (it) =>
          it.item_name === 'Treatment Session' &&
          !it.treatment_plan_id &&
          !it.rx_item_id &&
          (it.unit_price === 2000 || it.unit_price === 0);

        const baseItems = prev.items.filter(it => !isDefaultPlaceholder(it));

        return {
          ...prev,
          bill_type: 'treatment',
          doctor_id: tp.doctor_id ? String(tp.doctor_id) : prev.doctor_id,
          items: [
            ...baseItems,
            {
              item_name: tp.treatment_name || 'Prescribed Treatment',
              description: tp.treatment_name || 'Prescribed Treatment',
              charge_type: tp.treatment_type || 'homeopathy',
              quantity: 1,
              unit_price: tp.amount ? parseFloat(tp.amount) : 0,
              treatment_plan_id: planId
            }
          ]
        };
      });
      showToast(`Added "${tp.treatment_name}" to bill`, 'info');
    }
  };

  const selectAllPlans = () => {
    const billable = (prescribedTreatments || []).filter(tp => tp.billing_status !== 'billed');
    const plansToAdd = billable.filter(tp => !selectedPlanIds.includes(tp.treatment_id));
    if (plansToAdd.length === 0) return;

    setSelectedPlanIds(prev => [...prev, ...plansToAdd.map(tp => tp.treatment_id)]);
    setForm(prev => {
      const isDefaultPlaceholder = (it) =>
        it.item_name === 'Treatment Session' &&
        !it.treatment_plan_id &&
        !it.rx_item_id &&
        (it.unit_price === 2000 || it.unit_price === 0);
      const baseItems = prev.items.filter(it => !isDefaultPlaceholder(it));
      const newItems = plansToAdd.map(tp => ({
        item_name: tp.treatment_name || 'Prescribed Treatment',
        description: tp.treatment_name || 'Prescribed Treatment',
        charge_type: tp.treatment_type || 'homeopathy',
        quantity: 1,
        unit_price: tp.amount ? parseFloat(tp.amount) : 0,
        treatment_plan_id: tp.treatment_id
      }));
      return {
        ...prev,
        bill_type: 'treatment',
        items: [...baseItems, ...newItems]
      };
    });
  };

  const clearPlanSelections = () => {
    setSelectedPlanIds([]);
    setForm(prev => {
      const nonPlanItems = prev.items.filter(it => !it.treatment_plan_id);
      return {
        ...prev,
        items: nonPlanItems.length > 0
          ? nonPlanItems
          : [{ item_name: 'Treatment Session', charge_type: 'Treatment', quantity: 1, unit_price: 0 }]
      };
    });
  };

  const handlePackageSelect = (pkgId) => {
    if (!pkgId) {
      setForm(prev => ({
        ...prev,
        package_id: '',
        bill_type: 'treatment',
        discount_amount: '0',
        items: [{ item_name: 'Treatment Session', charge_type: 'Treatment', quantity: 1, unit_price: 2000 }]
      }));
      return;
    }
    const selectedPkg = availablePackages.find(p => String(p.package_id) === String(pkgId));
    if (selectedPkg) {
      applyPackage(selectedPkg);
    } else {
      setForm(prev => ({ ...prev, package_id: pkgId }));
    }
  };

  const fetchBills = async (tab) => {
    if (tab === 'new') return;
    setLoading(true);
    try {
      if (tab === 'reports') {
        const res = await proApi.getOperationalReports();
        if (res.success) {
          setReports(res.data || null);
        }
      } else {
        let res;
        if (tab === 'pending') res = await proApi.getPendingBills();
        else if (tab === 'paid') res = await proApi.getPaidBills();
        else if (tab === 'partial-due') res = await proApi.getPartialDueBills();
        else res = await proApi.getBillingHistory();

        if (res.success) {
          setBills(res.data || []);
        }
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to load billing data', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setActiveTab(initialTab);
    fetchBills(initialTab);
  }, [location.pathname]);

  // Auto-open PROPaymentModal when navigated with ?bill_id=<id> on billing tabs
  useEffect(() => {
    if (!qBillIdParam || initialTab === 'new') return;
    if (autoOpenedBillRef.current === qBillIdParam) return;
    autoOpenedBillRef.current = qBillIdParam;

    proApi.getBillDetails(qBillIdParam)
      .then((res) => {
        if (res?.success && res?.data) {
          setPaymentModalBill(res.data);
          setShowPaymentModal(true);
        }
      })
      .catch((err) => {
        showToast(err.response?.data?.message || err.message || 'Could not load invoice for payment', 'error');
      });
  }, [qBillIdParam, initialTab, showToast]);

  const handleTabChange = (tabKey) => {
    setActiveTab(tabKey);
    setServerError(null);
    navigate(`/pro/billing/${tabKey}`);
  };

  // Bill items management
  const addItem = () => {
    setForm(prev => ({
      ...prev,
      items: [...prev.items, { item_name: '', charge_type: 'Treatment', quantity: 1, unit_price: 0 }]
    }));
  };

  const removeItem = (idx) => {
    if (form.items.length <= 1) return;
    const itemToRemove = form.items[idx];
    if (itemToRemove?.treatment_plan_id) {
      setSelectedPlanIds(prev => prev.filter(id => id !== itemToRemove.treatment_plan_id));
    }
    setForm(prev => ({
      ...prev,
      items: prev.items.filter((_, i) => i !== idx)
    }));
  };

  const updateItem = (idx, field, value) => {
    setForm(prev => {
      const updated = [...prev.items];
      updated[idx] = { ...updated[idx], [field]: value };
      return { ...prev, items: updated };
    });
  };

  // Calculate live preview subtotal, discount, and total
  const previewSubtotal = (form.items || []).reduce(
    (sum, it) => safeAdd(sum, safeMultiply(it.unit_price || 0, it.quantity || 1)),
    0
  );
  const previewDiscount = roundMoney(Math.max(0, parseFloat(form.discount_amount || 0)));
  const previewTotal = safeSubtract(previewSubtotal, previewDiscount);
  const isDiscountOverSubtotal = previewDiscount > previewSubtotal && previewSubtotal > 0;

  // Selected package metadata & duplicate billing protection
  const selectedPackageObj = form.package_id
    ? availablePackages.find(p => String(p.package_id) === String(form.package_id))
    : null;
  const isPackageAlreadyBilled = Boolean(
    selectedPackageObj &&
    (selectedPackageObj.already_billed ||
      selectedPackageObj.invoice_id ||
      (selectedPackageObj.billing_status && selectedPackageObj.billing_status !== 'unbilled') ||
      ['paid', 'partially_paid', 'invoiced'].includes(String(selectedPackageObj.payment_status || '').toLowerCase()))
  );

  // Add an explicitly chosen unbilled item from Previous Visits History
  const handleAddHistoryItemToBill = (kind, itemObj) => {
    if (!itemObj) return;
    if (kind === 'treatment_plan') {
      if (itemObj.billing_status === 'billed' || itemObj.is_billed) {
        showToast('This treatment plan has already been billed', 'warning');
        return;
      }
      if (form.items.some(it => Number(it.treatment_plan_id) === Number(itemObj.treatment_id))) {
        showToast(`"${itemObj.treatment_name}" is already in this bill`, 'info');
        return;
      }
      setSelectedPlanIds(prev => (prev.includes(itemObj.treatment_id) ? prev : [...prev, itemObj.treatment_id]));
      setForm(prev => {
        const isDefaultPlaceholder = (it) =>
          it.item_name === 'Treatment Session' && !it.treatment_plan_id && !it.rx_item_id && (it.unit_price === 2000 || it.unit_price === 0);
        const baseItems = prev.items.filter(it => !isDefaultPlaceholder(it));
        return {
          ...prev,
          bill_type: 'treatment',
          items: [
            ...baseItems,
            {
              item_name: itemObj.treatment_name || 'Prescribed Treatment',
              description: itemObj.treatment_name || 'Prescribed Treatment',
              charge_type: itemObj.treatment_type || 'Treatment',
              quantity: 1,
              unit_price: 0,
              treatment_plan_id: itemObj.treatment_id
            }
          ]
        };
      });
      showToast(`Added "${itemObj.treatment_name}" from previous visit to bill`, 'success');
    } else if (kind === 'rx_item') {
      if (itemObj.is_billed) {
        showToast('This prescription medicine has already been billed', 'warning');
        return;
      }
      if (form.items.some(it => Number(it.rx_item_id) === Number(itemObj.id))) {
        showToast(`"${itemObj.medicine_name}" is already in this bill`, 'info');
        return;
      }
      setForm(prev => {
        const isDefaultPlaceholder = (it) =>
          it.item_name === 'Treatment Session' && !it.treatment_plan_id && !it.rx_item_id && (it.unit_price === 2000 || it.unit_price === 0);
        const baseItems = prev.items.filter(it => !isDefaultPlaceholder(it));
        return {
          ...prev,
          bill_type: 'treatment',
          items: [
            ...baseItems,
            {
              item_name: itemObj.medicine_name || 'Prescription Medicine',
              description: itemObj.dosage ? `${itemObj.medicine_name} — ${itemObj.dosage}` : itemObj.medicine_name,
              charge_type: 'medicine',
              quantity: itemObj.quantity || 1,
              unit_price: 0,
              rx_item_id: itemObj.id
            }
          ]
        };
      });
      showToast(`Added "${itemObj.medicine_name}" from previous visit to bill`, 'success');
    }
  };

  // Recalculate discount whenever selected coupon or subtotal changes
  useEffect(() => {
    if (selectedCoupon) {
      const val = parseFloat(selectedCoupon.discount_value || 0);
      let calculated = 0;
      if (selectedCoupon.discount_type === 'percentage') {
        calculated = (previewSubtotal * val) / 100;
        if (selectedCoupon.max_discount_limit && parseFloat(selectedCoupon.max_discount_limit) > 0) {
          calculated = Math.min(calculated, parseFloat(selectedCoupon.max_discount_limit));
        }
      } else {
        calculated = val;
      }
      const finalDiscount = Math.round(Math.min(calculated, previewSubtotal) * 100) / 100;
      setForm(prev => ({ ...prev, discount_amount: String(finalDiscount) }));
    }
  }, [selectedCoupon, previewSubtotal]);

  const handleCreateBill = async (e) => {
    e.preventDefault();
    setServerError(null);

    let pId = parseInt(form.patient_id, 10);
    if ((!pId || isNaN(pId)) && patientLookup.patient?.patient_id) {
      pId = patientLookup.patient.patient_id;
      setForm(prev => ({ ...prev, patient_id: String(pId) }));
    }
    if (!pId || isNaN(pId)) {
      showToast('Valid numeric Patient ID is required. Please select or verify a patient.', 'error');
      return;
    }

    if (patientLookup.error) {
      showToast('Cannot generate bill for non-existent patient ID', 'error');
      return;
    }

    if (!form.bill_type) {
      showToast('Bill Category is required', 'error');
      return;
    }

    if (form.bill_type === 'consultation') {
      showToast('Forbidden: Consultation fee billing is handled by Receptionist only', 'error');
      return;
    }

    if (form.package_id && isPackageAlreadyBilled && selectedPackageObj) {
      const msg = `Package #${selectedPackageObj.package_id} already has Invoice #${selectedPackageObj.invoice_number || selectedPackageObj.invoice_id} (${selectedPackageObj.billing_status}). Duplicate billing is prohibited.`;
      setServerError(msg);
      showToast(msg, 'error');
      return;
    }

    if (!form.items || form.items.length === 0) {
      showToast('At least one bill item is required', 'error');
      return;
    }

    // Validate line items
    for (let i = 0; i < form.items.length; i++) {
      const item = form.items[i];
      if (!item.item_name || !item.item_name.trim()) {
        showToast(`Item #${i + 1}: Item name is required`, 'error');
        return;
      }
      const qty = parseInt(item.quantity);
      if (isNaN(qty) || qty <= 0) {
        showToast(`Item #${i + 1}: Quantity must be a positive integer`, 'error');
        return;
      }
      const price = parseFloat(item.unit_price);
      if (isNaN(price) || price < 0) {
        showToast(`Item #${i + 1}: Unit price cannot be negative`, 'error');
        return;
      }
    }

    const discount = parseFloat(form.discount_amount || 0);
    if (isNaN(discount) || discount < 0) {
      showToast('Discount amount cannot be negative', 'error');
      return;
    }
    if (discount > previewSubtotal) {
      showToast(`Discount amount (₹${discount}) cannot exceed subtotal (₹${previewSubtotal})`, 'error');
      return;
    }

    // Duplicate-billing client-side guard for treatment plans and Rx items
    const knownBilledPlanIds = new Set([
      ...prescribedTreatments.filter(tp => tp.billing_status === 'billed' || tp.is_billed).map(tp => Number(tp.treatment_id)),
      ...previousVisits.flatMap(v => (v.treatment_plans || []).filter(tp => tp.billing_status === 'billed' || tp.is_billed).map(tp => Number(tp.treatment_id)))
    ]);
    const knownBilledRxIds = new Set([
      ...((currentVisitInfo?.prescription?.items || []).filter(rx => rx.is_billed).map(rx => Number(rx.id))),
      ...previousVisits.flatMap(v => (v.prescription?.items || []).filter(rx => rx.is_billed).map(rx => Number(rx.id)))
    ]);
    for (const item of form.items) {
      if (item.treatment_plan_id && knownBilledPlanIds.has(Number(item.treatment_plan_id))) {
        const msg = `"${item.item_name}" has already been billed on an existing invoice.`;
        setServerError(msg);
        showToast(msg, 'error');
        return;
      }
      if (item.rx_item_id && knownBilledRxIds.has(Number(item.rx_item_id))) {
        const msg = `"${item.item_name}" has already been billed on an existing invoice.`;
        setServerError(msg);
        showToast(msg, 'error');
        return;
      }
    }

    setSubmitting(true);
    try {
      const resolvedPlanIds = Array.from(new Set([
        ...selectedPlanIds,
        ...form.items.map(it => it.treatment_plan_id).filter(Boolean)
      ]));
      const payload = {
        patient_id: pId,
        appointment_id: currentVisitInfo?.appointment_id || (searchParams.get('appointment_id') ? parseInt(searchParams.get('appointment_id'), 10) : undefined),
        doctor_id: form.doctor_id ? parseInt(form.doctor_id) : 1,
        bill_type: form.bill_type,
        items: form.items.map(it => ({
          item_name: (it.item_name || '').trim(),
          description: (it.item_name || '').trim(),
          charge_type: it.charge_type || 'Treatment',
          quantity: parseInt(it.quantity || 1),
          unit_price: parseFloat(it.unit_price || 0),
          ...(it.treatment_plan_id ? { treatment_plan_id: it.treatment_plan_id } : {}),
          ...(it.rx_item_id ? { rx_item_id: it.rx_item_id } : {})
        })),
        ...(resolvedPlanIds.length > 0 ? { treatment_plan_ids: resolvedPlanIds } : {}),
        discount_amount: discount,
        package_id: form.package_id ? parseInt(form.package_id) : null,
        coupon_code: selectedCoupon ? selectedCoupon.coupon_code : undefined,
        coupon_id: selectedCoupon ? selectedCoupon.id : undefined
      };

      const res = await proApi.createBill(payload);

      if (res.success) {
        const bill = res.data;
        const createdFinalAmt = parseFloat(bill?.final_amount ?? bill?.total_amount ?? 0);
        const createdPatientName =
          bill?.patient_name ||
          patientLookup?.patient?.full_name ||
          patientLookup?.patient?.patient_name ||
          `Patient #${pId}`;
        const couponMsg = bill?.coupon_code ? ` (Referral Coupon ${bill.coupon_code} redeemed!)` : '';
        showToast(`Invoice ${bill?.bill_number || ''} created successfully for ${formatCurrency(createdFinalAmt)}${couponMsg}!`, 'success');

        // Reset form
        setForm({
          patient_id: '',
          doctor_id: '1',
          bill_type: 'treatment',
          discount_amount: '0',
          package_id: '',
          items: [{ item_name: 'Treatment Session', charge_type: 'Treatment', quantity: 1, unit_price: 2000 }]
        });
        setSelectedCoupon(null);
        setSelectedPlanIds([]);
        setPatientCoupons([]);
        setPatientLookup({ loading: false, patient: null, error: null });
        setAvailablePackages([]);
        setPrescribedTreatments([]);

        if (createdFinalAmt > 0 && bill?.bill_id) {
          // Immediately open Record Payment modal so PRO can choose payment method & collect amount
          setPaymentModalBill({
            ...bill,
            patient_id: bill.patient_id || pId,
            patient_name: createdPatientName,
            total_amount: createdFinalAmt,
            final_amount: createdFinalAmt,
            paid_amount: 0,
          });
          setShowPaymentModal(true);
          return;
        }

        if (safeReturnTo) {
          navigate(safeReturnTo, { replace: true });
          return;
        }
        handleTabChange('pending');
      }
    } catch (err) {
      const errMsg = err.response?.data?.message || err.message || 'Failed to create bill';
      setServerError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex items-center justify-between flex-wrap gap-4 bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
        <div>
          <h1 className="text-xl font-black text-[#1565C0] flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#D32F2F]"></span>
            <Receipt className="w-5 h-5 text-[#1565C0]" />
            <span>PRO Billing Management</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Generate treatment, package, and service invoices. Consultation fees remain Receptionist-only.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {safeReturnTo && (
            <button
              type="button"
              onClick={() => navigate(safeReturnTo)}
              className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Patient</span>
            </button>
          )}
          {activeTab !== 'new' && (
            <button
              onClick={() => fetchBills(activeTab)}
              className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          )}
          {activeTab === 'new' ? (
            <button
              type="button"
              onClick={() => {
                const formEl = document.getElementById('pro-billing-form');
                if (formEl) formEl.requestSubmit();
              }}
              disabled={submitting || isDiscountOverSubtotal || patientLookup.loading || (patientLookup.error && !!form.patient_id) || isPackageAlreadyBilled}
              className="flex items-center gap-1.5 px-4 py-2 btn-brand-gradient font-bold text-xs rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
              title="Save & Generate Bill"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{submitting ? 'Creating Bill...' : '+ Save & Generate Bill'}</span>
            </button>
          ) : (
            <button
              onClick={() => handleTabChange('new')}
              className="flex items-center gap-1.5 px-4 py-2 btn-brand-gradient font-bold text-xs rounded-xl shadow-xs transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+ Create New Bill</span>
            </button>
          )}
        </div>
      </div>

      {/* Tabs Navigation */}
      <div className="flex items-center gap-1.5 overflow-x-auto bg-white p-2.5 rounded-2xl border border-slate-200/80 shadow-xs">
        {[
          { id: 'new', label: '+ New Bill Form', icon: Plus },
          { id: 'pending', label: 'Pending Bills', icon: Clock },
          { id: 'partial-due', label: 'Partial / Due Bills', icon: ArrowDownRight },
          { id: 'paid', label: 'Paid Bills', icon: ShieldCheck },
          { id: 'history', label: 'All Invoices History', icon: History },
          { id: 'reports', label: 'Operational Reports', icon: BarChart3 },
        ].map(tab => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              onClick={() => handleTabChange(tab.id)}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                activeTab === tab.id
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

      {/* VIEW 1: New Bill Form */}
      {activeTab === 'new' && (
        <form id="pro-billing-form" onSubmit={handleCreateBill} className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-xs space-y-6">
          <div className="border-b border-slate-100 pb-4">
            <h2 className="text-base font-black text-[#1565C0] flex items-center gap-2">
              <span className="w-1.5 h-4 rounded-full bg-[#D32F2F]"></span>
              <span>Generate Patient Bill</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Totals and dues are calculated server-side based on authorized bill items and discounts.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1 relative" ref={dropdownRef}>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <span>Patient Search &amp; ID</span>
                  <span className="text-red-500">*</span>
                  {patientLookup.patient && (
                    <span className="text-[10px] text-emerald-600 font-bold flex items-center gap-0.5">
                      <CheckCircle className="w-3 h-3" /> Verified ID #{patientLookup.patient.patient_id}
                    </span>
                  )}
                </label>
                {form.patient_id && (
                  <button
                    type="button"
                    onClick={() => verifyPatient(form.patient_id)}
                    className="text-[10px] font-bold text-[#1565C0] hover:underline cursor-pointer"
                  >
                    Re-verify
                  </button>
                )}
              </div>

              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                  <Search className="w-3.5 h-3.5 text-[#1565C0]" />
                </div>

                <input
                  ref={searchInputRef}
                  type="text"
                  required
                  value={patientSearchTerm || form.patient_id}
                  onChange={e => {
                    const val = e.target.value;
                    setPatientSearchTerm(val);
                    setForm(prev => ({ ...prev, patient_id: val }));
                    setIsSelectorOpen(true);
                    if (!val) {
                      setPatientLookup({ loading: false, patient: null, error: null });
                      setAvailablePackages([]);
                      setPrescribedTreatments([]);
                      setSearchResults([]);
                    }
                  }}
                  onFocus={() => {
                    setIsSelectorOpen(true);
                    loadPatients(patientSearchTerm);
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setIsSelectorOpen(false);
                      const val = patientSearchTerm || form.patient_id;
                      if (val) verifyPatient(val);
                    }
                  }}
                  onBlur={() => {
                    const val = form.patient_id || patientSearchTerm;
                    if (val && !patientLookup.patient && !isSelectorOpen) {
                      verifyPatient(val);
                    }
                  }}
                  placeholder="Search by ID (e.g. 4), REG No, or Name..."
                  className={`w-full pl-9 pr-16 py-2 text-xs rounded-xl border bg-white outline-none transition font-medium ${
                    patientLookup.error
                      ? 'border-red-400 bg-red-50/20 focus:border-red-500'
                      : patientLookup.patient
                      ? 'border-emerald-400 bg-emerald-50/10 focus:border-emerald-500'
                      : 'border-slate-200 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20'
                  }`}
                />

                <div className="absolute inset-y-0 right-0 pr-2.5 flex items-center gap-1">
                  {patientLookup.loading || isSearchingPatients ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#1565C0]" />
                  ) : (patientSearchTerm || form.patient_id) ? (
                    <button
                      type="button"
                      onClick={() => {
                        setPatientSearchTerm('');
                        setForm(prev => ({ ...prev, patient_id: '' }));
                        setPatientLookup({ loading: false, patient: null, error: null });
                        setAvailablePackages([]);
                        setPrescribedTreatments([]);
                        setSearchResults([]);
                        setIsSelectorOpen(false);
                        searchInputRef.current?.focus();
                      }}
                      className="p-1 hover:bg-slate-100 rounded-full text-slate-400 hover:text-red-500 transition cursor-pointer"
                      title="Clear search"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      if (!isSelectorOpen) {
                        setIsSelectorOpen(true);
                        loadPatients(patientSearchTerm);
                        searchInputRef.current?.focus();
                      } else {
                        setIsSelectorOpen(false);
                      }
                    }}
                    className="p-1 hover:bg-slate-100 rounded-full text-slate-400 transition cursor-pointer"
                  >
                    <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${isSelectorOpen ? 'rotate-180 text-[#1565C0]' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Search Results Dropdown */}
              {isSelectorOpen && (
                <div className="absolute left-0 right-0 top-full mt-1.5 bg-white rounded-xl border border-slate-200 shadow-2xl z-50 overflow-hidden flex flex-col max-h-60">
                  <div className="overflow-y-auto flex-1 divide-y divide-slate-100">
                    {isSearchingPatients ? (
                      <div className="p-3 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                        <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#1565C0]" />
                        <span>Searching database...</span>
                      </div>
                    ) : searchResults.length === 0 ? (
                      <div className="p-3 text-center text-xs text-slate-400">
                        {patientSearchTerm ? `No patients matching "${patientSearchTerm}"` : 'Type patient ID, name, or phone to search...'}
                      </div>
                    ) : (
                      searchResults.map(pt => (
                        <button
                          key={pt.patient_id}
                          type="button"
                          onClick={() => handleSelectPatient(pt)}
                          className="w-full text-left p-2.5 hover:bg-blue-50/70 transition flex items-center justify-between gap-2 text-xs cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 truncate flex items-center gap-1.5">
                              <User className="w-3 h-3 text-[#1565C0] shrink-0" />
                              <span>{pt.full_name || pt.patient_name}</span>
                            </div>
                            <div className="text-[10px] text-slate-500 font-mono flex items-center gap-2 mt-0.5">
                              <span>ID: #{pt.patient_id}</span>
                              {pt.registration_id && <span>• {pt.registration_id}</span>}
                              {pt.mobile_number && <span>• {pt.mobile_number}</span>}
                            </div>
                          </div>
                          <span className="text-[10px] font-bold text-[#1565C0] bg-blue-50 px-2 py-0.5 rounded-md shrink-0 border border-blue-200/60">
                            Select
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}

              {patientLookup.patient && (
                <div className="mt-1.5 p-2 bg-emerald-50 rounded-lg border border-emerald-200 text-[11px] text-emerald-800 flex items-center justify-between">
                  <span className="font-bold flex items-center gap-1 truncate">
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span className="truncate">{patientLookup.patient.full_name}</span>
                  </span>
                  <span className="font-mono text-[10px] text-emerald-700 shrink-0 ml-1">
                    {patientLookup.patient.registration_id || `ID #${patientLookup.patient.patient_id}`}
                  </span>
                </div>
              )}

              {patientLookup.error && (
                <div className="mt-1.5 p-2 bg-red-50 rounded-lg border border-red-200 text-[11px] text-red-800 flex items-center gap-1.5 font-bold">
                  <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                  <span>{patientLookup.error}</span>
                </div>
              )}
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">
                Doctor ID <span className="text-red-500">*</span>
              </label>
              <input
                type="number"
                required
                value={form.doctor_id}
                onChange={e => setForm({ ...form, doctor_id: e.target.value })}
                placeholder="Doctor ID..."
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none font-mono"
              />
              <p className="text-[10px] text-slate-400 mt-1">
                {consultingDoctor?.doctor_name
                  ? `Consulting: Dr. ${consultingDoctor.doctor_name}`
                  : 'Attributed consulting doctor'}
              </p>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">
                Bill Category <span className="text-red-500">*</span>
              </label>
              <select
                value={form.bill_type}
                onChange={e => setForm({ ...form, bill_type: e.target.value })}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none bg-white font-medium"
              >
                <option value="treatment">Treatment Charges (treatment)</option>
                <option value="package">Package / Plan Charges (package)</option>
                <option value="other">Other Hospital Services (other)</option>
              </select>
              <p className="text-[10px] text-slate-400 mt-1">Consultation fee is handled by Receptionist only.</p>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">
                Linked Package (Optional)
              </label>
              {availablePackages.length > 0 ? (
                <select
                  value={form.package_id}
                  onChange={e => handlePackageSelect(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none bg-white font-medium"
                >
                  <option value="">-- None (Standard Bill) --</option>
                  {availablePackages.map(pkg => (
                    <option key={pkg.package_id} value={pkg.package_id}>
                      #{pkg.package_id}: {pkg.package_name} ({formatCurrency(pkg.final_amount)}) [{(pkg.billing_status || pkg.status).toUpperCase()}]
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="number"
                  value={form.package_id}
                  onChange={e => handlePackageSelect(e.target.value)}
                  placeholder="Linked Package ID..."
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none font-mono"
                />
              )}
              <p className="text-[10px] text-slate-400 mt-1">
                {availablePackages.length > 0
                  ? `${availablePackages.length} package(s) enrolled for this patient`
                  : patientLookup.patient
                  ? 'No packages enrolled for this patient'
                  : 'Enter patient ID to list their packages'}
              </p>
            </div>
          </div>

          {/* Linked Package Authoritative Details Card */}
          {selectedPackageObj && (
            <div className="p-4 bg-gradient-to-r from-blue-50/90 to-indigo-50/90 border border-blue-200 rounded-2xl space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#1565C0] text-white flex items-center justify-center shadow-xs">
                    <Package className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="text-sm font-black text-slate-900">{selectedPackageObj.package_name}</h4>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-blue-100 text-blue-800 border border-blue-200">
                        {selectedPackageObj.package_type}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Package #{selectedPackageObj.package_id} • Validity: {selectedPackageObj.from_date} to {selectedPackageObj.to_date}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {selectedPackageObj.billing_status === 'unbilled' || !selectedPackageObj.billing_status ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                      <CheckCircle className="w-3 h-3" />
                      <span>Ready for Invoicing</span>
                    </span>
                  ) : (
                    <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase border ${
                      selectedPackageObj.billing_status === 'paid'
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                        : selectedPackageObj.billing_status === 'partially_paid'
                        ? 'bg-amber-100 text-amber-800 border-amber-300'
                        : 'bg-blue-100 text-blue-800 border-blue-300'
                    }`}>
                      <AlertCircle className="w-3 h-3" />
                      <span>{selectedPackageObj.billing_status.replace('_', ' ')}</span>
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => handlePackageSelect('')}
                    className="text-xs font-bold text-red-600 hover:text-red-700 hover:underline px-2 py-1 cursor-pointer"
                  >
                    Deselect Package
                  </button>
                </div>
              </div>

              {/* Duplicate invoice warning banner */}
              {isPackageAlreadyBilled && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2 text-xs text-red-800 font-bold">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                    <span>
                      Already billed: Package #{selectedPackageObj.package_id} is invoiced under #{selectedPackageObj.invoice_number || selectedPackageObj.invoice_id} (Status: {selectedPackageObj.billing_status} • Paid: {formatCurrency(selectedPackageObj.paid_amount || 0)} | Due: {formatCurrency(selectedPackageObj.due_amount || 0)}).
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {Number(selectedPackageObj.due_amount || 0) > 0.01 && selectedPackageObj.invoice_id && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const bRes = await proApi.getBillDetails(selectedPackageObj.invoice_id);
                            if (bRes?.success && bRes.data) {
                              setPaymentModalBill(bRes.data);
                              setShowPaymentModal(true);
                            }
                          } catch {
                            showToast('Failed to open invoice payment modal', 'error');
                          }
                        }}
                        className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold cursor-pointer shadow-xs transition"
                      >
                        Collect Remaining Due
                      </button>
                    )}
                    {selectedPackageObj.invoice_id && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedInvoiceId(selectedPackageObj.invoice_id);
                          setShowInvoiceModal(true);
                        }}
                        className="px-3 py-1.5 bg-[#1565C0] hover:bg-blue-800 text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer shadow-xs transition"
                      >
                        <Receipt className="w-3.5 h-3.5" />
                        <span>View Invoice #{selectedPackageObj.invoice_number}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Authoritative pricing breakdown cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-blue-200/60 text-xs">
                <div className="p-2.5 bg-white/90 rounded-xl border border-blue-100">
                  <span className="text-[10px] text-slate-500 block font-semibold uppercase">Package Price</span>
                  <span className="font-bold text-slate-800 font-mono text-sm">{formatCurrency(selectedPackageObj.package_amount)}</span>
                </div>
                <div className="p-2.5 bg-white/90 rounded-xl border border-blue-100">
                  <span className="text-[10px] text-slate-500 block font-semibold uppercase">Enrolled Discount</span>
                  <span className="font-bold text-emerald-700 font-mono text-sm">-{formatCurrency(selectedPackageObj.discount_amount || 0)}</span>
                </div>
                <div className="p-2.5 bg-white/90 rounded-xl border border-blue-100">
                  <span className="text-[10px] text-slate-500 block font-semibold uppercase">Net Invoiced Total</span>
                  <span className="font-black text-[#D32F2F] font-mono text-sm">{formatCurrency(selectedPackageObj.final_amount)}</span>
                </div>
                <div className="p-2.5 bg-white/90 rounded-xl border border-blue-100">
                  <span className="text-[10px] text-slate-500 block font-semibold uppercase">Prescription Meds</span>
                  <span className="font-bold text-slate-700 text-xs flex items-center gap-1 mt-0.5">
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Covered in Package</span>
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 text-[11px] text-slate-600 font-medium pt-1">
                <Info className="w-3.5 h-3.5 text-[#1565C0] shrink-0" />
                <span>Package billing charges a single package fee. Prescription medicines are clinical items covered by this package and are not billed separately.</span>
              </div>
            </div>
          )}

          {/* Doctor Prescribed Treatments — Current Visit Only */}
          {prescribedTreatments.length > 0 && (
            <div className="p-4 bg-blue-50/80 border border-blue-200 rounded-2xl space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-xs font-black text-[#1565C0] flex items-center gap-1.5">
                  <Stethoscope className="w-4 h-4 text-[#1565C0]" />
                  <span>
                    Current Visit Prescribed Treatments ({prescribedTreatments.length})
                    {currentVisitInfo?.appointment_date ? ` · ${currentVisitInfo.appointment_date}` : ''}
                  </span>
                </span>
                <div className="flex items-center gap-3">
                  {consultingDoctor?.doctor_name && (
                    <span className="text-[11px] text-slate-600 font-medium">
                      By: <strong>Dr. {consultingDoctor.doctor_name}</strong>
                    </span>
                  )}
                  {prescribedTreatments.filter(tp => tp.billing_status !== 'billed').length > 0 && (
                    <button type="button" onClick={selectAllPlans} className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer">
                      Select All
                    </button>
                  )}
                  {selectedPlanIds.length > 0 && (
                    <button type="button" onClick={clearPlanSelections} className="text-[11px] font-bold text-red-600 hover:underline cursor-pointer">
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <p className="text-xs text-slate-600">
                Showing current visit items only. Check the plans to include in ONE consolidated bill.
              </p>
              <div className="space-y-2">
                {prescribedTreatments.map(tp => {
                  const isAlreadyBilled = tp.billing_status === 'billed' || tp.is_billed;
                  const isChecked = selectedPlanIds.includes(tp.treatment_id);
                  return (
                    <label
                      key={tp.treatment_id}
                      className={`flex items-center gap-3 p-2.5 rounded-xl border cursor-pointer transition select-none ${
                        isAlreadyBilled
                          ? 'bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed'
                          : isChecked
                          ? 'bg-emerald-50 border-emerald-400 shadow-xs'
                          : 'bg-white border-blue-200 hover:border-blue-400 hover:bg-blue-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={isAlreadyBilled}
                        onChange={() => !isAlreadyBilled && toggleTreatmentPlan(tp)}
                        className="w-4 h-4 accent-emerald-600 flex-shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-bold text-slate-900 truncate">{tp.treatment_name}</p>
                        <p className="text-[11px] text-slate-500 capitalize">{tp.treatment_type} · {tp.duration} {tp.duration_unit}</p>
                      </div>
                      {isAlreadyBilled ? (
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-300 px-2 py-0.5 rounded-full flex-shrink-0">
                          Already billed{tp.billed_in_bill_number ? ` (#${tp.billed_in_bill_number})` : ''}
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-300 px-2 py-0.5 rounded-full flex-shrink-0">AWAITING</span>
                      )}
                    </label>
                  );
                })}
              </div>
              {selectedPlanIds.length > 0 && (
                <p className="text-xs text-emerald-700 font-bold flex items-center gap-1.5">
                  <CheckCircle className="w-3.5 h-3.5" />
                  {selectedPlanIds.length} plan(s) selected — set price per line item in the section below
                </p>
              )}
            </div>
          )}

          {/* Previous Visits History (Collapsed by default, strictly read-only with opt-in Add only for genuinely unbilled old items) */}
          {previousVisits.length > 0 && (
            <div className="border border-slate-200 rounded-2xl bg-slate-50/70 overflow-hidden">
              <button
                type="button"
                onClick={() => setHistoryExpanded(prev => !prev)}
                className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-slate-100/80 transition cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <History className="w-4 h-4 text-slate-600" />
                  <span className="text-xs font-bold text-slate-800">
                    Previous visits history ({previousVisits.length})
                  </span>
                  {previousVisits.some(v => v.has_unbilled_items) ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                      Has Unbilled Item(s)
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-700">
                      Read-Only
                    </span>
                  )}
                </div>
                <ChevronDown className={`w-4 h-4 text-slate-500 transition-transform ${historyExpanded ? 'rotate-180' : ''}`} />
              </button>

              {historyExpanded && (
                <div className="p-4 pt-2 space-y-3 border-t border-slate-200 bg-white text-xs">
                  <p className="text-[11px] text-slate-500">
                    Items from previous visits are NEVER auto-added to a new bill. Already-billed or partially-paid items cannot be billed again; genuinely unbilled items may be added explicitly below.
                  </p>
                  {previousVisits.map(visit => {
                    const rxList = visit.prescription?.items || [];
                    const tpList = visit.treatment_plans || [];
                    const pkgList = visit.packages || [];
                    const vBills = visit.bills || [];
                    return (
                      <div key={visit.appointment_id} className="p-3 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-200">
                          <div>
                            <span className="font-bold text-slate-800">
                              Visit #{visit.appointment_id} • {visit.appointment_date || '-'}
                            </span>
                            <span className="text-slate-500 ml-2">
                              {visit.doctor_name ? `Dr. ${visit.doctor_name}` : 'Doctor'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {vBills.length === 0 ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                No Visit Bill
                              </span>
                            ) : (
                              vBills.map(vb => (
                                <span
                                  key={vb.bill_id}
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                    vb.payment_status === 'paid'
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : 'bg-amber-50 text-amber-800 border border-amber-200'
                                  }`}
                                >
                                  #{vb.bill_number}: {vb.payment_status === 'paid' ? 'Paid' : `Paid ${formatCurrency(vb.paid_amount)} / Due ${formatCurrency(vb.due_amount)}`}
                                </span>
                              ))
                            )}
                          </div>
                        </div>

                        {tpList.length === 0 && rxList.length === 0 && pkgList.length === 0 && (
                          <p className="text-[11px] text-slate-400 italic">No treatment plans, prescriptions, or packages recorded on this visit.</p>
                        )}

                        {/* Previous Visit Treatment Plans */}
                        {tpList.map(tp => {
                          const isBilled = tp.billing_status === 'billed' || tp.is_billed;
                          const isAddedNow = form.items.some(it => Number(it.treatment_plan_id) === Number(tp.treatment_id));
                          return (
                            <div key={`tp-${tp.treatment_id}`} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white border border-slate-200">
                              <div>
                                <span className="text-[10px] font-bold uppercase text-emerald-700 mr-1.5">[Treatment]</span>
                                <span className="font-semibold text-slate-800">{tp.treatment_name}</span>
                              </div>
                              {isBilled ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200 shrink-0">
                                  Already billed{tp.billed_in_bill_number ? ` (#${tp.billed_in_bill_number})` : ''}
                                </span>
                              ) : (
                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">Unbilled</span>
                                  <button
                                    type="button"
                                    disabled={isAddedNow}
                                    onClick={() => handleAddHistoryItemToBill('treatment_plan', tp)}
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#1565C0] hover:bg-[#0D47A1] text-white disabled:bg-slate-200 disabled:text-slate-500 cursor-pointer disabled:cursor-not-allowed transition"
                                  >
                                    {isAddedNow ? 'Added' : 'Add to this bill'}
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}

                        {/* Previous Visit Prescription Items */}
                        {rxList.map(rxIt => {
                          const isBilled = Boolean(rxIt.is_billed);
                          const isAddedNow = form.items.some(it => Number(it.rx_item_id) === Number(rxIt.id));
                          return (
                            <div key={`rx-${rxIt.id}`} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white border border-slate-200">
                              <div>
                                <span className="text-[10px] font-bold uppercase text-[#1565C0] mr-1.5">[Medicine]</span>
                                <span className="font-semibold text-slate-800">{rxIt.medicine_name}</span>
                                <span className="text-slate-400 text-[11px] ml-1.5">({rxIt.dosage || '-'} · Qty {rxIt.quantity || 1})</span>
                              </div>
                              {isBilled ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200 shrink-0">
                                  Already billed{rxIt.billed_in_bill_number ? ` (#${rxIt.billed_in_bill_number})` : ''}
                                </span>
                              ) : (
                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">Unbilled</span>
                                  <button
                                    type="button"
                                    disabled={isAddedNow}
                                    onClick={() => handleAddHistoryItemToBill('rx_item', rxIt)}
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#1565C0] hover:bg-[#0D47A1] text-white disabled:bg-slate-200 disabled:text-slate-500 cursor-pointer disabled:cursor-not-allowed transition"
                                  >
                                    {isAddedNow ? 'Added' : 'Add to this bill'}
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}

                        {/* Previous Visit Multi-Session Packages */}
                        {pkgList.map(pk => (
                          <div key={`pk-${pk.package_id}`} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white border border-slate-200">
                            <div>
                              <span className="text-[10px] font-bold uppercase text-purple-700 mr-1.5">[Package]</span>
                              <span className="font-semibold text-slate-800">{pk.package_name}</span>
                              <span className="text-slate-500 text-[11px] ml-2">({formatCurrency(pk.final_amount)})</span>
                            </div>
                            {pk.already_billed ? (
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                                  Already billed · Paid: {formatCurrency(pk.paid_amount)} | Due: {formatCurrency(pk.due_amount)}
                                </span>
                                {Number(pk.due_amount || 0) > 0.01 && pk.invoice_id && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      try {
                                        const bRes = await proApi.getBillDetails(pk.invoice_id);
                                        if (bRes?.success && bRes.data) {
                                          setPaymentModalBill(bRes.data);
                                          setShowPaymentModal(true);
                                        }
                                      } catch {
                                        showToast('Could not load invoice for payment', 'error');
                                      }
                                    }}
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer transition"
                                  >
                                    Collect Payment
                                  </button>
                                )}
                              </div>
                            ) : (
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">Unbilled</span>
                                <button
                                  type="button"
                                  onClick={() => handlePackageSelect(String(pk.package_id))}
                                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#1565C0] hover:bg-[#0D47A1] text-white cursor-pointer transition"
                                >
                                  Add Package to Bill
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}



          {/* Dynamic Bill Items Section */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#1565C0]"></span>
                <span>Bill Items ({form.items.length})</span>
                {selectedPackageObj && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200 uppercase flex items-center gap-1">
                    <Lock className="w-2.5 h-2.5" />
                    <span>Package Locked</span>
                  </span>
                )}
              </h3>
              <button
                type="button"
                onClick={addItem}
                disabled={!!selectedPackageObj}
                className="flex items-center gap-1 text-xs text-[#1565C0] hover:text-[#0D47A1] font-bold hover:underline cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Add Another Line Item</span>
              </button>
            </div>

            <div className="space-y-2">
              {form.items.map((it, idx) => (
                <div key={idx} className={`flex flex-col sm:flex-row items-center gap-2 p-3 rounded-xl border ${
                  selectedPackageObj ? 'bg-blue-50/40 border-blue-200' : 'bg-slate-50 border-slate-200/80'
                }`}>
                  <div className="flex-1 w-full sm:w-auto">
                    <input
                      type="text"
                      required
                      placeholder="Item name / service description..."
                      value={it.item_name}
                      readOnly={!!selectedPackageObj}
                      onChange={e => updateItem(idx, 'item_name', e.target.value)}
                      className={`w-full px-3 py-1.5 text-xs rounded-lg border outline-none ${
                        selectedPackageObj ? 'bg-slate-100 border-slate-200 text-slate-700 cursor-not-allowed font-medium' : 'border-slate-200 bg-white focus:border-[#1565C0]'
                      }`}
                    />
                  </div>

                  <div className="w-full sm:w-40">
                    <select
                      value={it.charge_type}
                      disabled={!!selectedPackageObj}
                      onChange={e => updateItem(idx, 'charge_type', e.target.value)}
                      className={`w-full px-2 py-1.5 text-xs rounded-lg border outline-none font-medium ${
                        selectedPackageObj ? 'bg-slate-100 border-slate-200 text-slate-700 cursor-not-allowed' : 'border-slate-200 bg-white focus:border-[#1565C0]'
                      }`}
                    >
                      {chargeTypesList.length > 0 ? (
                        <>
                          {chargeTypesList.map(ct => (
                            <option key={ct.id || ct.name} value={ct.name}>{ct.name}</option>
                          ))}
                          {/* Preserve historical value if not in active list */}
                          {it.charge_type && !chargeTypesList.some(ct => ct.name === it.charge_type) && (
                            <option value={it.charge_type}>{it.charge_type}</option>
                          )}
                        </>
                      ) : (
                        <>
                          <option value="Treatment">Treatment</option>
                          <option value="Package">Package</option>
                          <option value="Procedure">Procedure</option>
                          <option value="Investigation">Investigation</option>
                          <option value="Medicine">Medicine</option>
                          <option value="Service">Service</option>
                          <option value="General Charge">General Charge</option>
                        </>
                      )}
                    </select>
                  </div>

                  <div className="w-full sm:w-20">
                    <input
                      type="number"
                      required
                      min="1"
                      placeholder="Qty"
                      value={it.quantity}
                      readOnly={!!selectedPackageObj}
                      onChange={e => updateItem(idx, 'quantity', e.target.value)}
                      className={`w-full px-2 py-1.5 text-xs rounded-lg border text-center font-mono outline-none ${
                        selectedPackageObj ? 'bg-slate-100 border-slate-200 text-slate-700 cursor-not-allowed' : 'border-slate-200 bg-white focus:border-[#1565C0]'
                      }`}
                    />
                  </div>

                  <div className="w-full sm:w-32">
                    <input
                      type="number"
                      required
                      min="0"
                      step="0.01"
                      placeholder="Unit Price (₹)"
                      value={it.unit_price}
                      readOnly={!!selectedPackageObj}
                      onChange={e => updateItem(idx, 'unit_price', e.target.value)}
                      className={`w-full px-3 py-1.5 text-xs rounded-lg border text-right font-mono outline-none ${
                        selectedPackageObj ? 'bg-slate-100 border-slate-200 text-slate-700 cursor-not-allowed font-bold' : 'border-slate-200 bg-white focus:border-[#1565C0]'
                      }`}
                    />
                  </div>

                  <div className="w-full sm:w-28 text-right font-mono text-xs font-bold text-slate-700 pr-2">
                    {formatCurrency((parseFloat(it.unit_price || 0) * parseInt(it.quantity || 1)))}
                  </div>

                  <button
                    type="button"
                    onClick={() => removeItem(idx)}
                    disabled={form.items.length <= 1 || !!selectedPackageObj}
                    className="p-1.5 text-slate-400 hover:text-red-600 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                    title="Remove item"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>

            {selectedPackageObj && (
              <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl flex items-center gap-2 text-xs text-blue-900 font-medium">
                <Lock className="w-4 h-4 text-blue-600 shrink-0" />
                <span>Authoritative Package Line Item: Package pricing and single line item are enforced by the enrolled package agreement. Clinical prescription medicines are covered and not billed separately.</span>
              </div>
            )}
          </div>

          {/* Dedicated Referral Reward Coupon Section */}
          {form.patient_id && patientLookup.patient && (
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center border border-blue-200">
                    <Ticket className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-slate-900 tracking-tight flex items-center gap-2">
                      <span>Referral Reward Coupon</span>
                      {selectedCoupon && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 uppercase tracking-wider">
                          Applied
                        </span>
                      )}
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Reward coupons earned by {patientLookup.patient.full_name} for introducing new patients
                    </p>
                  </div>
                </div>

                {patientCoupons.length > 0 && (
                  <div className="text-right">
                    <span className="text-[11px] font-bold text-blue-700 bg-blue-50 px-2.5 py-1 rounded-xl border border-blue-200">
                      {patientCoupons.filter(c => c.eligible_for_use).length} of {patientCoupons.length} Available
                    </span>
                  </div>
                )}
              </div>

              {loadingCoupons ? (
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-500 flex items-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-600" />
                  <span>Checking patient coupon wallet...</span>
                </div>
              ) : patientCoupons.length === 0 ? (
                <div className="p-3 bg-slate-50/70 rounded-xl border border-slate-200 text-xs text-slate-400 text-center">
                  No referral reward coupons available for this patient.
                </div>
              ) : (
                <div className="space-y-3 pt-1">
                  {!selectedCoupon ? (
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1.5">
                        Select Referral Coupon ▼
                      </label>
                      <select
                        value=""
                        onChange={(e) => {
                          const cId = parseInt(e.target.value, 10);
                          const found = patientCoupons.find(c => c.id === cId);
                          if (found) {
                            if (!found.eligible_for_use) {
                              showToast(`Coupon ${found.coupon_code} is ${found.ineligible_reason || 'not eligible for use'}`, 'warning');
                              return;
                            }
                            setSelectedCoupon(found);
                            showToast(`Referral coupon ${found.coupon_code} applied to bill!`, 'success');
                          }
                        }}
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none font-medium text-slate-800 cursor-pointer"
                      >
                        <option value="">-- Choose an eligible referral coupon --</option>
                        {patientCoupons.map((c) => (
                          <option
                            key={c.id}
                            value={c.id}
                            disabled={!c.eligible_for_use}
                          >
                            {c.coupon_code} — Referred: {c.referred_patient_name || 'Open Referral'} — {c.discount_type === 'percentage' ? `${c.discount_value}%` : `₹${parseFloat(c.discount_value).toLocaleString('en-IN')}`} {!c.eligible_for_use ? `(${c.ineligible_reason})` : ''}
                          </option>
                        ))}
                      </select>
                      <p className="text-[10px] text-slate-400 mt-1">
                        Coupons are ordered latest referral first. Only one coupon can be applied per bill.
                      </p>
                    </div>
                  ) : (
                    <div className="p-3.5 bg-blue-50/70 border border-blue-200 rounded-xl flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold shadow-xs">
                          <CheckCircle className="w-4.5 h-4.5" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-black text-blue-900 text-xs bg-white px-2 py-0.5 rounded-lg border border-blue-200 shadow-2xs">
                              {selectedCoupon.coupon_code}
                            </span>
                            <span className="text-xs font-black text-emerald-700">
                              {selectedCoupon.discount_type === 'percentage' 
                                ? `${selectedCoupon.discount_value}% OFF` 
                                : `₹${parseFloat(selectedCoupon.discount_value).toLocaleString('en-IN')} OFF`}
                            </span>
                          </div>
                          <div className="text-[11px] text-blue-800 mt-0.5">
                            Referred: <span className="font-bold">{selectedCoupon.referred_patient_name || 'Open Referral'}</span>
                            {selectedCoupon.referred_patient_uhid && (
                              <span className="text-slate-500 ml-1 font-mono">({selectedCoupon.referred_patient_uhid})</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCoupon(null);
                          setForm(prev => ({ ...prev, discount_amount: '0' }));
                          showToast('Coupon removed from bill', 'info');
                        }}
                        className="px-3 py-1.5 text-xs font-bold text-red-600 hover:text-red-700 hover:bg-red-50 rounded-xl border border-red-200 transition-colors cursor-pointer flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove Coupon</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Server Error Alert */}
          {serverError && (
            <div className="p-3.5 bg-red-50 text-red-800 text-xs rounded-xl border border-red-200 flex items-center gap-2.5 font-bold">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              <span>{serverError}</span>
            </div>
          )}

          {/* Calculations Preview Summary */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 max-w-sm ml-auto space-y-2.5 text-xs">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal:</span>
              <span className="font-mono font-bold">{formatCurrency(previewSubtotal)}</span>
            </div>

            {selectedPackageObj ? (
              <div className="flex items-center justify-between text-slate-700 bg-blue-50/80 p-2.5 rounded-xl border border-blue-200">
                <div>
                  <span className="font-bold text-[#1565C0] flex items-center gap-1 text-xs">
                    <Package className="w-3.5 h-3.5" />
                    <span>Package Enrolled Discount:</span>
                  </span>
                  <span className="text-[10px] text-slate-500 block">
                    Authoritative package agreement discount
                  </span>
                </div>
                <span className="font-mono font-black text-emerald-700 text-sm">
                  -{formatCurrency(selectedPackageObj.discount_amount || 0)}
                </span>
              </div>
            ) : selectedCoupon ? (
              <div className="flex items-center justify-between text-slate-700 bg-emerald-50/80 p-2.5 rounded-xl border border-emerald-200">
                <div>
                  <span className="font-bold text-emerald-800 flex items-center gap-1 text-xs">
                    <Ticket className="w-3.5 h-3.5" />
                    <span>Referral Discount:</span>
                  </span>
                  <span className="text-[10px] text-emerald-600 font-mono block">
                    {selectedCoupon.coupon_code} (Referred: {selectedCoupon.referred_patient_name || 'Referral'})
                  </span>
                </div>
                <span className="font-mono font-black text-emerald-700 text-sm">
                  -₹{previewDiscount.toLocaleString('en-IN')}
                </span>
              </div>
            ) : (
              <div className="flex items-center justify-between text-slate-600">
                <span>Discount Amount:</span>
                <div className="w-28">
                  <input
                    type="number"
                    min="0"
                    max={previewSubtotal}
                    step="0.01"
                    value={form.discount_amount}
                    onChange={e => setForm({ ...form, discount_amount: e.target.value })}
                    className={`w-full px-2 py-1 text-xs border rounded-lg text-right font-mono outline-none bg-white ${
                      isDiscountOverSubtotal ? 'border-red-400 text-red-600' : 'border-slate-200 focus:border-[#1565C0]'
                    }`}
                  />
                </div>
              </div>
            )}

            {isDiscountOverSubtotal && (
              <div className="p-1.5 bg-red-50 text-red-700 text-[10px] rounded-lg border border-red-200 font-bold flex items-center gap-1">
                <AlertCircle className="w-3 h-3 text-red-600 shrink-0" />
                <span>Discount cannot exceed subtotal</span>
              </div>
            )}

            <div className="border-t border-slate-200 pt-2 flex justify-between font-black text-slate-900 text-sm">
              <span className="text-slate-900">Estimated Total:</span>
              <span className="text-[#D32F2F] font-mono font-black text-base">{formatCurrency(previewTotal)}</span>
            </div>
            <p className="text-[10px] text-slate-400 italic">
              Note: Final amount is verified and committed server-side.
            </p>
          </div>

          <div className="flex justify-end gap-2 pt-4 border-t border-slate-100">
            {safeReturnTo && (
              <button
                type="button"
                onClick={() => navigate(safeReturnTo)}
                className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Cancel &amp; Return</span>
              </button>
            )}
            <button
              type="submit"
              disabled={submitting || isDiscountOverSubtotal || patientLookup.loading || (patientLookup.error && !!form.patient_id) || isPackageAlreadyBilled}
              className="px-6 py-2.5 btn-brand-gradient font-bold text-xs rounded-xl shadow-md transition disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
            >
              <Receipt className="w-4 h-4" />
              <span>{submitting ? 'Generating Invoice...' : isPackageAlreadyBilled ? 'Cannot Invoice (Already Billed)' : 'Generate Bill Invoice'}</span>
            </button>
          </div>
        </form>
      )}

      {/* VIEWS 2 to 5: Tables (Pending, Paid, Partial, History) */}
      {activeTab !== 'new' && activeTab !== 'reports' && (
        <>
          {loading ? (
            <LoadingSpinner label={`Loading ${activeTab} bills...`} />
          ) : bills.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center shadow-xs">
              <Receipt className="w-10 h-10 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-bold text-slate-600">No {activeTab} invoices found</p>
              <p className="text-xs text-slate-400 mt-1">Invoices appear here once created.</p>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <tr>
                      <th className="py-3.5 px-4">Invoice #</th>
                      <th className="py-3.5 px-4">Patient</th>
                      <th className="py-3.5 px-4">Type</th>
                      <th className="py-3.5 px-4">Final Amount</th>
                      <th className="py-3.5 px-4">Paid</th>
                      <th className="py-3.5 px-4">Remaining Due</th>
                      <th className="py-3.5 px-4">Status</th>
                      <th className="py-3.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bills.map(b => {
                      const totalAmt = parseFloat(b.total_amount || b.final_amount || 0);
                      const paidAmt = parseFloat(b.paid_amount || 0);
                      const dueAmt = Math.max(0, totalAmt - paidAmt);
                      const isFullyPaid = dueAmt <= 0;

                      return (
                        <tr key={b.bill_id} className="hover:bg-slate-50/70 transition">
                          <td className="py-3.5 px-4 font-mono font-bold text-slate-900">
                            {b.bill_number}
                          </td>
                          <td className="py-3.5 px-4">
                            <Link
                              to={`/pro/patients/${b.patient_id}`}
                              className="font-bold text-[#1565C0] hover:underline"
                            >
                              {b.patient_name || `Patient #${b.patient_id}`}
                            </Link>
                          </td>
                          <td className="py-3.5 px-4">
                            <div className="flex flex-col items-start gap-1">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 capitalize">
                                {b.bill_type}
                              </span>
                              {b.package_name && (
                                <span className="text-[10px] text-[#1565C0] font-bold flex items-center gap-1">
                                  <Package className="w-3 h-3" />
                                  <span>{b.package_name}</span>
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 font-mono font-bold text-slate-900">
                            {formatCurrency(totalAmt)}
                          </td>
                          <td className="py-3.5 px-4 font-mono font-bold text-emerald-700">
                            {formatCurrency(paidAmt)}
                          </td>
                          <td className="py-3.5 px-4 font-mono font-bold text-red-600">
                            {formatCurrency(dueAmt)}
                          </td>
                          <td className="py-3.5 px-4">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              isFullyPaid
                                ? 'bg-emerald-100 text-emerald-800'
                                : paidAmt > 0
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-100 text-slate-700'
                            }`}>
                              {isFullyPaid ? 'PAID' : paidAmt > 0 ? 'PARTIAL' : 'PENDING'}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedInvoiceId(b.bill_id);
                                  setShowInvoiceModal(true);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold transition border border-slate-200 cursor-pointer"
                                title="View Itemized Invoice"
                              >
                                <Receipt className="w-3 h-3 text-[#1565C0]" />
                                <span>Invoice</span>
                              </button>
                              {!isFullyPaid ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPaymentModalBill(b);
                                    setShowPaymentModal(true);
                                  }}
                                  className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold shadow-xs transition cursor-pointer"
                                >
                                  Record Payment
                                </button>
                              ) : (
                                <span className="text-[11px] text-slate-400 font-medium px-1">Settled</span>
                              )}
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
        </>
      )}

      {/* VIEW 6: Operational Reports */}
      {activeTab === 'reports' && (
        <div className="space-y-6">
          {loading ? (
            <LoadingSpinner label="Compiling live operational report..." />
          ) : !reports ? (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center shadow-xs">
              <BarChart3 className="w-10 h-10 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-bold text-slate-600">No operational reports data available</p>
              <button
                onClick={() => fetchBills('reports')}
                className="mt-3 px-4 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl cursor-pointer"
              >
                Reload Data
              </button>
            </div>
          ) : (
            <>
              {/* Summary KPIs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Billed</span>
                    <Receipt className="w-4 h-4 text-blue-600" />
                  </div>
                  <div className="text-2xl font-black font-mono text-slate-900 mt-2">
                    {formatCurrency(reports.summary?.total_billed)}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    Across {reports.summary?.total_bills_count || 0} invoices
                  </div>
                </div>

                <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Collected</span>
                    <TrendingUp className="w-4 h-4 text-emerald-600" />
                  </div>
                  <div className="text-2xl font-black font-mono text-emerald-600 mt-2">
                    {formatCurrency(reports.summary?.total_collected)}
                  </div>
                  <div className="text-[11px] text-emerald-700 mt-1 font-medium">
                    {reports.summary?.total_payments_count || 0} completed payments
                  </div>
                </div>

                <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Outstanding Dues</span>
                    <Wallet className="w-4 h-4 text-amber-600" />
                  </div>
                  <div className="text-2xl font-black font-mono text-amber-600 mt-2">
                    {formatCurrency(reports.summary?.total_due)}
                  </div>
                  <div className="text-[11px] text-amber-700 mt-1 font-medium">
                    {reports.summary?.unpaid_bills_count || 0} unpaid or partial bills
                  </div>
                </div>

                <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Collection Rate</span>
                    <BarChart3 className="w-4 h-4 text-purple-600" />
                  </div>
                  <div className="text-2xl font-black font-mono text-purple-700 mt-2">
                    {reports.summary?.collection_rate || 0}%
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    Total revenue realization
                  </div>
                </div>
              </div>

              {/* Breakdown Grid */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Category Breakdown */}
                <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-3">
                  <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-[#1565C0]" />
                    <span>Invoicing by Bill Type</span>
                  </h3>
                  <div className="border border-slate-100 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs text-slate-600">
                      <thead className="bg-slate-50 text-[10px] font-bold text-slate-500 uppercase">
                        <tr>
                          <th className="p-2.5">Category</th>
                          <th className="p-2.5 text-center">Invoices</th>
                          <th className="p-2.5 text-right">Billed</th>
                          <th className="p-2.5 text-right">Collected</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(reports.by_category || []).map((cat, i) => (
                          <tr key={i} className="hover:bg-slate-50/70">
                            <td className="p-2.5 capitalize font-bold text-slate-800">{cat.bill_type}</td>
                            <td className="p-2.5 text-center font-mono">{cat.bills_count}</td>
                            <td className="p-2.5 text-right font-mono font-bold text-slate-900">{formatCurrency(cat.total_billed)}</td>
                            <td className="p-2.5 text-right font-mono font-bold text-emerald-700">{formatCurrency(cat.total_paid)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Payment Methods */}
                <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-3">
                  <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                    <CreditCard className="w-4 h-4 text-emerald-600" />
                    <span>Payment Methods Distribution</span>
                  </h3>
                  <div className="border border-slate-100 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs text-slate-600">
                      <thead className="bg-slate-50 text-[10px] font-bold text-slate-500 uppercase">
                        <tr>
                          <th className="p-2.5">Payment Method</th>
                          <th className="p-2.5 text-center">Transactions</th>
                          <th className="p-2.5 text-right">Total Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(reports.by_payment_method || []).map((pm, i) => (
                          <tr key={i} className="hover:bg-slate-50/70">
                            <td className="p-2.5 capitalize font-bold text-slate-800">{pm.payment_method || 'Cash'}</td>
                            <td className="p-2.5 text-center font-mono">{pm.payment_count}</td>
                            <td className="p-2.5 text-right font-mono font-bold text-emerald-700">{formatCurrency(pm.total_amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Recent Transactions List */}
              <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                    <History className="w-4 h-4 text-purple-600" />
                    <span>Recent Financial Transactions</span>
                  </h3>
                  <span className="text-xs text-slate-400">Latest 20 settlements</span>
                </div>
                <div className="border border-slate-100 rounded-xl overflow-x-auto">
                  <table className="w-full text-left text-xs text-slate-600">
                    <thead className="bg-slate-50 text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                      <tr>
                        <th className="p-3">Payment #</th>
                        <th className="p-3">Invoice #</th>
                        <th className="p-3">Patient</th>
                        <th className="p-3">Method</th>
                        <th className="p-3 text-right">Amount</th>
                        <th className="p-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(reports.recent_transactions || []).map((tx, i) => (
                        <tr key={i} className="hover:bg-slate-50/70">
                          <td className="p-3 font-mono font-bold text-slate-900">{tx.payment_number || `#${tx.payment_id}`}</td>
                          <td className="p-3 font-mono text-slate-700">{tx.bill_number}</td>
                          <td className="p-3 font-medium text-slate-800">{tx.patient_name || `Patient #${tx.patient_id}`}</td>
                          <td className="p-3 capitalize">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700">
                              {tx.payment_method}
                            </span>
                          </td>
                          <td className="p-3 text-right font-mono font-black text-emerald-700">{formatCurrency(tx.amount)}</td>
                          <td className="p-3 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedInvoiceId(tx.bill_id);
                                setShowInvoiceModal(true);
                              }}
                              className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold transition border border-slate-200 cursor-pointer"
                            >
                              Invoice
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Itemized Invoice Modal */}
      <PROInvoiceModal
        billId={selectedInvoiceId}
        isOpen={showInvoiceModal}
        onClose={() => {
          setShowInvoiceModal(false);
          setSelectedInvoiceId(null);
        }}
      />

      {/* Inline Payment Modal — opened by Record Payment button on pending/partial bills */}
      <PROPaymentModal
        isOpen={showPaymentModal}
        billId={paymentModalBill?.bill_id}
        bill={paymentModalBill}
        onPaymentRecorded={() => {
          const targetPatientId = paymentModalBill?.patient_id;
          const postPayReturn = hasReturnToParam
            ? sanitizeProReturnTo(rawReturnTo, targetPatientId ? `/pro/patients/${targetPatientId}` : null)
            : null;
          setShowPaymentModal(false);
          setPaymentModalBill(null);
          showToast('Payment recorded successfully!', 'success');
          if (postPayReturn) {
            navigate(postPayReturn, { replace: true });
            return;
          }
          fetchBills(activeTab);
        }}
        onClose={() => {
          const targetPatientId = paymentModalBill?.patient_id;
          const cancelReturn = (qBillIdParam && hasReturnToParam)
            ? sanitizeProReturnTo(rawReturnTo, targetPatientId ? `/pro/patients/${targetPatientId}` : null)
            : null;
          setShowPaymentModal(false);
          setPaymentModalBill(null);
          if (cancelReturn) {
            navigate(cancelReturn);
          }
        }}
      />
    </div>
  );
};

export const PROBillingPage = (props) => {
  return (
    <ErrorBoundary
      title="PRO Billing Error"
      message="An error occurred while displaying the billing screen. You can try refreshing or returning to patient overview."
    >
      <PROBillingPageContent {...props} />
    </ErrorBoundary>
  );
};
