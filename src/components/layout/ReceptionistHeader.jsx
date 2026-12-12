import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  Menu,
  LogOut,
  Building,
  ShieldCheck,
  UserPlus,
  Search,
  X,
  Loader2,
  Eye,
  FileText,
  Edit2,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { receptionistApi } from '../../api';
import { PatientOverviewModal } from '../../pages/receptionist/PatientOverviewModal';
import { PatientInvoiceReceiptModal } from '../../pages/receptionist/PatientInvoiceReceiptModal';
import { EditPatientModal } from '../common/EditPatientModal';

function formatDocName(name) {
  if (!name) return 'General OPD';
  return /^dr\.?\s/i.test(name) ? name : `Dr. ${name}`;
}

export const ReceptionistHeader = ({ onToggleMobile }) => {
  const { user, logout } = useAuth();

  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const [selectedPatientId, setSelectedPatientId] = useState(null);
  const [selectedInvoicePatient, setSelectedInvoicePatient] = useState(null);
  const [editingPatient, setEditingPatient] = useState(null);

  const containerRef = useRef(null);
  const requestIdRef = useRef(0);

  const runSearch = useCallback(async (searchText) => {
    const trimmed = String(searchText || '').trim();
    if (!trimmed) {
      setResults([]);
      setHasSearched(false);
      setSearching(false);
      return;
    }

    const reqId = ++requestIdRef.current;
    setSearching(true);
    try {
      const res = await receptionistApi.searchPatients({ search: trimmed, limit: 10 });
      if (reqId !== requestIdRef.current) return;
      if (res?.success) {
        setResults(res.data?.patients || []);
      } else {
        setResults([]);
      }
      setHasSearched(true);
    } catch {
      if (reqId !== requestIdRef.current) return;
      setResults([]);
      setHasSearched(true);
    } finally {
      if (reqId === requestIdRef.current) {
        setSearching(false);
      }
    }
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setHasSearched(false);
      setSearching(false);
      return;
    }
    const timer = setTimeout(() => {
      runSearch(trimmed);
    }, 250);
    return () => clearTimeout(timer);
  }, [query, runSearch]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const handleOpenOverview = (patientId) => {
    setIsOpen(false);
    setSelectedPatientId(patientId);
  };

  const handleOpenInvoice = (e, patient) => {
    e.stopPropagation();
    setIsOpen(false);
    setSelectedInvoicePatient(patient);
  };

  const handleOpenEdit = (e, patient) => {
    e.stopPropagation();
    setIsOpen(false);
    setEditingPatient(patient);
  };

  const handleClear = () => {
    setQuery('');
    setResults([]);
    setHasSearched(false);
    setIsOpen(false);
  };

  return (
    <>
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200/80 px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3">
        {/* Left: Mobile Toggle & Brand Indicator */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            onClick={onToggleMobile}
            className="p-2 -ml-2 rounded-xl text-slate-600 hover:bg-slate-100 lg:hidden cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-white p-0.5 border border-slate-200 shadow-2xs flex items-center justify-center shrink-0">
              <img
                src="/assets/wecare_logo.png"
                alt="WeCare Homeopathy"
                className="w-full h-full object-contain"
              />
            </div>
            <span className="font-bold text-xs text-slate-800 hidden xl:inline">
              WeCare Homeopathy ERP
            </span>
            <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
              <Building className="w-3 h-3 text-blue-600" />
              <span>{user?.branch_name || 'Karimnagar Main Branch'}</span>
            </span>
          </div>
        </div>

        {/* Center: Live Global Patient Search Bar (stays on current screen) */}
        <div ref={containerRef} className="relative flex-1 max-w-xl min-w-[200px]">
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
            <input
              type="text"
              value={query}
              onFocus={() => {
                if (query.trim()) setIsOpen(true);
              }}
              onChange={(e) => {
                setQuery(e.target.value);
                setIsOpen(true);
              }}
              placeholder="Search patient by Name, Mobile, or Reg ID..."
              aria-label="Global patient search"
              className="w-full pl-10 pr-9 py-2 text-xs rounded-xl border border-slate-300 bg-slate-50/70 focus:bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 focus:outline-none transition-all text-slate-800 placeholder:text-slate-400"
            />
            {searching ? (
              <Loader2 className="w-4 h-4 text-blue-600 animate-spin absolute right-3" />
            ) : (
              query && (
                <button
                  type="button"
                  onClick={handleClear}
                  title="Clear search"
                  className="p-1 text-slate-400 hover:text-slate-600 rounded-lg absolute right-2 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )
            )}
          </div>

          {/* Floating Results Dropdown */}
          {isOpen && query.trim().length > 0 && (
            <div className="absolute left-0 right-0 mt-2 bg-white rounded-2xl border border-slate-200 shadow-xl z-50 overflow-hidden max-h-[70vh] flex flex-col">
              <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-[11px] text-slate-500 font-semibold">
                <span>
                  {searching
                    ? 'Searching patients...'
                    : `${results.length} matching patient${results.length === 1 ? '' : 's'}`}
                </span>
                <span className="text-[10px] text-slate-400">Click row for 360° Overview</span>
              </div>

              <div className="overflow-y-auto divide-y divide-slate-100">
                {searching && results.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                    <span>Looking up patients...</span>
                  </div>
                ) : hasSearched && results.length === 0 ? (
                  <div className="p-5 text-center text-xs text-slate-500 space-y-1">
                    <p className="font-semibold text-slate-700">No patients matched "{query.trim()}"</p>
                    <p className="text-[11px] text-slate-400">Try a different name, 10-digit mobile number, or REG ID.</p>
                  </div>
                ) : (
                  results.map((p) => {
                    const patientName = p.full_name || p.patient_name || 'Patient';
                    const regId = p.registration_id || `REG-${String(p.patient_id).padStart(5, '0')}`;
                    const regExpiry = p.registration_expiry || p.expiry_date;
                    const isExp =
                      p.registration_status === 'expired' ||
                      (regExpiry && new Date(regExpiry) < new Date());
                    const location = p.village || p.village_mandal || 'Karimnagar';
                    const doctorName = formatDocName(p.current_doctor_name || p.doctor_name);

                    return (
                      <div
                        key={p.patient_id}
                        onClick={() => handleOpenOverview(p.patient_id)}
                        className="px-3.5 py-2.5 hover:bg-blue-50/60 transition-colors cursor-pointer flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-xs text-slate-900 truncate">
                              {patientName}
                            </span>
                            <span className="text-[10px] font-mono text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                              {regId}
                            </span>
                            <span
                              className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                                isExp ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {isExp ? <XCircle className="w-2.5 h-2.5" /> : <CheckCircle2 className="w-2.5 h-2.5" />}
                              <span>{isExp ? 'Expired' : 'Active'}</span>
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-semibold text-slate-700">{p.mobile_number}</span>
                            <span>•</span>
                            <span>{location}</span>
                            <span>•</span>
                            <span>{doctorName}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => handleOpenEdit(e, p)}
                            title="Edit Patient"
                            className="p-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 transition-colors cursor-pointer"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => handleOpenInvoice(e, p)}
                            title="View Invoice Receipt"
                            className="p-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 transition-colors cursor-pointer"
                          >
                            <FileText className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenOverview(p.patient_id);
                            }}
                            title="Open 360° Overview"
                            className="px-2 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[11px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View</span>
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right: Quick Actions & Profile */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <Link
            to="/receptionist/patients/register"
            className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-xs transition-colors"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>+ New Patient</span>
          </Link>

          {/* Role Badge */}
          <div className="hidden lg:flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-100 text-blue-800 text-xs font-bold">
            <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />
            <span className="uppercase">RECEPTIONIST</span>
          </div>

          {/* User Card */}
          <div className="flex items-center gap-2 pl-2 border-l border-slate-200">
            <div className="text-right hidden sm:block">
              <div className="font-bold text-xs text-slate-900 leading-tight">
                {user?.full_name || 'Staff User'}
              </div>
              <span className="text-[10px] text-slate-400 font-mono">
                {user?.employee_id || 'REC001'}
              </span>
            </div>

            <button
              onClick={logout}
              title="Logout"
              className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Modals opened directly over the current screen */}
      <PatientOverviewModal
        isOpen={!!selectedPatientId}
        onClose={() => setSelectedPatientId(null)}
        patientId={selectedPatientId}
        onActionTriggered={() => {
          if (query.trim()) runSearch(query);
        }}
      />

      <PatientInvoiceReceiptModal
        isOpen={!!selectedInvoicePatient}
        onClose={() => setSelectedInvoicePatient(null)}
        patient={selectedInvoicePatient}
      />

      <EditPatientModal
        isOpen={!!editingPatient}
        onClose={() => setEditingPatient(null)}
        patient={editingPatient}
        onPatientUpdated={() => {
          if (query.trim()) runSearch(query);
        }}
      />
    </>
  );
};
