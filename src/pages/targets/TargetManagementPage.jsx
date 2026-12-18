import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { targetsApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { useToast } from '../../context/ToastContext';
import { Target, TrendingUp, DollarSign, Award, CheckCircle2, AlertCircle, X, Receipt } from 'lucide-react';

export const TargetManagementPage = () => {
  const [searchParams] = useSearchParams();
  const paramMonth = searchParams.get('month');
  const paramYear = searchParams.get('year');

  const [targetData, setTargetData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [breakdownModal, setBreakdownModal] = useState(null); // { mode: 'achieved' | 'remaining', filter: 'all' | 'new' | 'existing' }
  const [breakdownData, setBreakdownData] = useState(null);
  const [breakdownLoading, setBreakdownLoading] = useState(false);

  const openBreakdown = async (mode, filter = 'all') => {
    setBreakdownModal({ mode, filter });
    setBreakdownLoading(true);
    try {
      const res = await targetsApi.getBreakdown({ month, year });
      if (res.success) {
        setBreakdownData(res.data);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load target records', 'error');
    } finally {
      setBreakdownLoading(false);
    }
  };

  const [month, setMonth] = useState(paramMonth ? parseInt(paramMonth, 10) : new Date().getMonth() + 1);
  const [year, setYear] = useState(paramYear ? parseInt(paramYear, 10) : new Date().getFullYear());

  useEffect(() => {
    const m = searchParams.get('month');
    const y = searchParams.get('year');
    if (m) setMonth(parseInt(m, 10));
    if (y) setYear(parseInt(y, 10));
  }, [searchParams]);

  const [form, setForm] = useState({
    enquiry_target: 200000,
    unit_target: 300000,
    overall_target: 500000,
  });

  const { showToast } = useToast();

  const fetchTargets = async () => {
    setLoading(true);
    try {
      const res = await targetsApi.getTargets({ month, year });
      if (res.success && res.data) {
        setTargetData(res.data);
        setForm({
          enquiry_target: res.data.enquiry?.target || 0,
          unit_target: res.data.unit?.target || 0,
          overall_target: res.data.overall?.target || 0,
        });
      }
    } catch (err) {
      showToast(err.message || 'Failed to fetch targets', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTargets();
  }, [month, year]);

  const handleEnquiryChange = (val) => {
    const enq = parseFloat(val) || 0;
    setForm((prev) => ({
      ...prev,
      enquiry_target: enq,
      overall_target: enq + prev.unit_target,
    }));
  };

  const handleUnitChange = (val) => {
    const unit = parseFloat(val) || 0;
    setForm((prev) => ({
      ...prev,
      unit_target: unit,
      overall_target: prev.enquiry_target + unit,
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await targetsApi.setTarget({
        month,
        year,
        overall_target: form.overall_target,
        enquiry_target: form.enquiry_target,
        unit_target: form.unit_target,
      });

      if (res.success) {
        showToast('Monthly hospital targets updated successfully', 'success');
        fetchTargets();
      }
    } catch (err) {
      showToast(err.message || 'Failed to save targets', 'error');
    } finally {
      setSaving(false);
    }
  };

  const formatCurrency = (val) =>
    new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(val || 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-200 shadow-2xs">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Target className="w-5 h-5 text-red-600" />
            <span>Monthly Target Allocation Matrix</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Strict Formula Governance: <strong className="text-slate-800">Enquiry Target + Unit Target = Overall Target</strong>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={month}
            onChange={(e) => setMonth(parseInt(e.target.value))}
            className="px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white font-medium focus:ring-2 focus:ring-blue-500"
          >
            {[
              'January', 'February', 'March', 'April', 'May', 'June',
              'July', 'August', 'September', 'October', 'November', 'December'
            ].map((m, idx) => (
              <option key={m} value={idx + 1}>{m}</option>
            ))}
          </select>

          <input
            type="number"
            value={year}
            onChange={(e) => setYear(parseInt(e.target.value))}
            className="w-20 px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white font-medium focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {loading ? (
        <LoadingSpinner label="Loading target quotas and progress..." />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Progress / Status Column */}
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-2xs space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
                    Target Achievement Progress ({month}/{year})
                  </h3>
                  <span className="text-xs text-slate-400">Real-time revenue conversion tracking</span>
                </div>
                <div className="text-right">
                  <span className="text-2xl font-black text-blue-700 font-mono">
                    {targetData?.overall?.achievement_pct || 0}%
                  </span>
                  <span className="block text-[10px] text-slate-400 font-bold uppercase">Achieved</span>
                </div>
              </div>

              {/* Progress bar */}
              <div className="w-full bg-slate-100 rounded-full h-3.5 overflow-hidden">
                <div
                  className="bg-gradient-to-r from-blue-600 to-red-600 h-3.5 rounded-full transition-all duration-500"
                  style={{ width: `${Math.min(targetData?.overall?.achievement_pct || 0, 100)}%` }}
                />
              </div>

              <div className="grid grid-cols-3 gap-4 text-center">
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">Target Quota</span>
                  <span className="text-lg font-bold text-slate-900 font-mono mt-1 block">
                    {formatCurrency(targetData?.overall?.target)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => openBreakdown('achieved', 'all')}
                  className="p-4 rounded-2xl bg-emerald-50 hover:bg-emerald-100/80 border border-emerald-200 hover:border-emerald-400 transition cursor-pointer text-center"
                >
                  <span className="text-[11px] font-bold text-emerald-800 uppercase tracking-wider block">Achieved Revenue</span>
                  <span className="text-lg font-bold text-emerald-900 font-mono mt-1 block">
                    {formatCurrency(targetData?.overall?.achieved)}
                  </span>
                  <span className="text-[10px] font-semibold text-emerald-700 mt-1 block">Click to view records</span>
                </button>

                <button
                  type="button"
                  onClick={() => openBreakdown('remaining', 'all')}
                  className="p-4 rounded-2xl bg-red-50 hover:bg-red-100/80 border border-red-200 hover:border-red-400 transition cursor-pointer text-center"
                >
                  <span className="text-[11px] font-bold text-red-800 uppercase tracking-wider block">Remaining Balance</span>
                  <span className="text-lg font-bold text-red-900 font-mono mt-1 block">
                    {formatCurrency(targetData?.overall?.remaining)}
                  </span>
                  <span className="text-[10px] font-semibold text-red-700 mt-1 block">Click to view details</span>
                </button>
              </div>
            </div>

            {/* Breakdown Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-2xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-blue-900 uppercase">Enquiry Target (New)</span>
                  <span className="text-xs font-mono font-bold text-blue-700">{targetData?.enquiry?.achievement_pct || 0}%</span>
                </div>
                <div className="text-2xl font-black text-slate-900 font-mono">{formatCurrency(targetData?.enquiry?.target)}</div>
                <div className="text-xs text-slate-500 flex justify-between pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => openBreakdown('achieved', 'new')}
                    className="hover:text-blue-700 underline-offset-2 hover:underline cursor-pointer"
                  >
                    Achieved: <strong>{formatCurrency(targetData?.enquiry?.achieved)}</strong>
                  </button>
                  <button
                    type="button"
                    onClick={() => openBreakdown('remaining', 'new')}
                    className="hover:text-red-700 underline-offset-2 hover:underline cursor-pointer"
                  >
                    Rem: <strong>{formatCurrency(targetData?.enquiry?.remaining)}</strong>
                  </button>
                </div>
              </div>

              <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-2xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-red-900 uppercase">Unit Target (Existing)</span>
                  <span className="text-xs font-mono font-bold text-red-700">{targetData?.unit?.achievement_pct || 0}%</span>
                </div>
                <div className="text-2xl font-black text-slate-900 font-mono">{formatCurrency(targetData?.unit?.target)}</div>
                <div className="text-xs text-slate-500 flex justify-between pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => openBreakdown('achieved', 'existing')}
                    className="hover:text-blue-700 underline-offset-2 hover:underline cursor-pointer"
                  >
                    Achieved: <strong>{formatCurrency(targetData?.unit?.achieved)}</strong>
                  </button>
                  <button
                    type="button"
                    onClick={() => openBreakdown('remaining', 'existing')}
                    className="hover:text-red-700 underline-offset-2 hover:underline cursor-pointer"
                  >
                    Rem: <strong>{formatCurrency(targetData?.unit?.remaining)}</strong>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Allocation Form Column */}
          <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-2xs">
            <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider mb-4">
              Allocate Targets for {month}/{year}
            </h3>

            <form onSubmit={handleSubmit} className="space-y-4 text-xs text-slate-700">
              <div>
                <label className="block font-bold text-blue-950 uppercase text-[11px] mb-1">
                  1. Enquiry Target (₹) *
                </label>
                <input
                  type="number"
                  required
                  value={form.enquiry_target}
                  onChange={(e) => handleEnquiryChange(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-xs font-mono font-bold rounded-xl border border-slate-300 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
                <span className="text-[10px] text-slate-400 mt-0.5 block">Allocated for new patient walk-ins & incoming enquiries</span>
              </div>

              <div>
                <label className="block font-bold text-red-950 uppercase text-[11px] mb-1">
                  2. Unit Target (₹) *
                </label>
                <input
                  type="number"
                  required
                  value={form.unit_target}
                  onChange={(e) => handleUnitChange(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-xs font-mono font-bold rounded-xl border border-slate-300 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
                <span className="text-[10px] text-slate-400 mt-0.5 block">Allocated for renewals, referrals, due collections & ACQ</span>
              </div>

              <div className="p-4 rounded-2xl bg-blue-50/60 border border-blue-200">
                <span className="text-[11px] font-bold text-blue-900 uppercase tracking-wider block">
                  3. Computed Overall Target (₹)
                </span>
                <div className="text-xl font-black text-blue-950 font-mono mt-1">
                  {formatCurrency(form.overall_target)}
                </div>
                <span className="text-[10px] text-blue-700 mt-1 block">
                  Auto-calculated via Enquiry Target + Unit Target formula
                </span>
              </div>

              <button
                type="submit"
                disabled={saving}
                className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-md shadow-blue-500/20 text-xs transition-all disabled:opacity-50 cursor-pointer"
              >
                {saving ? 'Saving...' : 'Save & Publish Targets'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Breakdown Records Modal */}
      {breakdownModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-4xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
              <div>
                <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-blue-600" />
                  <span>
                    {breakdownModal.mode === 'achieved'
                      ? `Achieved Revenue Records (${month}/${year})`
                      : `Remaining Balance & Pending Dues (${month}/${year})`}
                  </span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {breakdownModal.mode === 'achieved'
                    ? 'All successful payments counted toward this month’s revenue target'
                    : 'Target quota gap and open uncollected patient dues'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBreakdownModal(null)}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1 space-y-4">
              {breakdownLoading ? (
                <LoadingSpinner label="Loading records..." />
              ) : breakdownModal.mode === 'achieved' ? (
                <>
                  <div className="flex items-center gap-2 flex-wrap">
                    {[
                      { id: 'all', label: `All (${(breakdownData?.payments || []).length})` },
                      { id: 'new', label: `Enquiry / New (${(breakdownData?.payments || []).filter(p => p.patient_type === 'new').length})` },
                      { id: 'existing', label: `Unit / Existing (${(breakdownData?.payments || []).filter(p => p.patient_type !== 'new').length})` },
                    ].map(tab => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setBreakdownModal(prev => ({ ...prev, filter: tab.id }))}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                          breakdownModal.filter === tab.id
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {(() => {
                    const rows = (breakdownData?.payments || []).filter(p => {
                      if (breakdownModal.filter === 'new') return p.patient_type === 'new';
                      if (breakdownModal.filter === 'existing') return p.patient_type !== 'new';
                      return true;
                    });
                    if (rows.length === 0) {
                      return <p className="text-xs text-slate-400 text-center py-8">No payments found for this filter.</p>;
                    }
                    return (
                      <div className="border border-slate-200 rounded-2xl overflow-hidden">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase">
                            <tr>
                              <th className="py-2.5 px-3">Receipt #</th>
                              <th className="py-2.5 px-3">Date</th>
                              <th className="py-2.5 px-3">Patient</th>
                              <th className="py-2.5 px-3">Segment</th>
                              <th className="py-2.5 px-3">Invoice / Category</th>
                              <th className="py-2.5 px-3">Method</th>
                              <th className="py-2.5 px-3 text-right">Amount</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {rows.map(p => (
                              <tr key={p.payment_id} className="hover:bg-slate-50/70">
                                <td className="py-2.5 px-3 font-mono font-bold text-slate-900">REC-{p.payment_id}</td>
                                <td className="py-2.5 px-3 text-slate-500 whitespace-nowrap">
                                  {p.payment_date ? new Date(p.payment_date).toLocaleDateString('en-IN') : '—'}
                                </td>
                                <td className="py-2.5 px-3">
                                  <div className="font-bold text-slate-900">{p.patient_name || '—'}</div>
                                  <div className="text-[10px] font-mono text-slate-400">{p.registration_id || ''}</div>
                                </td>
                                <td className="py-2.5 px-3">
                                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                    p.patient_type === 'new'
                                      ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                      : 'bg-red-50 text-red-700 border border-red-200'
                                  }`}>
                                    {p.patient_type === 'new' ? 'Enquiry (New)' : 'Unit (Existing)'}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3">
                                  <div className="font-mono text-slate-700">{p.bill_number || '—'}</div>
                                  <div className="text-[10px] text-slate-500 capitalize">
                                    {p.bill_type || ''}{p.package_name ? ` • ${p.package_name}` : ''}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 uppercase font-semibold text-slate-600">
                                  {p.payment_method?.replace('_', ' ') || '—'}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700">
                                  {formatCurrency(p.amount)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  })()}
                </>
              ) : (
                <>
                  <div className="border border-slate-200 rounded-2xl overflow-hidden">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase">
                        <tr>
                          <th className="py-2.5 px-4">Target Segment</th>
                          <th className="py-2.5 px-4 text-right">Target Quota</th>
                          <th className="py-2.5 px-4 text-right">Achieved</th>
                          <th className="py-2.5 px-4 text-right">Remaining Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        <tr>
                          <td className="py-2.5 px-4 font-bold text-slate-800">Enquiry Target (New)</td>
                          <td className="py-2.5 px-4 text-right font-mono">{formatCurrency(targetData?.enquiry?.target)}</td>
                          <td className="py-2.5 px-4 text-right font-mono text-emerald-700">{formatCurrency(targetData?.enquiry?.achieved)}</td>
                          <td className="py-2.5 px-4 text-right font-mono font-bold text-red-600">{formatCurrency(targetData?.enquiry?.remaining)}</td>
                        </tr>
                        <tr>
                          <td className="py-2.5 px-4 font-bold text-slate-800">Unit Target (Existing)</td>
                          <td className="py-2.5 px-4 text-right font-mono">{formatCurrency(targetData?.unit?.target)}</td>
                          <td className="py-2.5 px-4 text-right font-mono text-emerald-700">{formatCurrency(targetData?.unit?.achieved)}</td>
                          <td className="py-2.5 px-4 text-right font-mono font-bold text-red-600">{formatCurrency(targetData?.unit?.remaining)}</td>
                        </tr>
                        <tr className="bg-slate-50/80 font-black">
                          <td className="py-2.5 px-4 text-slate-900">Overall Target</td>
                          <td className="py-2.5 px-4 text-right font-mono">{formatCurrency(targetData?.overall?.target)}</td>
                          <td className="py-2.5 px-4 text-right font-mono text-emerald-800">{formatCurrency(targetData?.overall?.achieved)}</td>
                          <td className="py-2.5 px-4 text-right font-mono text-red-700">{formatCurrency(targetData?.overall?.remaining)}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div>
                    <h4 className="text-xs font-black text-slate-800 uppercase tracking-wider mb-2">
                      Open Uncollected Patient Dues ({(breakdownData?.pending_dues || []).length})
                    </h4>
                    {(breakdownData?.pending_dues || []).length === 0 ? (
                      <p className="text-xs text-slate-400 py-4 text-center border border-dashed border-slate-200 rounded-xl">
                        No open uncollected dues in this branch.
                      </p>
                    ) : (
                      <div className="border border-slate-200 rounded-2xl overflow-hidden">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase">
                            <tr>
                              <th className="py-2.5 px-3">Due ID</th>
                              <th className="py-2.5 px-3">Patient</th>
                              <th className="py-2.5 px-3">Invoice / Category</th>
                              <th className="py-2.5 px-3 text-right">Due Amount</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {(breakdownData?.pending_dues || []).map(d => (
                              <tr key={d.due_id} className="hover:bg-slate-50/70">
                                <td className="py-2.5 px-3 font-mono font-bold text-slate-900">#{d.due_id}</td>
                                <td className="py-2.5 px-3">
                                  <div className="font-bold text-slate-900">{d.patient_name}</div>
                                  <div className="text-[10px] font-mono text-slate-400">{d.registration_id}</div>
                                </td>
                                <td className="py-2.5 px-3">
                                  <div className="font-mono text-slate-700">{d.bill_number}</div>
                                  <div className="text-[10px] text-slate-500 capitalize">
                                    {d.bill_type}{d.package_name ? ` • ${d.package_name}` : ''}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-bold text-red-600">
                                  {formatCurrency(d.due_amount)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
