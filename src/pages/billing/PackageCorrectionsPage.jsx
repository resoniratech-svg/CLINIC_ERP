import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  Package,
  AlertTriangle,
  CheckCircle,
  RefreshCw,
  Pencil,
  Search,
  Receipt,
  CreditCard,
  X
} from 'lucide-react';
import { proApi } from '../../api';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { useToast } from '../../context/ToastContext';
import { formatCurrency } from '../../utils/moneyUtils';

const PACKAGE_TYPES = [
  { value: 'monthly', label: 'Monthly (30 Days)', days: 30 },
  { value: 'quarterly', label: 'Quarterly (90 Days)', days: 90 },
  { value: 'half_yearly', label: 'Half-Yearly (180 Days)', days: 180 },
  { value: 'yearly', label: 'Yearly (365 Days)', days: 365 },
  { value: 'custom', label: 'Custom Duration', days: null },
];

const PAYMENT_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI' },
  { value: 'card', label: 'Debit / Credit Card' },
  { value: 'razorpay', label: 'Razorpay' },
  { value: 'bajaj_pay', label: 'Bajaj Pay' },
];

export const PackageCorrectionsPage = () => {
  const { showToast } = useToast();
  const [packages, setPackages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filterTab, setFilterTab] = useState('open'); // 'open' | 'resolved' | 'all'
  const [search, setSearch] = useState('');

  // Edit / Fix modal state
  const [editingPkg, setEditingPkg] = useState(null);
  const [saving, setSaving] = useState(false);
  const [fixForm, setFixForm] = useState({
    package_name: '',
    package_type: 'monthly',
    from_date: '',
    duration_days: 30,
    package_amount: '',
    discount_amount: '0',
    payment_id: '',
    payment_method: 'cash',
    paid_amount: '',
    resolution_note: '',
  });

  const fetchPackages = useCallback(async () => {
    setLoading(true);
    try {
      const res = await proApi.getPackages();
      if (res.success) {
        setPackages(res.data || []);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load packages', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    fetchPackages();
  }, [fetchPackages]);

  const counts = useMemo(() => {
    const open = packages.filter((p) => p.correction_status === 'open').length;
    const resolved = packages.filter((p) => p.correction_status === 'resolved').length;
    return { open, resolved, all: packages.length };
  }, [packages]);

  const filtered = useMemo(() => {
    return packages.filter((p) => {
      if (filterTab === 'open' && p.correction_status !== 'open') return false;
      if (filterTab === 'resolved' && p.correction_status !== 'resolved') return false;
      if (!search.trim()) return true;
      const q = search.toLowerCase().trim();
      return (
        (p.patient_name || '').toLowerCase().includes(q) ||
        (p.package_name || '').toLowerCase().includes(q) ||
        (p.invoice_number || '').toLowerCase().includes(q) ||
        (p.correction_note || '').toLowerCase().includes(q)
      );
    });
  }, [packages, filterTab, search]);

  const handleOpenEdit = (pkg) => {
    const payments = Array.isArray(pkg.payments_list) ? pkg.payments_list : [];
    const primaryPay = payments[0] || null;
    setEditingPkg(pkg);
    setFixForm({
      package_name: pkg.package_name || '',
      package_type: pkg.package_type || 'monthly',
      from_date: pkg.from_date || '',
      duration_days: pkg.duration_days || 30,
      package_amount: String(pkg.package_amount ?? ''),
      discount_amount: String(pkg.discount_amount ?? 0),
      payment_id: primaryPay?.payment_id ? String(primaryPay.payment_id) : '',
      payment_method: (primaryPay?.payment_method || pkg.latest_payment_method || 'cash').toLowerCase(),
      paid_amount: primaryPay?.amount !== undefined ? String(primaryPay.amount) : '',
      resolution_note: pkg.correction_resolution_note || '',
    });
  };

  const handleSaveFix = async (e) => {
    e.preventDefault();
    if (!editingPkg || saving) return;

    const pkgAmt = parseFloat(fixForm.package_amount);
    const discAmt = parseFloat(fixForm.discount_amount || 0);
    if (Number.isNaN(pkgAmt) || pkgAmt < 0 || Number.isNaN(discAmt) || discAmt < 0) {
      showToast('Please enter valid non-negative amounts', 'warning');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        package_name: fixForm.package_name.trim(),
        package_type: fixForm.package_type,
        from_date: fixForm.from_date,
        duration_days: parseInt(fixForm.duration_days, 10) || 30,
        package_amount: pkgAmt,
        discount_amount: discAmt,
        resolution_note: fixForm.resolution_note.trim() || undefined,
      };
      if (fixForm.payment_id) {
        payload.payment_id = parseInt(fixForm.payment_id, 10);
        payload.payment_method = fixForm.payment_method;
        if (fixForm.paid_amount !== '') {
          payload.paid_amount = parseFloat(fixForm.paid_amount);
        }
      }

      const res = await proApi.superAdminFixPackage(editingPkg.package_id, payload);
      if (res.success) {
        showToast('Package & payment details fixed successfully!', 'success');
        setEditingPkg(null);
        fetchPackages();
      } else {
        showToast(res.message || 'Failed to fix package', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to fix package', 'error');
    } finally {
      setSaving(false);
    }
  };

  const netPayablePreview = Math.max(
    0,
    (parseFloat(fixForm.package_amount) || 0) - (parseFloat(fixForm.discount_amount) || 0)
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
        <div>
          <h1 className="text-xl font-black text-slate-900 flex items-center gap-2">
            <Package className="w-6 h-6 text-blue-600" />
            <span>Package Corrections &amp; Mistake Notes</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Review package enrollment mistake notes reported by PRO and edit package amounts, types, or payment methods.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchPackages}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Tabs & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 bg-white p-1.5 rounded-2xl border border-slate-200/80 w-fit">
          {[
            { id: 'open', label: 'Pending Mistakes', count: counts.open },
            { id: 'resolved', label: 'Resolved', count: counts.resolved },
            { id: 'all', label: 'All Packages', count: counts.all },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setFilterTab(t.id)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                filterTab === t.id
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <span>{t.label}</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                  filterTab === t.id ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                }`}
              >
                {t.count}
              </span>
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search patient, package, invoice, note..."
            className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 bg-white focus:border-blue-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        {loading ? (
          <LoadingSpinner label="Loading packages..." />
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-xs text-slate-400 space-y-2">
            <CheckCircle className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="font-bold text-slate-600">
              {filterTab === 'open' ? 'No pending package mistake notes' : 'No packages found'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-600">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                <tr>
                  <th className="py-3.5 px-4">Package &amp; Patient</th>
                  <th className="py-3.5 px-4">Validity</th>
                  <th className="py-3.5 px-4">Pricing &amp; Payment</th>
                  <th className="py-3.5 px-4">PRO Mistake Note</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((pkg) => (
                  <tr key={pkg.package_id} className="hover:bg-slate-50/70 transition">
                    <td className="py-3.5 px-4">
                      <div className="font-bold text-slate-900">{pkg.package_name}</div>
                      <div className="text-[11px] text-slate-600 font-semibold">{pkg.patient_name}</div>
                      <div className="text-[10px] text-slate-400 uppercase font-mono mt-0.5">
                        {pkg.package_type} {pkg.invoice_number ? `• #${pkg.invoice_number}` : ''}
                      </div>
                    </td>

                    <td className="py-3.5 px-4 font-mono text-[11px]">
                      <div>{pkg.from_date} → {pkg.to_date}</div>
                      <div className="text-slate-400">{pkg.duration_days} days</div>
                    </td>

                    <td className="py-3.5 px-4">
                      <div className="font-bold text-slate-900">{formatCurrency(pkg.final_amount)}</div>
                      <div className="text-[10px] text-slate-500">
                        Paid: <span className="font-semibold text-emerald-700">{formatCurrency(pkg.paid_amount)}</span>
                        {pkg.balance_due > 0 ? (
                          <> • Due: <span className="font-semibold text-red-600">{formatCurrency(pkg.balance_due)}</span></>
                        ) : null}
                      </div>
                      {pkg.latest_payment_method && (
                        <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold uppercase">
                          <CreditCard className="w-2.5 h-2.5" />
                          {pkg.latest_payment_method}
                        </span>
                      )}
                    </td>

                    <td className="py-3.5 px-4 max-w-xs">
                      {pkg.correction_note ? (
                        <div className="space-y-0.5">
                          <p className="text-slate-800 font-medium">{pkg.correction_note}</p>
                          <p className="text-[10px] text-slate-400">
                            By {pkg.correction_noted_by_name || 'PRO'}
                            {pkg.correction_noted_at
                              ? ` • ${new Date(pkg.correction_noted_at).toLocaleString('en-IN')}`
                              : ''}
                          </p>
                          {pkg.correction_resolution_note && (
                            <p className="text-[10px] text-emerald-700 font-semibold">
                              Fix: {pkg.correction_resolution_note}
                            </p>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>

                    <td className="py-3.5 px-4">
                      {pkg.correction_status === 'open' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                          <AlertTriangle className="w-3 h-3" />
                          Pending Fix
                        </span>
                      ) : pkg.correction_status === 'resolved' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                          <CheckCircle className="w-3 h-3" />
                          Resolved
                        </span>
                      ) : (
                        <span className="text-[10px] text-slate-400 font-semibold capitalize">{pkg.status}</span>
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(pkg)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-[11px] font-bold shadow-xs transition cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                        <span>Edit &amp; Fix</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Super Admin Edit & Fix Modal */}
      {editingPkg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-xl w-full p-6 shadow-xl max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
              <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
                <Pencil className="w-4 h-4 text-blue-600" />
                <span>Fix Package Enrollment • {editingPkg.patient_name}</span>
              </h2>
              <button
                type="button"
                onClick={() => setEditingPkg(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveFix} className="mt-4 space-y-4 overflow-y-auto pr-1 text-xs">
              {editingPkg.correction_note && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-amber-800">
                    PRO Mistake Note ({editingPkg.correction_noted_by_name || 'PRO'})
                  </div>
                  <p className="text-xs text-slate-800 font-medium">{editingPkg.correction_note}</p>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">Package Name *</label>
                <input
                  type="text"
                  required
                  value={fixForm.package_name}
                  onChange={(e) => setFixForm({ ...fixForm, package_name: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-blue-500 outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Package Type *</label>
                  <select
                    value={fixForm.package_type}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      const found = PACKAGE_TYPES.find((t) => t.value === nextType);
                      setFixForm({
                        ...fixForm,
                        package_type: nextType,
                        duration_days: found?.days || fixForm.duration_days,
                      });
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white focus:border-blue-500 outline-none"
                  >
                    {PACKAGE_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">From Date *</label>
                  <input
                    type="date"
                    required
                    value={fixForm.from_date}
                    onChange={(e) => setFixForm({ ...fixForm, from_date: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-blue-500 outline-none"
                  />
                </div>
              </div>

              {fixForm.package_type === 'custom' && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Custom Duration (Days) *</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={fixForm.duration_days}
                    onChange={(e) => setFixForm({ ...fixForm, duration_days: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-blue-500 outline-none"
                  />
                </div>
              )}

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Package Amount (₹) *</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={fixForm.package_amount}
                    onChange={(e) => setFixForm({ ...fixForm, package_amount: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-blue-500 outline-none font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Discount (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={fixForm.discount_amount}
                    onChange={(e) => setFixForm({ ...fixForm, discount_amount: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-blue-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Final Amount</label>
                  <div className="px-3 py-2 rounded-xl bg-slate-100 border border-slate-200 font-black text-slate-900">
                    {formatCurrency(netPayablePreview)}
                  </div>
                </div>
              </div>

              {Array.isArray(editingPkg.payments_list) && editingPkg.payments_list.length > 0 && (
                <div className="p-3.5 bg-blue-50/60 border border-blue-200 rounded-xl space-y-3">
                  <div className="text-[11px] font-bold text-blue-900 uppercase tracking-wider flex items-center gap-1.5">
                    <Receipt className="w-3.5 h-3.5" />
                    <span>Fix Recorded Payment</span>
                  </div>

                  {editingPkg.payments_list.length > 1 && (
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Select Payment Entry</label>
                      <select
                        value={fixForm.payment_id}
                        onChange={(e) => {
                          const sel = editingPkg.payments_list.find((p) => String(p.payment_id) === e.target.value);
                          setFixForm({
                            ...fixForm,
                            payment_id: e.target.value,
                            payment_method: (sel?.payment_method || 'cash').toLowerCase(),
                            paid_amount: sel?.amount !== undefined ? String(sel.amount) : '',
                          });
                        }}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white outline-none"
                      >
                        {editingPkg.payments_list.map((p) => (
                          <option key={p.payment_id} value={p.payment_id}>
                            #{p.payment_id} • {formatCurrency(p.amount)} • {String(p.payment_method || '').toUpperCase()}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Payment Method</label>
                      <select
                        value={fixForm.payment_method}
                        onChange={(e) => setFixForm({ ...fixForm, payment_method: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white focus:border-blue-500 outline-none font-semibold"
                      >
                        {PAYMENT_METHODS.map((m) => (
                          <option key={m.value} value={m.value}>{m.label}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Paid Amount (₹)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={fixForm.paid_amount}
                        onChange={(e) => setFixForm({ ...fixForm, paid_amount: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-blue-500 outline-none font-bold"
                      />
                    </div>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">Resolution Note (Optional)</label>
                <input
                  type="text"
                  value={fixForm.resolution_note}
                  onChange={(e) => setFixForm({ ...fixForm, resolution_note: e.target.value })}
                  placeholder="e.g., Updated amount to ₹12,000 and changed payment to UPI"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-blue-500 outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingPkg(null)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-xl shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving Fix...' : 'Save & Resolve'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
