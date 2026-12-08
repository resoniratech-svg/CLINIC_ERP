/* global sessionStorage */
import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { pharmacyApi } from '../../api';
import axiosClient from '../../api/axiosClient';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { EmptyState } from '../../components/common/EmptyState';
import { Modal } from '../../components/common/Modal';
import { ClinicPrintHeader } from '../../components/common/ClinicPrintHeader';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { formatCurrency } from '../../utils/moneyUtils';
import {
  Pill,
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  Save,
  FileEdit,
  History,
  Info,
  Calendar,
  User,
  Phone,
  ShieldCheck,
  Printer,
  Eye,
  PackagePlus,
  RotateCcw,
  MoreVertical,
  PauseCircle,
  MessageSquareWarning,
  SlidersHorizontal,
  ArrowDownToLine,
  PlayCircle
} from 'lucide-react';

function safeDisplay(val, fallback = '-') {
  if (val === null || val === undefined) return fallback;
  const s = String(val).trim();
  if (!s || ['null', 'undefined', 'nan'].includes(s.toLowerCase())) return fallback;
  return s;
}

export const ProcessPrescriptionPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { user } = useAuth();

  const canOverrideBatch = user?.role === 'super_admin';
  const draftStorageKey = id ? `rx_process_draft_${id}` : null;

  const [loading, setLoading] = useState(true);
  const [prescriptionData, setPrescriptionData] = useState(null);
  const [items, setItems] = useState([]);
  const [stockCheck, setStockCheck] = useState({});
  const [batchesByItem, setBatchesByItem] = useState({});
  const [selectedBatches, setSelectedBatches] = useState({});
  const [dispenseQtys, setDispenseQtys] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [actionBusyItemId, setActionBusyItemId] = useState(null);

  const dispenseLockRef = useRef(false);
  const actionLockRef = useRef(false);

  // Modify Days Modal state
  const [modifyModalOpen, setModifyModalOpen] = useState(false);
  const [activeItemForModify, setActiveItemForModify] = useState(null);
  const [modifiedDays, setModifiedDays] = useState('');
  const [modifyReason, setModifyReason] = useState('');
  const [modificationsHistory, setModificationsHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // View Stock & Batches Modal state
  const [stockModalOpen, setStockModalOpen] = useState(false);
  const [stockModalItem, setStockModalItem] = useState(null);
  const [stockModalData, setStockModalData] = useState(null);
  const [stockModalLoading, setStockModalLoading] = useState(false);

  // Mark Unavailable / Dispense Later Modal state
  const [unavailableModalOpen, setUnavailableModalOpen] = useState(false);
  const [unavailableItem, setUnavailableItem] = useState(null);
  const [unavailablePreset, setUnavailablePreset] = useState('Out of stock');
  const [unavailableNote, setUnavailableNote] = useState('');

  // Notify Doctor (Clarification) Modal state
  const [notifyModalOpen, setNotifyModalOpen] = useState(false);
  const [notifyItem, setNotifyItem] = useState(null);
  const [notifyIssueType, setNotifyIssueType] = useState('medicine_unavailable');
  const [notifyPriority, setNotifyPriority] = useState('high');
  const [notifyDescription, setNotifyDescription] = useState('');

  // Change Batch (FEFO Override - Super Admin only) Modal state
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchModalItem, setBatchModalItem] = useState(null);
  const [overrideBatchId, setOverrideBatchId] = useState('');
  const [overrideReason, setOverrideReason] = useState('');

  // Partial Dispense Confirmation Modal state
  const [partialConfirmOpen, setPartialConfirmOpen] = useState(false);
  const [partialSummary, setPartialSummary] = useState({ toDispense: [], remainingPending: [] });

  // Three-dot overflow menu state (anchored via fixed coords to prevent table scroll clipping)
  const [openMenu, setOpenMenu] = useState(null); // { itemId, top, left }
  const menuRef = useRef(null);

  // Success print modal state
  const [dispenseSuccess, setDispenseSuccess] = useState(null);

  const readSessionDraft = useCallback(() => {
    if (!draftStorageKey) return null;
    try {
      const raw = sessionStorage.getItem(draftStorageKey);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }, [draftStorageKey]);

  const writeSessionDraft = useCallback((nextBatches, nextQtys) => {
    if (!draftStorageKey) return;
    try {
      sessionStorage.setItem(draftStorageKey, JSON.stringify({ selectedBatches: nextBatches, dispenseQtys: nextQtys }));
    } catch {
      // ignore storage quota errors
    }
  }, [draftStorageKey]);

  const clearSessionDraft = useCallback(() => {
    if (!draftStorageKey) return;
    try {
      sessionStorage.removeItem(draftStorageKey);
    } catch {
      // ignore
    }
  }, [draftStorageKey]);

  // Close overflow menu on Escape or outside click
  useEffect(() => {
    if (!openMenu) return;
    const handleKey = (e) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    const handleClick = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('keydown', handleKey);
    window.addEventListener('mousedown', handleClick);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('mousedown', handleClick);
    };
  }, [openMenu]);

  const loadStockCheck = useCallback(async (rxId) => {
    try {
      const res = await pharmacyApi.checkPrescriptionStock(rxId);
      if (res.success && res.data) {
        const checkMap = {};
        res.data.forEach((chk) => {
          checkMap[chk.item_id] = chk;
        });
        setStockCheck(checkMap);
      }
    } catch (err) {
      console.error('Error checking stock:', err);
    }
  }, []);

  const loadBatchesForItems = useCallback(async (rxItems, currentBatches, currentQtys) => {
    const batchesMap = {};
    const resolvedBatches = { ...currentBatches };
    const resolvedQtys = { ...currentQtys };

    await Promise.all(rxItems.map(async (item) => {
      try {
        const bRes = await pharmacyApi.getMedicineBatches(item.medicine_id);
        if (bRes.success) {
          const bList = bRes.data || [];
          batchesMap[item.id] = bList;

          if (item.dispense_status === 'dispensed') {
            return;
          }

          const remainingReq = item.dispense_status === 'partially_dispensed'
            ? Math.max(0, item.quantity - (item.dispensed_quantity || 0))
            : item.quantity;

          const existingBatchId = resolvedBatches[item.id];
          const existingStillValid = existingBatchId && bList.some((b) => String(b.id) === String(existingBatchId));

          if (!existingStillValid && bList.length > 0) {
            const bestBatch = bList.find((b) => b.quantity >= remainingReq) || bList[0];
            resolvedBatches[item.id] = bestBatch.id;
            const currentQtyNum = parseInt(resolvedQtys[item.id], 10);
            if (!isNaN(currentQtyNum) && bestBatch.quantity < currentQtyNum) {
              resolvedQtys[item.id] = bestBatch.quantity;
            }
          }
        } else {
          batchesMap[item.id] = [];
        }
      } catch (err) {
        console.error(`Error loading batches for item ${item.id}:`, err);
        batchesMap[item.id] = [];
      }
    }));

    setBatchesByItem(batchesMap);
    setSelectedBatches(resolvedBatches);
    setDispenseQtys(resolvedQtys);
  }, []);

  const fetchPrescriptionDetails = useCallback(async () => {
    setLoading(true);
    try {
      const res = await pharmacyApi.processPrescription(id);
      if (res.success && res.data) {
        setPrescriptionData(res.data.prescription);
        const rxItems = res.data.items || [];
        setItems(rxItems);

        const sessionDraft = readSessionDraft();
        const initialBatches = {};
        const initialQtys = {};

        rxItems.forEach((item) => {
          const remainingReq = item.dispense_status === 'partially_dispensed'
            ? Math.max(0, item.quantity - (item.dispensed_quantity || 0))
            : item.quantity;

          const sessionBatch = sessionDraft?.selectedBatches?.[item.id];
          const sessionQty = sessionDraft?.dispenseQtys?.[item.id];

          initialBatches[item.id] = sessionBatch || item.selected_batch_id || '';
          if (item.dispense_status === 'dispensed') {
            initialQtys[item.id] = item.dispensed_quantity ?? item.quantity;
          } else if (item.dispense_status === 'partially_dispensed') {
            initialQtys[item.id] = sessionQty !== undefined ? sessionQty : remainingReq;
          } else {
            initialQtys[item.id] = sessionQty !== undefined
              ? sessionQty
              : (item.dispensed_quantity && item.dispensed_quantity > 0 ? item.dispensed_quantity : item.quantity);
          }
        });

        setSelectedBatches(initialBatches);
        setDispenseQtys(initialQtys);

        await Promise.all([
          loadStockCheck(id),
          loadBatchesForItems(rxItems, initialBatches, initialQtys)
        ]);
      } else {
        showToast(res.message || 'Failed to load prescription', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Error loading prescription for processing', 'error');
    } finally {
      setLoading(false);
    }
  }, [id, loadBatchesForItems, loadStockCheck, readSessionDraft, showToast]);

  useEffect(() => {
    if (id) {
      fetchPrescriptionDetails();
    }
  }, [id, fetchPrescriptionDetails]);

  // Handle Modify Days
  const handleOpenModifyModal = async (item) => {
    setActiveItemForModify(item);
    setModifiedDays(item.duration_days || '');
    setModifyReason('');
    setModifyModalOpen(true);
    setHistoryLoading(true);
    try {
      const hRes = await pharmacyApi.getItemModifications(item.id);
      if (hRes.success) {
        setModificationsHistory(hRes.data || []);
      }
    } catch (err) {
      console.error('Error loading item modifications history:', err);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleSaveModifiedDays = async (e) => {
    e.preventDefault();
    if (!modifiedDays || parseInt(modifiedDays, 10) <= 0) {
      showToast('Please enter a valid number of duration days', 'warning');
      return;
    }
    if (!modifyReason.trim()) {
      showToast('Reason for modification is required for clinical audit compliance', 'warning');
      return;
    }

    setSubmitting(true);
    try {
      const res = await pharmacyApi.modifyPrescriptionItemDays(activeItemForModify.id, {
        modified_days: parseInt(modifiedDays, 10),
        reason: modifyReason.trim(),
      });
      if (res.success) {
        showToast('Prescription duration modified and quantity recalculated', 'success');
        setModifyModalOpen(false);
        clearSessionDraft();
        await fetchPrescriptionDetails();
      } else {
        showToast(res.message || 'Failed to modify duration', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Error modifying prescription item duration', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Row Actions Handlers
  const handleOpenViewStock = async (item) => {
    setOpenMenu(null);
    setStockModalItem(item);
    setStockModalData(null);
    setStockModalOpen(true);
    setStockModalLoading(true);
    try {
      const res = await pharmacyApi.getMedicineStockDetail(item.medicine_id);
      if (res.success) {
        setStockModalData(res.data);
      } else {
        showToast(res.message || 'Failed to load stock batches', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to load stock batches', 'error');
    } finally {
      setStockModalLoading(false);
    }
  };

  const handleResetQty = (item) => {
    setOpenMenu(null);
    const remainingReq = item.dispense_status === 'partially_dispensed'
      ? Math.max(0, item.quantity - (item.dispensed_quantity || 0))
      : item.quantity;
    const nextQtys = { ...dispenseQtys, [item.id]: remainingReq };
    setDispenseQtys(nextQtys);
    writeSessionDraft(selectedBatches, nextQtys);
    showToast(`Dispense quantity reset to ${remainingReq} for ${item.medicine_name}`, 'info');
  };

  const handleDispenseAvailableQty = (item) => {
    setOpenMenu(null);
    const chk = stockCheck[item.id];
    const availableBatches = batchesByItem[item.id] || [];
    const currentBatchObj = availableBatches.find((b) => String(b.id) === String(selectedBatches[item.id]));
    const remainingReq = item.dispense_status === 'partially_dispensed'
      ? Math.max(0, item.quantity - (item.dispensed_quantity || 0))
      : item.quantity;
    const availCap = chk?.available_quantity ?? currentBatchObj?.quantity ?? 0;
    const maxUsable = Math.min(remainingReq, currentBatchObj ? Math.max(availCap, currentBatchObj.quantity) : availCap);

    if (maxUsable <= 0) {
      showToast('No usable stock available to set quantity', 'warning');
      return;
    }

    const nextQtys = { ...dispenseQtys, [item.id]: maxUsable };
    setDispenseQtys(nextQtys);
    writeSessionDraft(selectedBatches, nextQtys);
    const remainder = Math.max(0, remainingReq - maxUsable);
    showToast(
      remainder > 0
        ? `Set dispense qty to ${maxUsable} (available). Remaining ${remainder} unit(s) will stay pending after dispense.`
        : `Set dispense qty to ${maxUsable}`,
      'info'
    );
  };

  const handleGoToAddStock = (item) => {
    setOpenMenu(null);
    // Preserve edited quantities and batch selections before navigating to Add Stock
    writeSessionDraft(selectedBatches, dispenseQtys);
    const itemsPayload = items
      .filter((it) => it.dispense_status !== 'dispensed')
      .map((it) => ({
        item_id: it.id,
        stock_id: selectedBatches[it.id] ? parseInt(selectedBatches[it.id], 10) : null,
        dispense_quantity: dispenseQtys[it.id] !== undefined ? parseInt(dispenseQtys[it.id], 10) : it.quantity,
      }));
    pharmacyApi.saveDispenseDraft(id, { items: itemsPayload }).catch(() => {});

    const returnTo = encodeURIComponent(`/pharmacy/prescriptions/${id}/process`);
    navigate(`/pharmacy/inventory/add-stock?medicine_id=${item.medicine_id}&returnTo=${returnTo}`);
  };

  const handleOpenUnavailableModal = (item) => {
    setOpenMenu(null);
    setUnavailableItem(item);
    setUnavailablePreset('Out of stock');
    setUnavailableNote('');
    setUnavailableModalOpen(true);
  };

  const handleSubmitUnavailable = async (e) => {
    e.preventDefault();
    if (!unavailableItem || actionLockRef.current) return;
    const fullReason = unavailablePreset === 'Other'
      ? unavailableNote.trim()
      : unavailableNote.trim()
      ? `${unavailablePreset}: ${unavailableNote.trim()}`
      : unavailablePreset;

    if (!fullReason) {
      showToast('Reason is required', 'warning');
      return;
    }

    actionLockRef.current = true;
    setActionBusyItemId(unavailableItem.id);
    try {
      const res = await pharmacyApi.updateItemDispenseStatus(unavailableItem.id, {
        dispense_status: 'unavailable',
        hold_reason: fullReason
      });
      if (res.success) {
        showToast(`Marked "${unavailableItem.medicine_name}" as Unavailable / Dispense Later`, 'success');
        setUnavailableModalOpen(false);
        setUnavailableItem(null);
        await fetchPrescriptionDetails();
      } else {
        showToast(res.message || 'Failed to update item status', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to update item status', 'error');
    } finally {
      actionLockRef.current = false;
      setActionBusyItemId(null);
    }
  };

  const handleResumeDeferredItem = async (item) => {
    setOpenMenu(null);
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setActionBusyItemId(item.id);
    try {
      const res = await pharmacyApi.updateItemDispenseStatus(item.id, {
        dispense_status: 'pending',
        hold_reason: null
      });
      if (res.success) {
        showToast(`Resumed "${item.medicine_name}" for dispensing`, 'success');
        await fetchPrescriptionDetails();
      } else {
        showToast(res.message || 'Failed to resume item', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to resume item', 'error');
    } finally {
      actionLockRef.current = false;
      setActionBusyItemId(null);
    }
  };

  const handleOpenNotifyModal = (item) => {
    setOpenMenu(null);
    const chk = stockCheck[item.id];
    const isOutOrLow = !chk || chk.available_quantity < item.quantity;
    setNotifyItem(item);
    setNotifyIssueType(isOutOrLow ? 'medicine_unavailable' : 'dosage_clarification');
    setNotifyPriority(isOutOrLow ? 'high' : 'normal');
    setNotifyDescription(
      isOutOrLow
        ? `Stock unavailable/insufficient for ${item.medicine_name}${item.potency ? ` (${item.potency})` : ''} on Rx #${id} (Avail: ${chk?.available_quantity ?? 0}, Req: ${item.quantity}). Please advise.`
        : ''
    );
    setNotifyModalOpen(true);
  };

  const handleSubmitNotifyDoctor = async (e) => {
    e.preventDefault();
    if (!notifyItem || actionLockRef.current) return;
    if (!notifyDescription.trim()) {
      showToast('Please enter a note for the prescribing doctor', 'warning');
      return;
    }

    actionLockRef.current = true;
    setActionBusyItemId(notifyItem.id);
    try {
      const res = await axiosClient.post('/pharmacy/clarifications', {
        prescription_id: parseInt(id, 10),
        prescription_item_id: notifyItem.id,
        issue_type: notifyIssueType,
        priority: notifyPriority,
        description: notifyDescription.trim()
      });
      if (res.success) {
        showToast('Doctor notification / clarification logged successfully', 'success');
        setNotifyModalOpen(false);
        setNotifyItem(null);
        await fetchPrescriptionDetails();
      } else {
        showToast(res.message || 'Failed to notify doctor', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to send notification to doctor', 'error');
    } finally {
      actionLockRef.current = false;
      setActionBusyItemId(null);
    }
  };

  const handleOpenBatchOverrideModal = (item) => {
    setOpenMenu(null);
    setBatchModalItem(item);
    setOverrideBatchId(String(selectedBatches[item.id] || batchesByItem[item.id]?.[0]?.id || ''));
    setOverrideReason('');
    setBatchModalOpen(true);
  };

  const handleSubmitBatchOverride = async (e) => {
    e.preventDefault();
    if (!batchModalItem || actionLockRef.current) return;
    if (!overrideBatchId) {
      showToast('Please choose a batch', 'warning');
      return;
    }
    if (!overrideReason.trim()) {
      showToast('Reason is required for FEFO batch override audit trail', 'warning');
      return;
    }

    actionLockRef.current = true;
    setActionBusyItemId(batchModalItem.id);
    try {
      const qtyVal = parseInt(dispenseQtys[batchModalItem.id] || batchModalItem.quantity, 10);
      const res = await pharmacyApi.selectBatch(batchModalItem.id, {
        stock_id: parseInt(overrideBatchId, 10),
        dispense_quantity: qtyVal,
        override: true,
        reason: overrideReason.trim()
      });
      if (res.success) {
        const batchList = batchesByItem[batchModalItem.id] || [];
        const picked = batchList.find((b) => String(b.id) === String(overrideBatchId));
        const nextBatches = { ...selectedBatches, [batchModalItem.id]: parseInt(overrideBatchId, 10) };
        let nextQtys = { ...dispenseQtys };
        if (picked && qtyVal > picked.quantity) {
          nextQtys = { ...nextQtys, [batchModalItem.id]: picked.quantity };
        }
        setSelectedBatches(nextBatches);
        setDispenseQtys(nextQtys);
        writeSessionDraft(nextBatches, nextQtys);
        showToast('Batch selection overridden and logged in audit trail', 'success');
        setBatchModalOpen(false);
        setBatchModalItem(null);
      } else {
        showToast(res.message || 'Failed to update batch', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Batch override failed', 'error');
    } finally {
      actionLockRef.current = false;
      setActionBusyItemId(null);
    }
  };

  // Handle Save Draft
  const handleSaveDraft = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const itemsPayload = items
        .filter((item) => item.dispense_status !== 'dispensed')
        .map((item) => ({
          item_id: item.id,
          stock_id: selectedBatches[item.id] ? parseInt(selectedBatches[item.id], 10) : null,
          dispense_quantity: dispenseQtys[item.id] !== undefined ? parseInt(dispenseQtys[item.id], 10) : item.quantity,
          dispense_status: item.dispense_status,
          hold_reason: item.hold_reason || null
        }));

      const res = await pharmacyApi.saveDispenseDraft(id, { items: itemsPayload });
      if (res.success) {
        writeSessionDraft(selectedBatches, dispenseQtys);
        showToast('Dispensing draft saved successfully without deducting stock', 'success');
      } else {
        showToast(res.message || 'Failed to save draft', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Error saving dispensing draft', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Classify items for dispense / partial dispense
  const evaluateDispensePlan = () => {
    const toDispense = [];
    const remainingPending = [];
    const errors = [];

    for (const item of items) {
      if (item.dispense_status === 'dispensed') continue;

      const remainingReq = item.dispense_status === 'partially_dispensed'
        ? Math.max(0, item.quantity - (item.dispensed_quantity || 0))
        : item.quantity;

      const isDeferred = ['unavailable', 'on_hold', 'clarification_requested'].includes(item.dispense_status);
      const chk = stockCheck[item.id];
      const availBatches = batchesByItem[item.id] || [];
      const batchId = selectedBatches[item.id];
      const batchObj = availBatches.find((b) => String(b.id) === String(batchId));
      const clinicAvail = chk?.available_quantity ?? availBatches.reduce((s, b) => s + (b.quantity || 0), 0);

      if (isDeferred) {
        remainingPending.push({
          item,
          reason: item.hold_reason || item.dispense_status.replace(/_/g, ' '),
          remainingQty: remainingReq
        });
        continue;
      }

      if (clinicAvail <= 0 || availBatches.length === 0) {
        remainingPending.push({
          item,
          reason: chk?.expired_quantity > 0 ? 'Expired stock only (no valid batch)' : 'Out of stock',
          remainingQty: remainingReq
        });
        continue;
      }

      const rawQty = dispenseQtys[item.id] !== undefined ? parseInt(dispenseQtys[item.id], 10) : remainingReq;
      if (isNaN(rawQty) || rawQty < 0) {
        errors.push(`Enter a valid quantity for "${item.medicine_name}".`);
        continue;
      }
      if (rawQty === 0) {
        remainingPending.push({ item, reason: 'Qty set to 0 (deferred)', remainingQty: remainingReq });
        continue;
      }
      if (rawQty > remainingReq) {
        errors.push(`Dispense quantity (${rawQty}) exceeds remaining prescribed quantity (${remainingReq}) for "${item.medicine_name}".`);
        continue;
      }

      const singleBatch = batchObj || availBatches[0];
      const maxAllowedNow = canOverrideBatch && batchObj ? batchObj.quantity : clinicAvail;
      if (rawQty > maxAllowedNow) {
        errors.push(
          `Insufficient stock for "${item.medicine_name}". Available: ${maxAllowedNow}, requested: ${rawQty}. Use "Dispense Available Qty" or Add Stock.`
        );
        continue;
      }

      toDispense.push({
        item,
        stock_id: batchObj && rawQty <= batchObj.quantity ? parseInt(batchObj.id, 10) : null,
        dispense_quantity: rawQty,
        batch_number: singleBatch?.batch_number || 'Auto FEFO'
      });

      if (rawQty < remainingReq) {
        remainingPending.push({
          item,
          reason: `Partial dispense (${rawQty} of ${remainingReq} units now)`,
          remainingQty: remainingReq - rawQty
        });
      }
    }

    return { toDispense, remainingPending, errors };
  };

  const executeDispenseRequest = async (toDispenseItems) => {
    if (dispenseLockRef.current || submitting) return;
    dispenseLockRef.current = true;
    setSubmitting(true);
    try {
      const payload = {
        items: toDispenseItems.map((d) => ({
          item_id: d.item.id,
          ...(d.stock_id ? { stock_id: d.stock_id } : {}),
          dispense_quantity: d.dispense_quantity
        }))
      };

      const res = await pharmacyApi.completeDispensing(id, payload);
      if (res.success) {
        clearSessionDraft();
        setPartialConfirmOpen(false);
        showToast(res.message || 'Prescription dispensing completed successfully. Stock deducted.', 'success');
        setDispenseSuccess(res.data);
      } else {
        showToast(res.message || 'Failed to complete dispensing', 'error');
      }
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Error completing dispensing. Check stock availability.', 'error');
    } finally {
      dispenseLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleCompleteDispensing = async () => {
    if (dispenseLockRef.current || submitting) return;
    const { toDispense, remainingPending, errors } = evaluateDispensePlan();

    if (errors.length > 0) {
      showToast(errors[0], 'error');
      return;
    }

    if (toDispense.length === 0) {
      const names = remainingPending.map((p) => p.item.medicine_name).join(', ');
      showToast(
        names
          ? `Nothing can be dispensed right now (${names} unavailable/out of stock). Use "Add Stock" from row actions first.`
          : 'No items eligible to dispense.',
        'error'
      );
      return;
    }

    if (remainingPending.length > 0) {
      setPartialSummary({ toDispense, remainingPending });
      setPartialConfirmOpen(true);
      return;
    }

    await executeDispenseRequest(toDispense);
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center min-h-[60vh]">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (!prescriptionData) {
    return (
      <div className="p-8">
        <EmptyState
          icon={Pill}
          title="Prescription Not Found"
          description="The requested prescription could not be loaded or is not ready for pharmacy processing."
          actionText="Back to Prescription Queue"
          onAction={() => navigate('/pharmacy/queue')}
        />
      </div>
    );
  }

  const isPrescriptionReadOnly = ['dispensed', 'cancelled'].includes(prescriptionData.pharmacy_status);
  const { toDispense: previewDispensable, errors: previewErrors } = evaluateDispensePlan();
  const isDispenseBlocked = isPrescriptionReadOnly || submitting || (previewDispensable.length === 0 && previewErrors.length === 0);

  const dueAmt = parseFloat(prescriptionData.due_amount || 0);
  const payStatus = String(prescriptionData.payment_status || 'paid').toLowerCase();

  return (
    <div className="space-y-6 pb-12">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate('/pharmacy/queue')}
            className="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-xl transition cursor-pointer"
            title="Back to Queue"
            aria-label="Back to Queue"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold text-slate-800">
                Process Prescription #{prescriptionData.prescription_id}
              </h1>
              <span
                className={`text-xs font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider ${
                  prescriptionData.pharmacy_status === 'dispensed'
                    ? 'bg-emerald-100 text-emerald-800'
                    : prescriptionData.pharmacy_status === 'partially_dispensed'
                    ? 'bg-amber-100 text-amber-800'
                    : prescriptionData.pharmacy_status === 'cancelled'
                    ? 'bg-red-100 text-red-800'
                    : 'bg-blue-100 text-blue-800'
                }`}
              >
                {String(prescriptionData.pharmacy_status || 'Pending').replace(/_/g, ' ')}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Strict FEFO batch allocation &amp; stock verification
            </p>
          </div>
        </div>

        {/* Quick Actions */}
        <div className="flex items-center gap-2.5">
          {prescriptionData.pharmacy_status === 'partially_dispensed' && (
            <button
              type="button"
              onClick={() =>
                setDispenseSuccess({
                  prescription_id: prescriptionData.prescription_id,
                  pharmacy_status: prescriptionData.pharmacy_status,
                  dispensed_items_count: items.filter((i) => i.dispense_status === 'dispensed' || i.dispense_status === 'partially_dispensed').length
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5 text-slate-600" />
              <span>Print Slip</span>
            </button>
          )}
          <button
            onClick={handleSaveDraft}
            disabled={submitting || isPrescriptionReadOnly}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            <Save className="w-4 h-4 text-slate-600" />
            <span>Save Draft</span>
          </button>
          <button
            onClick={handleCompleteDispensing}
            disabled={isDispenseBlocked}
            title={
              isPrescriptionReadOnly
                ? `Prescription is ${prescriptionData.pharmacy_status}`
                : previewDispensable.length === 0 && previewErrors.length === 0
                ? 'No items currently dispensable — use Add Stock in row actions first'
                : 'Complete dispensing of eligible medicines'
            }
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-xs transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>
              {prescriptionData.pharmacy_status === 'dispensed'
                ? 'Already Dispensed'
                : prescriptionData.pharmacy_status === 'cancelled'
                ? 'Cancelled'
                : submitting
                ? 'Dispensing...'
                : 'Dispense Medicines'}
            </span>
          </button>
        </div>
      </div>

      {/* Dispensed / Cancelled Status Alert Banner */}
      {isPrescriptionReadOnly && (
        <div
          className={`rounded-2xl p-4 flex items-center gap-3 text-xs shadow-2xs border ${
            prescriptionData.pharmacy_status === 'cancelled'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          {prescriptionData.pharmacy_status === 'cancelled' ? (
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
          ) : (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          )}
          <div>
            <span className="font-bold">
              {prescriptionData.pharmacy_status === 'cancelled' ? 'Prescription Cancelled:' : 'Prescription Dispensed:'}
            </span>
            <span className="ml-1">
              {prescriptionData.pharmacy_status === 'cancelled'
                ? 'This prescription is cancelled and locked in read-only mode.'
                : 'Medicines for this prescription have already been issued to the patient and inventory stock has been deducted. Re-dispensing is locked.'}
            </span>
          </div>
        </div>
      )}

      {/* Patient & Handoff Banner */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <User className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Patient Details</p>
              <p className="text-sm font-bold text-slate-800">{safeDisplay(prescriptionData.patient_name)}</p>
              <p className="text-xs text-slate-500">
                Reg ID: {safeDisplay(prescriptionData.registration_id, `#${prescriptionData.patient_id}`)} • {safeDisplay(prescriptionData.gender, '-')}, {prescriptionData.age ? `${prescriptionData.age} yrs` : '-'}
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
              <Phone className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Contact &amp; Doctor</p>
              <p className="text-sm font-bold text-slate-800">{safeDisplay(prescriptionData.mobile_number, '-')}</p>
              <p className="text-xs text-slate-500">Prescribed by {prescriptionData.doctor_name ? `Dr. ${prescriptionData.doctor_name}` : '-'}</p>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">PRO Gating Status</p>
              <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                  PRO Completed
                </span>
                {payStatus === 'partially_paid' || payStatus === 'partial' ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
                    Partial Payment{dueAmt > 0.01 ? ` (Due: ${formatCurrency(dueAmt)})` : ''}
                  </span>
                ) : payStatus === 'due' || payStatus === 'pending' ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
                    Due{dueAmt > 0.01 ? `: ${formatCurrency(dueAmt)}` : ' Recorded'}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-800">
                    Paid
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Date &amp; Appointment</p>
              <p className="text-sm font-bold text-slate-800">
                {prescriptionData.appointment_date
                  ? new Date(prescriptionData.appointment_date).toLocaleDateString()
                  : new Date(prescriptionData.created_at).toLocaleDateString()}
              </p>
              <p className="text-xs text-slate-500">Appt #{prescriptionData.appointment_id || '-'}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Prescription Items Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="p-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-800">Prescription Medicines</h2>
            <p className="text-xs text-slate-500">
              Check stock availability, verify FEFO batch allocations, or resolve stock gaps using item actions.
            </p>
          </div>
          <span className="text-xs font-semibold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-lg">
            {items.length} {items.length === 1 ? 'Item' : 'Items'}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider">
                <th className="p-3.5">#</th>
                <th className="p-3.5">Medicine &amp; Potency</th>
                <th className="p-3.5">Dosage / Frequency</th>
                <th className="p-3.5">Duration</th>
                <th className="p-3.5">Stock Check</th>
                <th className="p-3.5">FEFO Batch Selection</th>
                <th className="p-3.5 text-center">Dispense Qty</th>
                <th className="p-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item, idx) => {
                const chk = stockCheck[item.id];
                const availableBatches = batchesByItem[item.id] || [];
                const currentBatchId = selectedBatches[item.id];
                const selectedBatchObj = availableBatches.find((b) => String(b.id) === String(currentBatchId)) || availableBatches[0] || null;
                const reqQty = item.quantity;
                const remainingReqQty = item.dispense_status === 'partially_dispensed'
                  ? Math.max(0, reqQty - (item.dispensed_quantity || 0))
                  : reqQty;
                const currentDispQty = parseInt(dispenseQtys[item.id] !== undefined ? dispenseQtys[item.id] : remainingReqQty, 10);
                const clinicAvail = chk?.available_quantity ?? availableBatches.reduce((sum, b) => sum + (b.quantity || 0), 0);
                const expiredQty = chk?.expired_quantity ?? 0;

                const isItemDispensed = item.dispense_status === 'dispensed';
                const isItemLocked = isItemDispensed || isPrescriptionReadOnly;
                const isItemDeferred = ['unavailable', 'on_hold', 'clarification_requested'].includes(item.dispense_status);

                const isQtyEdited = !isItemLocked && !isNaN(currentDispQty) && currentDispQty !== remainingReqQty;
                const isOutOfStock = clinicAvail <= 0 || availableBatches.length === 0;
                const isLowStock = !isOutOfStock && clinicAvail < remainingReqQty;
                const isBatchInsufficient = Boolean(selectedBatchObj && !isNaN(currentDispQty) && currentDispQty > selectedBatchObj.quantity);
                const isBusy = actionBusyItemId === item.id;

                // Overflow menu items per row state & role
                const overflowActions = [];
                if (!isItemLocked) {
                  if (isOutOfStock || isLowStock) {
                    if (isLowStock && !isItemDeferred) {
                      overflowActions.push({ label: 'View Stock & Batches', icon: Eye, onClick: () => handleOpenViewStock(item) });
                    }
                    if (!isItemDeferred) {
                      overflowActions.push({ label: 'Mark Unavailable / Dispense Later', icon: PauseCircle, onClick: () => handleOpenUnavailableModal(item) });
                    }
                    if (isItemDeferred) {
                      overflowActions.push({ label: 'Resume Item for Dispense', icon: PlayCircle, onClick: () => handleResumeDeferredItem(item) });
                    }
                    if (item.dispense_status !== 'clarification_requested') {
                      overflowActions.push({ label: 'Notify Doctor (Clarification)', icon: MessageSquareWarning, onClick: () => handleOpenNotifyModal(item) });
                    }
                    if (isQtyEdited) {
                      overflowActions.push({ label: 'Reset Dispense Qty', icon: RotateCcw, onClick: () => handleResetQty(item) });
                    }
                  }
                  if (canOverrideBatch && availableBatches.length > 1 && !isOutOfStock && !isItemDeferred && (isLowStock || isOutOfStock)) {
                    overflowActions.push({ label: 'Change Batch (FEFO Override)', icon: SlidersHorizontal, onClick: () => handleOpenBatchOverrideModal(item) });
                  }
                }

                return (
                  <tr
                    key={item.id}
                    className={`transition ${
                      isItemDispensed
                        ? 'bg-emerald-50/40'
                        : isItemDeferred
                        ? 'bg-amber-50/40'
                        : 'hover:bg-slate-50/70'
                    }`}
                  >
                    <td className="p-3.5 font-bold text-slate-400">{idx + 1}</td>

                    {/* Medicine & Potency */}
                    <td className="p-3.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-slate-800 text-sm">{safeDisplay(item.medicine_name)}</span>
                        {item.dispense_status === 'dispensed' && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 uppercase">
                            Dispensed ({item.dispensed_quantity}/{item.quantity})
                          </span>
                        )}
                        {item.dispense_status === 'partially_dispensed' && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 uppercase">
                            Partial ({item.dispensed_quantity}/{item.quantity} sent)
                          </span>
                        )}
                        {item.dispense_status === 'unavailable' && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 uppercase">
                            Dispense Later
                          </span>
                        )}
                        {item.dispense_status === 'on_hold' && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 uppercase">
                            On Hold
                          </span>
                        )}
                        {item.dispense_status === 'clarification_requested' && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-800 uppercase">
                            Doctor Notified
                          </span>
                        )}
                      </div>
                      <div className="text-slate-500 text-xs">
                        {item.generic_name || 'Homeopathic Dilution'}{item.potency ? ` • ${item.potency}` : ''}
                      </div>
                      {item.hold_reason && isItemDeferred && (
                        <div className="text-amber-800 text-[11px] font-medium mt-0.5">
                          Reason: {item.hold_reason}
                        </div>
                      )}
                      {item.instructions && (
                        <div className="text-slate-400 text-2xs italic mt-0.5">"{item.instructions}"</div>
                      )}
                    </td>

                    {/* Dosage / Frequency */}
                    <td className="p-3.5">
                      <div className="font-semibold text-slate-700">{safeDisplay(item.frequency, '1-0-1')}</div>
                      <div className="text-slate-500 text-2xs">{safeDisplay(item.dosage, '4 pills')}</div>
                    </td>

                    {/* Duration Days */}
                    <td className="p-3.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-slate-800 text-sm">
                          {item.duration_days || Math.max(1, Math.round(item.quantity / 2))}
                        </span>
                        <span className="text-slate-500 text-xs">days</span>
                        {!isItemLocked && (
                          <button
                            type="button"
                            onClick={() => handleOpenModifyModal(item)}
                            className="p-1 text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded transition cursor-pointer"
                            title="Modify Duration Days"
                            aria-label="Modify Duration Days"
                          >
                            <FileEdit className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>

                    {/* Stock Check Status */}
                    <td className="p-3.5">
                      {isItemDispensed ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-bold uppercase tracking-wider bg-emerald-100 text-emerald-800">
                          <CheckCircle2 className="w-3 h-3" />
                          Issued
                        </span>
                      ) : chk ? (
                        <div>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-bold uppercase tracking-wider ${
                              chk.status === 'available'
                                ? 'bg-emerald-100 text-emerald-800'
                                : chk.status === 'partially_available'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-red-100 text-red-800'
                            }`}
                          >
                            {chk.status === 'available' ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                            {chk.status === 'out_of_stock' && expiredQty > 0
                              ? 'EXPIRED STOCK ONLY'
                              : chk.status === 'out_of_stock'
                              ? 'OUT_OF_STOCK'
                              : chk.status === 'partially_available'
                              ? 'LOW_STOCK'
                              : 'IN_STOCK'}
                          </span>
                          <p className="text-2xs text-slate-600 mt-0.5">
                            Avail: {clinicAvail} / Req: {remainingReqQty}
                          </p>
                          <p className="text-2xs text-slate-400">
                            Clinic Total: {clinicAvail}{expiredQty > 0 ? ` (${expiredQty} exp)` : ''}
                          </p>
                        </div>
                      ) : (
                        <span className="text-slate-400 text-2xs">Checking...</span>
                      )}
                    </td>

                    {/* FEFO Batch Selector */}
                    <td className="p-3.5 min-w-[220px]">
                      {isItemDispensed ? (
                        <div className="text-xs text-emerald-800 font-semibold">
                          <span>Dispensed: {item.dispensed_quantity ?? item.quantity} unit(s)</span>
                        </div>
                      ) : availableBatches.length > 0 ? (
                        <div>
                          {canOverrideBatch && !isPrescriptionReadOnly && !isItemDeferred ? (
                            <select
                              value={selectedBatches[item.id] || ''}
                              onChange={(e) => {
                                const newBatchId = e.target.value;
                                if (String(newBatchId) !== String(availableBatches[0]?.id)) {
                                  // Require audit reason when overriding earliest FEFO batch
                                  setBatchModalItem(item);
                                  setOverrideBatchId(newBatchId);
                                  setOverrideReason('');
                                  setBatchModalOpen(true);
                                  return;
                                }
                                const nextBatches = { ...selectedBatches, [item.id]: newBatchId };
                                setSelectedBatches(nextBatches);
                                writeSessionDraft(nextBatches, dispenseQtys);
                              }}
                              className={`w-full bg-white border text-xs rounded-lg p-1.5 focus:ring-2 focus:outline-hidden font-medium ${
                                isBatchInsufficient ? 'border-amber-400 text-amber-800 focus:ring-amber-500' : 'border-slate-200 text-slate-800 focus:ring-blue-500'
                              }`}
                            >
                              {availableBatches.map((batch) => {
                                const expDate = batch.expiry_date
                                  ? new Date(batch.expiry_date).toLocaleDateString()
                                  : 'No Exp';
                                return (
                                  <option key={batch.id} value={batch.id}>
                                    {batch.batch_number} (Exp: {expDate} | Stk: {batch.quantity}){batch.quantity < remainingReqQty ? ' - Low Stock' : ''}
                                  </option>
                                );
                              })}
                            </select>
                          ) : (
                            <div className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-800">
                              {selectedBatchObj?.batch_number || availableBatches[0]?.batch_number} (Exp:{' '}
                              {selectedBatchObj?.expiry_date
                                ? new Date(selectedBatchObj.expiry_date).toLocaleDateString()
                                : '-'} | Stk: {selectedBatchObj?.quantity ?? 0})
                            </div>
                          )}
                          {selectedBatchObj && (
                            <div className="text-2xs mt-0.5">
                              <span className="text-slate-500">
                                FEFO Auto • MRP: ₹{selectedBatchObj.mrp || '0.00'} • Expiry:{' '}
                                {new Date(selectedBatchObj.expiry_date).toLocaleDateString()}
                              </span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="text-red-500 font-semibold text-2xs flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {expiredQty > 0 ? 'Only expired batches in branch' : 'No valid FEFO batch in stock'}
                          </span>
                        </div>
                      )}
                    </td>

                    {/* Dispense Qty */}
                    <td className="p-3.5 text-center">
                      <input
                        type="number"
                        min="0"
                        max={remainingReqQty}
                        disabled={isItemLocked || isItemDeferred || isOutOfStock}
                        value={dispenseQtys[item.id] !== undefined ? dispenseQtys[item.id] : remainingReqQty}
                        onChange={(e) => {
                          const nextQtys = { ...dispenseQtys, [item.id]: e.target.value };
                          setDispenseQtys(nextQtys);
                          writeSessionDraft(selectedBatches, nextQtys);
                        }}
                        className={`w-16 text-center bg-white border text-xs rounded-lg p-1.5 font-bold focus:ring-2 focus:outline-hidden disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed ${
                          isBatchInsufficient && !canOverrideBatch && clinicAvail < currentDispQty
                            ? 'border-red-400 text-red-700 focus:ring-red-500'
                            : 'border-slate-200 text-slate-800 focus:ring-blue-500'
                        }`}
                      />
                      {!isItemLocked && !isOutOfStock && (
                        <p className="text-2xs mt-0.5 text-slate-400">
                          Max Avail: {clinicAvail}
                        </p>
                      )}
                    </td>

                    {/* State-Aware & Role-Scoped Row Actions */}
                    <td className="p-3.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1">
                        {/* Read-only / Dispensed / Cancelled: View Stock & Batches only */}
                        {isItemLocked && (
                          <button
                            type="button"
                            onClick={() => handleOpenViewStock(item)}
                            title="View Stock & Batches"
                            aria-label="View Stock and Batches"
                            className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                        )}

                        {/* Deferred (Unavailable / On Hold / Clarification): View + Add Stock (if needed) + Overflow */}
                        {!isItemLocked && isItemDeferred && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleOpenViewStock(item)}
                              title="View Stock & Batches"
                              aria-label="View Stock and Batches"
                              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {(isOutOfStock || isLowStock) && (
                              <button
                                type="button"
                                onClick={() => handleGoToAddStock(item)}
                                title="Add Stock"
                                aria-label="Add Stock"
                                className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-emerald-700 hover:bg-emerald-50 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                              >
                                <PackagePlus className="w-4 h-4" />
                              </button>
                            )}
                          </>
                        )}

                        {/* Active Out of Stock: View + Add Stock + Overflow (Mark Unavailable / Notify Doctor) */}
                        {!isItemLocked && !isItemDeferred && isOutOfStock && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleOpenViewStock(item)}
                              title="View Stock & Batches"
                              aria-label="View Stock and Batches"
                              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleGoToAddStock(item)}
                              title="Add Stock"
                              aria-label="Add Stock"
                              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-emerald-700 hover:bg-emerald-50 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                            >
                              <PackagePlus className="w-4 h-4" />
                            </button>
                          </>
                        )}

                        {/* Active Low Stock: Dispense Available Qty + Add Stock + Overflow */}
                        {!isItemLocked && !isItemDeferred && isLowStock && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleDispenseAvailableQty(item)}
                              title={`Dispense Available Qty (${clinicAvail})`}
                              aria-label="Dispense Available Qty"
                              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-amber-700 hover:bg-amber-50 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                            >
                              <ArrowDownToLine className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleGoToAddStock(item)}
                              title="Add Stock"
                              aria-label="Add Stock"
                              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-emerald-700 hover:bg-emerald-50 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                            >
                              <PackagePlus className="w-4 h-4" />
                            </button>
                          </>
                        )}

                        {/* Active In Stock: View Stock & Batches + Reset Qty (if edited) + Change Batch (Super Admin only) */}
                        {!isItemLocked && !isItemDeferred && !isOutOfStock && !isLowStock && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleOpenViewStock(item)}
                              title="View Stock & Batches"
                              aria-label="View Stock and Batches"
                              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {isQtyEdited && (
                              <button
                                type="button"
                                onClick={() => handleResetQty(item)}
                                title={`Reset Qty to ${remainingReqQty}`}
                                aria-label="Reset Qty"
                                className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-amber-700 hover:bg-amber-50 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                              >
                                <RotateCcw className="w-4 h-4" />
                              </button>
                            )}
                            {canOverrideBatch && availableBatches.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleOpenBatchOverrideModal(item)}
                                title="Change Batch (FEFO Override)"
                                aria-label="Change Batch"
                                className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-indigo-700 hover:bg-indigo-50 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                              >
                                <SlidersHorizontal className="w-4 h-4" />
                              </button>
                            )}
                          </>
                        )}

                        {/* Overflow three-dot menu when extra actions apply */}
                        {overflowActions.length > 0 && (
                          <button
                            type="button"
                            disabled={isBusy}
                            aria-label="More item actions"
                            aria-expanded={openMenu?.itemId === item.id}
                            title="More actions"
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              setOpenMenu((prev) =>
                                prev?.itemId === item.id
                                  ? null
                                  : {
                                      itemId: item.id,
                                      actions: overflowActions,
                                      top: rect.bottom + 6,
                                      right: Math.max(12, window.innerWidth - rect.right)
                                    }
                              );
                            }}
                            className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>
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

      {/* Fixed Overflow Menu Portal (never clipped by table horizontal scroll) */}
      {openMenu && createPortal(
        <div
          ref={menuRef}
          style={{ position: 'fixed', top: `${openMenu.top}px`, right: `${openMenu.right}px`, zIndex: 70 }}
          className="w-60 bg-white rounded-xl border border-slate-200 shadow-lg py-1.5 text-xs animate-in fade-in zoom-in-95 duration-100"
        >
          {openMenu.actions.map((act, idx) => {
            const IconComp = act.icon;
            return (
              <button
                key={idx}
                type="button"
                onClick={act.onClick}
                className="w-full px-3.5 py-2 text-left text-slate-700 hover:bg-slate-50 hover:text-slate-900 font-semibold flex items-center gap-2 transition cursor-pointer focus:outline-none focus-visible:bg-blue-50"
              >
                <IconComp className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span>{act.label}</span>
              </button>
            );
          })}
        </div>,
        document.body
      )}

      {/* View Stock & Batches Read-Only Modal */}
      <Modal
        isOpen={stockModalOpen}
        onClose={() => setStockModalOpen(false)}
        maxWidth="max-w-2xl"
        title={`Stock & Batches — ${safeDisplay(stockModalItem?.medicine_name)}${stockModalItem?.potency ? ` (${stockModalItem.potency})` : ''}`}
      >
        {stockModalLoading ? (
          <div className="py-8 flex justify-center">
            <LoadingSpinner label="Loading branch batches..." />
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            {(() => {
              const summary = stockModalData?.summary || {};
              const batches = stockModalData?.batches || [];
              const clinicTotal = summary.clinic_total ?? 0;
              const expiredQty = summary.expired_quantity ?? 0;

              return (
                <>
                  <div className="grid grid-cols-3 gap-3 p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">Valid Clinic Total</span>
                      <span className="text-sm font-black text-emerald-700">{clinicTotal} units</span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">Expired Stock</span>
                      <span className={`text-sm font-black ${expiredQty > 0 ? 'text-red-600' : 'text-slate-600'}`}>
                        {expiredQty} units
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">Batches Recorded</span>
                      <span className="text-sm font-black text-slate-800">{batches.length}</span>
                    </div>
                  </div>

                  {clinicTotal === 0 && (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 font-semibold flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        {expiredQty > 0
                          ? `No valid FEFO batch can be allocated because all positive batches in this branch are expired (${expiredQty} expired unit(s)).`
                          : batches.length > 0
                          ? 'No valid FEFO batch in stock — existing batches in this branch have 0 remaining units.'
                          : 'No stock batches have been received for this medicine & potency in this branch yet.'}
                      </span>
                    </div>
                  )}

                  {batches.length === 0 ? (
                    <p className="text-center text-slate-500 py-6 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                      Zero stock batches recorded in this branch.
                    </p>
                  ) : (
                    <div className="border border-slate-200 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase">
                          <tr>
                            <th className="py-2.5 px-3">Batch No</th>
                            <th className="py-2.5 px-3">Expiry</th>
                            <th className="py-2.5 px-3 text-right">Available Qty</th>
                            <th className="py-2.5 px-3 text-right">MRP</th>
                            <th className="py-2.5 px-3 text-center">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {batches.map((b) => {
                            const status = b.batch_status || (b.quantity <= 0 ? 'depleted' : 'valid');
                            return (
                              <tr key={b.id}>
                                <td className="py-2.5 px-3 font-mono font-bold text-slate-800">{safeDisplay(b.batch_number)}</td>
                                <td className="py-2.5 px-3 text-slate-600">
                                  {b.expiry_date ? new Date(b.expiry_date).toLocaleDateString('en-IN') : '-'}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">{b.quantity ?? 0}</td>
                                <td className="py-2.5 px-3 text-right font-mono text-slate-600">
                                  {b.mrp ? formatCurrency(b.mrp) : '-'}
                                </td>
                                <td className="py-2.5 px-3 text-center">
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                      status === 'valid'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : status === 'near_expiry'
                                        ? 'bg-amber-100 text-amber-800'
                                        : status === 'expired'
                                        ? 'bg-red-100 text-red-800'
                                        : 'bg-slate-100 text-slate-600'
                                    }`}
                                  >
                                    {status.replace(/_/g, ' ')}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}
      </Modal>

      {/* Mark Unavailable / Dispense Later Modal */}
      <Modal
        isOpen={unavailableModalOpen}
        onClose={() => setUnavailableModalOpen(false)}
        title={`Mark Unavailable / Dispense Later — ${safeDisplay(unavailableItem?.medicine_name)}`}
      >
        <form onSubmit={handleSubmitUnavailable} className="space-y-4 text-xs">
          <p className="text-slate-600">
            This keeps the item on the prescription as pending so remaining in-stock items can be dispensed now and this item can be completed later.
          </p>

          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
              Reason Category *
            </label>
            <select
              value={unavailablePreset}
              onChange={(e) => setUnavailablePreset(e.target.value)}
              className="w-full bg-white border border-slate-200 rounded-xl p-2.5 font-semibold text-slate-800 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
            >
              <option value="Out of stock">Out of stock</option>
              <option value="Patient declined">Patient declined</option>
              <option value="Other">Other</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
              Notes {unavailablePreset === 'Other' ? '*' : '(Optional)'}
            </label>
            <textarea
              rows="2"
              required={unavailablePreset === 'Other'}
              value={unavailableNote}
              onChange={(e) => setUnavailableNote(e.target.value)}
              placeholder="Provide details (e.g. supplier delivery expected tomorrow morning)..."
              className="w-full bg-white border border-slate-200 rounded-xl p-2.5 text-slate-800 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setUnavailableModalOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={actionBusyItemId === unavailableItem?.id}
              className="px-4 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition disabled:opacity-50 cursor-pointer"
            >
              {actionBusyItemId === unavailableItem?.id ? 'Saving...' : 'Confirm Dispense Later'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Notify Doctor (Clarification) Modal */}
      <Modal
        isOpen={notifyModalOpen}
        onClose={() => setNotifyModalOpen(false)}
        title={`Notify Doctor — ${safeDisplay(notifyItem?.medicine_name)}`}
      >
        <form onSubmit={handleSubmitNotifyDoctor} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Issue Type *
              </label>
              <select
                value={notifyIssueType}
                onChange={(e) => setNotifyIssueType(e.target.value)}
                className="w-full bg-white border border-slate-200 rounded-xl p-2.5 font-semibold text-slate-800 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
              >
                <option value="medicine_unavailable">Medicine / Stock Unavailable</option>
                <option value="substitution_request">Substitution Needed (Potency / Alt)</option>
                <option value="dosage_clarification">Dosage / Frequency Clarification</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Priority *
              </label>
              <select
                value={notifyPriority}
                onChange={(e) => setNotifyPriority(e.target.value)}
                className="w-full bg-white border border-slate-200 rounded-xl p-2.5 font-semibold text-slate-800 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
              >
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
              Message to Prescribing Doctor *
            </label>
            <textarea
              rows="3"
              required
              value={notifyDescription}
              onChange={(e) => setNotifyDescription(e.target.value)}
              placeholder="Explain stock unavailability or clarification needed..."
              className="w-full bg-white border border-slate-200 rounded-xl p-2.5 text-slate-800 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setNotifyModalOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={actionBusyItemId === notifyItem?.id}
              className="px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition disabled:opacity-50 cursor-pointer"
            >
              {actionBusyItemId === notifyItem?.id ? 'Sending...' : 'Send Notification'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Change Batch (FEFO Override - Super Admin only) Modal */}
      {canOverrideBatch && (
        <Modal
          isOpen={batchModalOpen}
          onClose={() => setBatchModalOpen(false)}
          title={`Override FEFO Batch — ${safeDisplay(batchModalItem?.medicine_name)}`}
        >
          <form onSubmit={handleSubmitBatchOverride} className="space-y-4 text-xs">
            {(() => {
              const bList = batchesByItem[batchModalItem?.id] || [];
              const earliest = bList[0];
              const isSkipping = earliest && String(overrideBatchId) !== String(earliest.id);
              return (
                <>
                  {isSkipping && (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 font-semibold flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        Warning: You are skipping earlier-expiring FEFO batch <strong>{earliest.batch_number}</strong> (Exp:{' '}
                        {new Date(earliest.expiry_date).toLocaleDateString('en-IN')}). Audit reason is mandatory.
                      </span>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Select Valid Batch *
                    </label>
                    <select
                      value={overrideBatchId}
                      onChange={(e) => setOverrideBatchId(e.target.value)}
                      className="w-full bg-white border border-slate-200 rounded-xl p-2.5 font-semibold text-slate-800 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                    >
                      {bList.map((b, i) => (
                        <option key={b.id} value={b.id}>
                          {b.batch_number} (Exp: {new Date(b.expiry_date).toLocaleDateString('en-IN')} | Stk: {b.quantity}){i === 0 ? ' [FEFO Recommended]' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Override Reason *
                    </label>
                    <textarea
                      rows="2"
                      required
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                      placeholder="e.g. Damaged primary strip / patient requires longer expiry for travel..."
                      className="w-full bg-white border border-slate-200 rounded-xl p-2.5 text-slate-800 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                    />
                  </div>
                </>
              );
            })()}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setBatchModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={actionBusyItemId === batchModalItem?.id}
                className="px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition disabled:opacity-50 cursor-pointer"
              >
                {actionBusyItemId === batchModalItem?.id ? 'Applying...' : 'Confirm Batch Override'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Partial Dispense Confirmation Modal */}
      <Modal
        isOpen={partialConfirmOpen}
        onClose={() => setPartialConfirmOpen(false)}
        title="Confirm Partial Prescription Dispense"
      >
        <div className="space-y-4 text-xs">
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 font-medium">
            Some items cannot be fully dispensed in this visit. Confirming will deduct stock for ready items and set the prescription status to{' '}
            <strong>Partially Dispensed</strong> so remaining items stay completable later.
          </div>

          <div className="space-y-2">
            <p className="font-bold text-emerald-800 uppercase tracking-wider text-[11px]">
              Will Dispense Now ({partialSummary.toDispense.length})
            </p>
            <div className="border border-emerald-200 bg-emerald-50/40 rounded-xl divide-y divide-emerald-100">
              {partialSummary.toDispense.map((d) => (
                <div key={d.item.id} className="px-3 py-2 flex items-center justify-between">
                  <span className="font-bold text-slate-800">
                    {d.item.medicine_name}{d.item.potency ? ` (${d.item.potency})` : ''}
                  </span>
                  <span className="font-mono font-bold text-emerald-700">{d.dispense_quantity} unit(s)</span>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <p className="font-bold text-amber-800 uppercase tracking-wider text-[11px]">
              Will Remain Pending / Unavailable ({partialSummary.remainingPending.length})
            </p>
            <div className="border border-amber-200 bg-amber-50/40 rounded-xl divide-y divide-amber-100">
              {partialSummary.remainingPending.map((p) => (
                <div key={p.item.id} className="px-3 py-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-slate-800">
                      {p.item.medicine_name}{p.item.potency ? ` (${p.item.potency})` : ''}
                    </div>
                    <div className="text-[11px] text-amber-800">{p.reason}</div>
                  </div>
                  <span className="font-mono font-bold text-amber-800 shrink-0">{p.remainingQty} pending</span>
                </div>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setPartialConfirmOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => executeDispenseRequest(partialSummary.toDispense)}
              className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Dispensing...' : 'Proceed with Partial Dispense'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Modify Days Modal */}
      <Modal
        isOpen={modifyModalOpen}
        onClose={() => setModifyModalOpen(false)}
        title={`Modify Duration — ${safeDisplay(activeItemForModify?.medicine_name)}`}
      >
        <form onSubmit={handleSaveModifiedDays} className="space-y-4">
          <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 leading-relaxed">
            <p className="font-bold flex items-center gap-1">
              <Info className="w-4 h-4 text-blue-600 shrink-0" />
              Pharmacist Operational Privilege
            </p>
            You are authorized to adjust duration days for patient availability/refill reasons. The backend will
            automatically recalculate the dispense quantity and record a compliant audit log.
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
              Modified Duration (Days) *
            </label>
            <input
              type="number"
              min="1"
              max="365"
              value={modifiedDays}
              onChange={(e) => setModifiedDays(e.target.value)}
              className="w-full bg-white border border-slate-200 text-slate-800 text-sm rounded-xl p-2.5 font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
              Reason for Duration Modification *
            </label>
            <textarea
              rows="3"
              value={modifyReason}
              onChange={(e) => setModifyReason(e.target.value)}
              placeholder="e.g. Patient traveling, requested 15 days supply instead of 30 days..."
              className="w-full bg-white border border-slate-200 text-slate-800 text-xs rounded-xl p-2.5 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
              required
            />
          </div>

          {/* Modification History */}
          {!historyLoading && modificationsHistory.length > 0 && (
            <div className="border-t border-slate-200 pt-3">
              <p className="text-2xs font-bold text-slate-500 uppercase tracking-wider mb-2 flex items-center gap-1">
                <History className="w-3.5 h-3.5" />
                Previous Duration Changes
              </p>
              <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1 text-2xs">
                {modificationsHistory.map((m) => (
                  <div key={m.id} className="p-2 bg-slate-50 rounded-lg border border-slate-100">
                    <span className="font-bold text-slate-700">
                      {m.original_value} days → {m.modified_value} days
                    </span>{' '}
                    • Reason: <span className="italic text-slate-600">"{m.reason}"</span> by{' '}
                    <span className="font-semibold text-slate-800">{m.modified_by_name || 'Pharmacist'}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setModifyModalOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Recalculating...' : 'Apply & Recalculate'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Dispensing Completed Slip / Success Modal */}
      {dispenseSuccess && (
        <Modal
          isOpen={!!dispenseSuccess}
          onClose={() => {
            setDispenseSuccess(null);
            fetchPrescriptionDetails();
          }}
          title={dispenseSuccess.pharmacy_status === 'partially_dispensed' ? 'Partial Dispensing Completed' : 'Dispensing Completed Successfully'}
        >
          <div className="space-y-4 text-center py-2">
            <div className="w-14 h-14 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-800">
                Prescription #{dispenseSuccess.prescription_id}{' '}
                {dispenseSuccess.pharmacy_status === 'partially_dispensed' ? 'Partially Dispensed' : 'Dispensed'}
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                {dispenseSuccess.pharmacy_status === 'partially_dispensed'
                  ? 'Stock has been deducted for issued items. Pending items remain on this prescription for later completion.'
                  : 'Stock has been decremented from inventory batches. Patient handoff is complete.'}
              </p>
            </div>

            <div className="bg-slate-50 p-4 rounded-xl text-left border border-slate-200 text-xs space-y-1">
              <p>
                <span className="font-semibold text-slate-600">Patient:</span>{' '}
                <span className="font-bold text-slate-800">{safeDisplay(prescriptionData.patient_name)}</span>
              </p>
              <p>
                <span className="font-semibold text-slate-600">Dispense Status:</span>{' '}
                <span className="font-bold text-emerald-700 uppercase">
                  {String(dispenseSuccess.pharmacy_status || '').replace(/_/g, ' ')}
                </span>
              </p>
              <p>
                <span className="font-semibold text-slate-600">Items Processed:</span>{' '}
                <span className="font-bold text-slate-800">{dispenseSuccess.dispensed_items_count} item(s)</span>
              </p>
            </div>

            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>Print Dispensing Slip</span>
              </button>
              <button
                onClick={() => {
                  setDispenseSuccess(null);
                  navigate('/pharmacy/queue');
                }}
                className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition cursor-pointer"
              >
                <span>Back to Queue</span>
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Printable Pharmacy Dispensing Slip */}
      {dispenseSuccess &&
        prescriptionData &&
        createPortal(
          <div id="print-root-dispensing" style={{ display: 'none' }}>
            <div className="bg-white text-black p-6 space-y-4 text-xs font-sans">
              <ClinicPrintHeader
                branchName={prescriptionData.branch_name || user?.branch_name}
                branchAddress={prescriptionData.branch_address}
                branchPhone={prescriptionData.branch_phone}
                branchEmail={prescriptionData.branch_email}
                rightBadge="Pharmacy Dispensing Slip"
                rightTitle={`RX #${dispenseSuccess.prescription_id}`}
                rightSubtitle={new Date().toLocaleDateString('en-IN')}
              />

              <div className="grid grid-cols-2 gap-3 p-3 border border-slate-300 rounded text-xs">
                <div>
                  <div><strong>Patient:</strong> {safeDisplay(prescriptionData.patient_name)}</div>
                  <div><strong>Reg No:</strong> {prescriptionData.registration_id || `REG-${prescriptionData.patient_id || ''}`}</div>
                  <div><strong>Mobile:</strong> {safeDisplay(prescriptionData.mobile_number)}</div>
                </div>
                <div className="text-right">
                  <div><strong>Status:</strong> {String(dispenseSuccess.pharmacy_status || 'dispensed').replace(/_/g, ' ').toUpperCase()}</div>
                  <div><strong>Doctor:</strong> {prescriptionData.doctor_name ? `Dr. ${prescriptionData.doctor_name}` : '-'}</div>
                  <div><strong>Dispensed By:</strong> {user?.full_name || user?.username || 'Pharmacist'}</div>
                </div>
              </div>

              <table className="w-full text-left border-collapse border border-slate-300 text-xs">
                <thead>
                  <tr className="border-b border-slate-300 bg-slate-50 font-bold">
                    <th className="py-2 px-2.5 border-r border-slate-300">#</th>
                    <th className="py-2 px-2.5 border-r border-slate-300">Medicine</th>
                    <th className="py-2 px-2.5 border-r border-slate-300">Potency / Dosage</th>
                    <th className="py-2 px-2.5 text-right">Qty Dispensed</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it, idx) => (
                    <tr key={it.id || idx} className="border-b border-slate-200">
                      <td className="py-1.5 px-2.5 border-r border-slate-200">{idx + 1}</td>
                      <td className="py-1.5 px-2.5 border-r border-slate-200 font-semibold">{safeDisplay(it.medicine_name)}</td>
                      <td className="py-1.5 px-2.5 border-r border-slate-200">
                        {[it.potency, it.dosage, it.frequency].filter(Boolean).join(' • ') || '-'}
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-mono font-bold">
                        {dispenseQtys[it.id] ?? it.dispensed_quantity ?? it.quantity ?? 0}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>,
          document.body
        )}

      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 12mm; }
          #root { display: none !important; }
          #print-root-dispensing { display: block !important; width: 100% !important; background: #ffffff !important; }
        }
      `}</style>
    </div>
  );
};
