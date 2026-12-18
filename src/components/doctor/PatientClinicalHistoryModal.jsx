import React, { useEffect, useState, useMemo } from 'react';
import { Modal } from '../common/Modal';
import { LoadingSpinner } from '../common/LoadingSpinner';
import { doctorApi } from '../../api';
import { useAuth } from '../../context/AuthContext';
import { CLINIC_INFO } from '../../config/clinicInfo';
import { formatDisplayDate, parse24hTo12hParts } from '../../utils/dateUtils';
import {
  History,
  FileText,
  Activity,
  AlertCircle,
  Stethoscope,
  ClipboardList,
  Pill,
  CheckCircle,
  CalendarDays,
  User,
  Printer,
} from 'lucide-react';

function formatVisitDateTime(consult) {
  const dateSource = consult?.appointment_date || consult?.created_at;
  const dateStr = formatDisplayDate(dateSource);
  if (consult?.appointment_time) {
    const { hour12, minute, period } = parse24hTo12hParts(consult.appointment_time);
    return `${dateStr} • ${hour12}:${minute} ${period}`;
  }
  return dateStr;
}

function formatJsonList(val) {
  if (!Array.isArray(val) || val.length === 0) return [];
  return val
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') return item.name || item.label || item.title || '';
      return '';
    })
    .filter(Boolean);
}

const formatAppointmentTypeLabel = (type) => {
  const labels = {
    followup: 'Follow-up',
    pickup: 'Pickup',
    courier: 'Courier',
    renewal: 'Renewal',
    new: 'New Visit',
  };
  return labels[String(type || '').toLowerCase()] || 'New Visit';
};

const escapeHtml = (val) => {
  if (val === null || val === undefined || String(val).trim() === '') return '—';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '<br/>');
};

const InfoBlock = ({ label, value }) => (
  <div className="bg-slate-50 rounded-xl p-2.5 border border-slate-100">
    <div className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">{label}</div>
    <div className="text-xs text-slate-900 font-medium mt-0.5 whitespace-pre-line break-words">
      {value !== null && value !== undefined && String(value).trim() !== '' ? value : '—'}
    </div>
  </div>
);

export const PatientClinicalHistoryModal = ({
  isOpen,
  onClose,
  patientId,
  patientName,
  registrationId,
}) => {
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (!isOpen || !patientId) {
      setOverview(null);
      setSelectedIndex(0);
      setError('');
      return;
    }

    let isMounted = true;
    setLoading(true);
    setError('');
    doctorApi
      .getPatientOverview(patientId)
      .then((res) => {
        if (!isMounted) return;
        if (res?.success && res.data) {
          setOverview(res.data);
          setSelectedIndex(0);
        } else {
          setError(res?.message || 'Failed to load patient history');
        }
      })
      .catch((err) => {
        if (!isMounted) return;
        setError(err?.message || 'Failed to load patient history');
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [isOpen, patientId]);

  const consultations = useMemo(
    () => (Array.isArray(overview?.previous_consultations) ? overview.previous_consultations : []),
    [overview]
  );

  const selectedConsult = consultations[selectedIndex] || null;

  const visitPrescriptions = useMemo(() => {
    const allPresc = Array.isArray(overview?.previous_prescriptions) ? overview.previous_prescriptions : [];
    if (!selectedConsult) return [];
    const byConsultId = allPresc.filter(
      (pr) => pr.consultation_id && Number(pr.consultation_id) === Number(selectedConsult.consultation_id)
    );
    if (byConsultId.length > 0) return byConsultId;
    // Fallback for legacy prescriptions without consultation_id: match same day
    const visitDateStr = String(selectedConsult.appointment_date || selectedConsult.created_at || '').slice(0, 10);
    if (!visitDateStr) return [];
    return allPresc.filter(
      (pr) => !pr.consultation_id && String(pr.created_at || '').slice(0, 10) === visitDateStr
    );
  }, [overview, selectedConsult]);

  const patientInfo = overview?.patient;

  const handlePrintHistory = () => {
    if (!selectedConsult) return;
    const printWin = window.open('', '_blank', 'width=960,height=760');
    if (!printWin) return;

    const pName = patientInfo?.full_name || patientName || 'Patient';
    const pReg = patientInfo?.registration_id || registrationId || `#${patientId}`;
    const branchDisplay = user?.branch_name || CLINIC_INFO.defaultBranchName;
    const origin = window.location.origin;
    const primaryLogoUrl = `${origin}${CLINIC_INFO.logoSrc}`;
    const fallbackLogoUrl = `${origin}${CLINIC_INFO.logoFallbackSrc}`;
    const allergyText =
      selectedConsult.allergy_status === 'none'
        ? 'No Known Allergies'
        : `${selectedConsult.allergy_status || '—'}${
            formatJsonList(selectedConsult.allergies).length > 0
              ? ` (${formatJsonList(selectedConsult.allergies).join(', ')})`
              : ''
          }`;

    const renderGrid = (items) =>
      `<div class="grid">${items
        .map(
          ([lbl, val]) =>
            `<div class="cell"><div class="lbl">${escapeHtml(lbl)}</div><div class="val">${escapeHtml(val)}</div></div>`
        )
        .join('')}</div>`;

    const allMeds = visitPrescriptions.flatMap((pr) => pr.medicines || []);
    const medsHtml =
      allMeds.length === 0
        ? `<div class="empty">No medicines prescribed in this visit.</div>`
        : `<table>
            <thead>
              <tr><th>Medicine</th><th>Dosage</th><th>Frequency</th><th>Duration</th><th>Qty</th></tr>
            </thead>
            <tbody>
              ${allMeds
                .map(
                  (m) => `<tr>
                    <td><strong>${escapeHtml(m.medicine_name)}</strong></td>
                    <td>${escapeHtml(m.dosage)}</td>
                    <td>${escapeHtml(m.frequency)}</td>
                    <td>${m.duration_days ? `${m.duration_days} days` : '—'}</td>
                    <td>${m.quantity ?? '—'}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>`;

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Clinical History - ${escapeHtml(pName)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0f172a; margin: 24px; font-size: 12px; line-height: 1.45; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 1px solid #e2e8f0; padding-bottom: 14px; margin-bottom: 16px; }
    .brand-wrap { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
    .logo-box { width: 48px; height: 48px; border-radius: 10px; border: 1px solid #e2e8f0; background: #fff; padding: 5px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
    .logo-box img { width: 100%; height: 100%; object-fit: contain; display: block; }
    .brand { font-size: 18px; font-weight: 800; color: #0f172a; line-height: 1.2; }
    .branch { font-size: 12.5px; font-weight: 700; color: #1565C0; margin-top: 2px; }
    .clinic-contact { font-size: 10px; color: #64748b; margin-top: 3px; line-height: 1.35; }
    .memo-pill { display: inline-block; padding: 2px 10px; border-radius: 9999px; border: 1px solid #cbd5e1; font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #334155; margin-bottom: 6px; }
    .sub { font-size: 11px; color: #475569; margin-top: 2px; }
    .meta { text-align: right; font-size: 11px; color: #334155; flex-shrink: 0; }
    .patient-box { background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 8px; padding: 10px 14px; margin-bottom: 14px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
    .patient-name { font-size: 14px; font-weight: 700; color: #0f172a; }
    .section { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; margin-bottom: 12px; page-break-inside: avoid; }
    .section h3 { margin: 0 0 8px 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #065f46; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .vitals { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
    .cell { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px 8px; }
    .lbl { font-size: 9px; font-weight: 700; color: #64748b; text-transform: uppercase; }
    .val { font-size: 11px; font-weight: 600; color: #0f172a; margin-top: 2px; word-break: break-word; }
    table { width: 100%; border-collapse: collapse; margin-top: 4px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; font-size: 11px; }
    th { background: #f1f5f9; font-size: 10px; text-transform: uppercase; color: #475569; }
    .empty { color: #64748b; font-style: italic; padding: 4px 0; }
    @media print { body { margin: 12mm; } }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand-wrap">
      <div class="logo-box">
        <img id="clinic-print-logo" src="${escapeHtml(primaryLogoUrl)}" alt="${escapeHtml(CLINIC_INFO.brandName)}" onerror="this.onerror=null;this.src='${escapeHtml(fallbackLogoUrl)}';" />
      </div>
      <div>
        <div class="brand">WeCare Homeopathy Clinics</div>
        <div class="branch">${escapeHtml(branchDisplay)}</div>
        <div class="clinic-contact">
          ${escapeHtml(CLINIC_INFO.fullAddress)} • Ph: ${escapeHtml(CLINIC_INFO.phoneDisplay)} • Email: ${escapeHtml(CLINIC_INFO.email)}
        </div>
      </div>
    </div>
    <div class="meta">
      <div class="memo-pill">Clinical History</div>
      <div><strong>Visit:</strong> ${escapeHtml(formatVisitDateTime(selectedConsult))}</div>
      <div><strong>Doctor:</strong> Dr. ${escapeHtml(selectedConsult.doctor_name || 'Doctor')} (${escapeHtml(formatAppointmentTypeLabel(selectedConsult.appointment_type))})</div>
    </div>
  </div>

  <div class="patient-box">
    <div>
      <div class="patient-name">${escapeHtml(pName)}</div>
      <div class="sub">
        Reg ID: <strong>${escapeHtml(pReg)}</strong>
        ${patientInfo?.age ? ` • ${escapeHtml(patientInfo.age)}y` : ''}
        ${patientInfo?.gender ? ` • ${escapeHtml(patientInfo.gender)}` : ''}
        ${patientInfo?.mobile_number ? ` • ${escapeHtml(patientInfo.mobile_number)}` : ''}
        ${patientInfo?.village ? ` • ${escapeHtml(patientInfo.village)}` : ''}
      </div>
    </div>
    <div class="meta">Printed: ${escapeHtml(new Date().toLocaleString('en-IN'))}</div>
  </div>

  <div class="section">
    <h3>1. Patient History</h3>
    ${renderGrid([
      ['Present Illness', selectedConsult.present_illness],
      ['Previous Medical History', selectedConsult.previous_medical_history],
      ['Previous Treatment History', selectedConsult.previous_treatment_history],
      ['Surgical History', selectedConsult.surgical_history],
      ['Family History', selectedConsult.family_history],
      ['Current Medications', selectedConsult.current_medications],
      ['Allergy Status', allergyText],
      ['Other History', selectedConsult.other_history],
    ])}
  </div>

  <div class="section">
    <h3>2. Vitals</h3>
    <div class="vitals">
      ${[
        ['Height', selectedConsult.height_cm ? `${selectedConsult.height_cm} cm` : '—'],
        ['Weight', selectedConsult.weight_kg ? `${selectedConsult.weight_kg} kg` : '—'],
        ['Temperature', selectedConsult.temperature ? `${selectedConsult.temperature} °F` : '—'],
        ['Pulse Rate', selectedConsult.pulse_rate ? `${selectedConsult.pulse_rate} bpm` : '—'],
        ['Blood Pressure', selectedConsult.bp_systolic || selectedConsult.bp_diastolic ? `${selectedConsult.bp_systolic || '—'}/${selectedConsult.bp_diastolic || '—'} mmHg` : '—'],
        ['Respiratory Rate', selectedConsult.respiratory_rate ? `${selectedConsult.respiratory_rate} /min` : '—'],
        ['SpO2', selectedConsult.spo2 ? `${selectedConsult.spo2} %` : '—'],
        ['BMI', selectedConsult.bmi || '—'],
      ]
        .map(([lbl, val]) => `<div class="cell"><div class="lbl">${escapeHtml(lbl)}</div><div class="val">${escapeHtml(val)}</div></div>`)
        .join('')}
    </div>
  </div>

  <div class="section">
    <h3>3. Chief Complaint</h3>
    ${renderGrid([
      ['Chief Complaint', selectedConsult.chief_complaint],
      ['Duration', selectedConsult.complaint_duration],
      ['Severity', selectedConsult.complaint_severity],
      ['Onset', selectedConsult.complaint_onset],
      ['Associated Symptoms', formatJsonList(selectedConsult.associated_symptoms).join(', ')],
      ['Symptom Progression', selectedConsult.symptom_progression],
      ['Detailed Symptoms', selectedConsult.symptoms],
    ])}
  </div>

  <div class="section">
    <h3>4. Examination</h3>
    ${renderGrid([
      ['General Examination', selectedConsult.general_examination],
      ['Physical Examination', selectedConsult.physical_examination],
      ['System Examination', selectedConsult.system_examination],
      ['Local Examination', selectedConsult.local_examination],
      ['Other Findings', selectedConsult.other_findings],
    ])}
  </div>

  <div class="section">
    <h3>5. Diagnosis</h3>
    ${renderGrid([
      ['Primary Diagnosis', selectedConsult.primary_diagnosis_name || selectedConsult.primary_diagnosis_text],
      ['Secondary Diagnosis', selectedConsult.secondary_diagnosis_name || selectedConsult.secondary_diagnosis_text],
      ['Diagnosis Description', selectedConsult.diagnosis_description],
      ['Diagnosis Notes / Remarks', selectedConsult.diagnosis_notes],
      ['Investigations Ordered', formatJsonList(selectedConsult.investigations).join(', ')],
      ["Doctor's Private Notes", selectedConsult.doctor_notes],
    ])}
  </div>

  <div class="section">
    <h3>6. Prescription</h3>
    ${medsHtml}
  </div>

  <div class="section">
    <h3>7. Summary &amp; Follow-up</h3>
    ${renderGrid([
      ['Visit Date & Time', formatVisitDateTime(selectedConsult)],
      ['Consulted Doctor', `Dr. ${selectedConsult.doctor_name || 'Doctor'}`],
      [
        'Follow-up Recommended',
        selectedConsult.followup_recommended
          ? `Yes${selectedConsult.followup_recommended_date ? ` (${formatDisplayDate(selectedConsult.followup_recommended_date)})` : ''}`
          : 'Not Recommended',
      ],
      ['Follow-up Instructions', selectedConsult.followup_instructions],
      [
        'PRO Required',
        selectedConsult.pro_required
          ? `Yes (${selectedConsult.pro_priority || 'normal'})${selectedConsult.pro_reason ? ` — ${selectedConsult.pro_reason}` : ''}`
          : 'No',
      ],
      ['Consultation Status', String(selectedConsult.status || 'completed').toUpperCase()],
    ])}
  </div>
</body>
</html>`;

    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    printWin.focus();

    let printed = false;
    const triggerPrint = () => {
      if (printed) return;
      printed = true;
      printWin.print();
    };
    const logoEl = printWin.document.getElementById('clinic-print-logo');
    if (logoEl && !logoEl.complete) {
      logoEl.onload = triggerPrint;
      logoEl.onerror = triggerPrint;
      setTimeout(triggerPrint, 600);
    } else {
      setTimeout(triggerPrint, 200);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Patient Clinical History — ${patientInfo?.full_name || patientName || 'Patient'}`}
      maxWidth="max-w-5xl"
    >
      {loading ? (
        <div className="py-14">
          <LoadingSpinner label="Loading complete patient history..." />
        </div>
      ) : error ? (
        <div className="p-6 text-center text-xs text-red-700 bg-red-50 rounded-2xl border border-red-200">
          {error}
        </div>
      ) : (
        <div className="space-y-5 text-xs">
          {/* Patient Header Banner */}
          <div className="p-3.5 bg-emerald-50/70 rounded-2xl border border-emerald-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <User className="w-4 h-4" />
              </div>
              <div>
                <div className="font-black text-sm text-slate-900">
                  {patientInfo?.full_name || patientName || 'Patient'}
                </div>
                <div className="text-[11px] text-slate-600 flex flex-wrap items-center gap-2 mt-0.5">
                  <span className="font-mono font-bold text-emerald-800">
                    {patientInfo?.registration_id || registrationId || `#${patientId}`}
                  </span>
                  {patientInfo?.age && <span>• {patientInfo.age}y</span>}
                  {patientInfo?.gender && <span className="capitalize">• {patientInfo.gender}</span>}
                  {patientInfo?.mobile_number && <span className="font-mono">• {patientInfo.mobile_number}</span>}
                  {patientInfo?.village && <span>• {patientInfo.village}</span>}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {selectedConsult && (
                <button
                  type="button"
                  onClick={handlePrintHistory}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold rounded-xl transition-colors cursor-pointer shadow-xs"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print History</span>
                </button>
              )}
              <div className="text-[11px] font-bold text-emerald-800 bg-white px-3 py-1.5 rounded-xl border border-emerald-200">
                Total Completed Visits: {consultations.length}
              </div>
            </div>
          </div>

          {consultations.length === 0 ? (
            <div className="p-10 text-center bg-slate-50 rounded-2xl border border-slate-200 text-slate-500 space-y-1.5">
              <History className="w-8 h-8 mx-auto text-slate-300" />
              <div className="font-bold text-slate-700 text-sm">No Previous Completed Visits</div>
              <p className="text-xs text-slate-400">
                This patient does not have any completed consultation records yet.
              </p>
            </div>
          ) : (
            <>
              {/* Visit Date Selector Tabs */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  Select Past Visit ({consultations.length})
                </div>
                <div className="flex flex-wrap gap-2">
                  {consultations.map((c, idx) => {
                    const active = idx === selectedIndex;
                    return (
                      <button
                        key={c.consultation_id}
                        type="button"
                        onClick={() => setSelectedIndex(idx)}
                        className={`px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                          active
                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-bold text-[11px]">
                          <CalendarDays className="w-3.5 h-3.5 shrink-0" />
                          <span>{formatVisitDateTime(c)}</span>
                        </div>
                        <div className={`text-[10px] mt-0.5 ${active ? 'text-emerald-100' : 'text-slate-400'}`}>
                          Dr. {c.doctor_name || 'Doctor'} • {formatAppointmentTypeLabel(c.appointment_type)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {selectedConsult && (
                <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
                  {/* 1. Patient History */}
                  <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3">
                    <h4 className="font-black text-slate-900 flex items-center gap-2 text-xs uppercase tracking-wider">
                      <FileText className="w-4 h-4 text-emerald-600" />
                      <span>1. Patient History</span>
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <InfoBlock label="Present Illness" value={selectedConsult.present_illness} />
                      <InfoBlock label="Previous Medical History" value={selectedConsult.previous_medical_history} />
                      <InfoBlock label="Previous Treatment History" value={selectedConsult.previous_treatment_history} />
                      <InfoBlock label="Surgical History" value={selectedConsult.surgical_history} />
                      <InfoBlock label="Family History" value={selectedConsult.family_history} />
                      <InfoBlock label="Current Medications" value={selectedConsult.current_medications} />
                      <InfoBlock
                        label="Allergy Status"
                        value={
                          selectedConsult.allergy_status === 'none'
                            ? 'No Known Allergies'
                            : `${selectedConsult.allergy_status || '—'}${
                                formatJsonList(selectedConsult.allergies).length > 0
                                  ? ` (${formatJsonList(selectedConsult.allergies).join(', ')})`
                                  : ''
                              }`
                        }
                      />
                      <InfoBlock label="Other History" value={selectedConsult.other_history} />
                    </div>
                  </div>

                  {/* 2. Vitals */}
                  <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3">
                    <h4 className="font-black text-slate-900 flex items-center gap-2 text-xs uppercase tracking-wider">
                      <Activity className="w-4 h-4 text-emerald-600" />
                      <span>2. Vitals</span>
                    </h4>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <InfoBlock label="Height" value={selectedConsult.height_cm ? `${selectedConsult.height_cm} cm` : '—'} />
                      <InfoBlock label="Weight" value={selectedConsult.weight_kg ? `${selectedConsult.weight_kg} kg` : '—'} />
                      <InfoBlock label="Temperature" value={selectedConsult.temperature ? `${selectedConsult.temperature} °F` : '—'} />
                      <InfoBlock label="Pulse Rate" value={selectedConsult.pulse_rate ? `${selectedConsult.pulse_rate} bpm` : '—'} />
                      <InfoBlock
                        label="Blood Pressure"
                        value={
                          selectedConsult.bp_systolic || selectedConsult.bp_diastolic
                            ? `${selectedConsult.bp_systolic || '—'}/${selectedConsult.bp_diastolic || '—'} mmHg`
                            : '—'
                        }
                      />
                      <InfoBlock
                        label="Respiratory Rate"
                        value={selectedConsult.respiratory_rate ? `${selectedConsult.respiratory_rate} /min` : '—'}
                      />
                      <InfoBlock label="SpO2" value={selectedConsult.spo2 ? `${selectedConsult.spo2} %` : '—'} />
                      <InfoBlock label="BMI" value={selectedConsult.bmi || '—'} />
                    </div>
                  </div>

                  {/* 3. Chief Complaint */}
                  <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3">
                    <h4 className="font-black text-slate-900 flex items-center gap-2 text-xs uppercase tracking-wider">
                      <AlertCircle className="w-4 h-4 text-emerald-600" />
                      <span>3. Chief Complaint</span>
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <InfoBlock label="Chief Complaint" value={selectedConsult.chief_complaint} />
                      <InfoBlock label="Duration" value={selectedConsult.complaint_duration} />
                      <InfoBlock label="Severity" value={selectedConsult.complaint_severity} />
                      <InfoBlock label="Onset" value={selectedConsult.complaint_onset} />
                      <InfoBlock
                        label="Associated Symptoms"
                        value={formatJsonList(selectedConsult.associated_symptoms).join(', ')}
                      />
                      <InfoBlock label="Symptom Progression" value={selectedConsult.symptom_progression} />
                    </div>
                    {selectedConsult.symptoms && (
                      <InfoBlock label="Detailed Symptoms" value={selectedConsult.symptoms} />
                    )}
                  </div>

                  {/* 4. Examination */}
                  <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3">
                    <h4 className="font-black text-slate-900 flex items-center gap-2 text-xs uppercase tracking-wider">
                      <Stethoscope className="w-4 h-4 text-emerald-600" />
                      <span>4. Examination</span>
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <InfoBlock label="General Examination" value={selectedConsult.general_examination} />
                      <InfoBlock label="Physical Examination" value={selectedConsult.physical_examination} />
                      <InfoBlock label="System Examination" value={selectedConsult.system_examination} />
                      <InfoBlock label="Local Examination" value={selectedConsult.local_examination} />
                      <InfoBlock label="Other Findings" value={selectedConsult.other_findings} />
                    </div>
                  </div>

                  {/* 5. Diagnosis */}
                  <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3">
                    <h4 className="font-black text-slate-900 flex items-center gap-2 text-xs uppercase tracking-wider">
                      <ClipboardList className="w-4 h-4 text-emerald-600" />
                      <span>5. Diagnosis</span>
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <InfoBlock
                        label="Primary Diagnosis"
                        value={selectedConsult.primary_diagnosis_name || selectedConsult.primary_diagnosis_text}
                      />
                      <InfoBlock
                        label="Secondary Diagnosis"
                        value={selectedConsult.secondary_diagnosis_name || selectedConsult.secondary_diagnosis_text}
                      />
                      <InfoBlock label="Diagnosis Description" value={selectedConsult.diagnosis_description} />
                      <InfoBlock label="Diagnosis Notes / Remarks" value={selectedConsult.diagnosis_notes} />
                      <InfoBlock
                        label="Investigations Ordered"
                        value={formatJsonList(selectedConsult.investigations).join(', ')}
                      />
                      <InfoBlock label="Doctor's Private Notes" value={selectedConsult.doctor_notes} />
                    </div>
                  </div>

                  {/* 6. Prescription */}
                  <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3">
                    <h4 className="font-black text-slate-900 flex items-center gap-2 text-xs uppercase tracking-wider">
                      <Pill className="w-4 h-4 text-emerald-600" />
                      <span>6. Prescription</span>
                    </h4>
                    {visitPrescriptions.length === 0 ? (
                      <div className="text-slate-400 italic py-2">No medicines prescribed in this visit.</div>
                    ) : (
                      <div className="overflow-x-auto border border-slate-200 rounded-xl">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase">
                              <th className="py-2 px-3">Medicine</th>
                              <th className="py-2 px-3">Dosage</th>
                              <th className="py-2 px-3">Frequency</th>
                              <th className="py-2 px-3">Duration</th>
                              <th className="py-2 px-3">Qty</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {visitPrescriptions.flatMap((pr) =>
                              (pr.medicines || []).map((m, idx) => (
                                <tr key={`${pr.prescription_id}-${idx}`}>
                                  <td className="py-2 px-3 font-bold text-slate-900">{m.medicine_name}</td>
                                  <td className="py-2 px-3 text-slate-700">{m.dosage || '—'}</td>
                                  <td className="py-2 px-3 text-slate-700">{m.frequency || '—'}</td>
                                  <td className="py-2 px-3 text-slate-700">
                                    {m.duration_days ? `${m.duration_days} days` : '—'}
                                  </td>
                                  <td className="py-2 px-3 font-mono font-bold text-slate-800">{m.quantity ?? '—'}</td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* PRO Package Prescriptions */}
                  {Array.isArray(overview?.package_prescriptions) && overview.package_prescriptions.length > 0 && (
                    <div className="p-4 rounded-2xl border border-indigo-200 bg-indigo-50/30 space-y-3">
                      <h4 className="font-black text-indigo-900 flex items-center gap-2 text-xs uppercase tracking-wider">
                        <Pill className="w-4 h-4 text-indigo-600" />
                        <span>PRO Package Prescriptions ({overview.package_prescriptions.length})</span>
                      </h4>
                      <div className="space-y-3">
                        {overview.package_prescriptions.map((pkg) => (
                          <div key={pkg.package_id} className="p-3 rounded-xl border border-indigo-200 bg-white space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="font-bold text-slate-900 text-xs flex items-center gap-2">
                                <span>{pkg.package_name}</span>
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-indigo-100 text-indigo-800">
                                  {pkg.status}
                                </span>
                              </div>
                              <span className="text-[11px] text-slate-500 font-medium">
                                PRO: <strong className="text-slate-700">{pkg.pro_name || 'PRO'}</strong>
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-slate-600">
                              {pkg.given_date && (
                                <span>
                                  Given Date:{' '}
                                  <strong className="text-slate-800">{formatDisplayDate(pkg.given_date)}</strong>
                                </span>
                              )}
                              {pkg.renewal_date && (
                                <span>
                                  Renewal Date:{' '}
                                  <strong className="text-indigo-700">{formatDisplayDate(pkg.renewal_date)}</strong>
                                </span>
                              )}
                            </div>

                            {pkg.medicines?.length > 0 ? (
                              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                <table className="w-full text-left border-collapse text-xs">
                                  <thead>
                                    <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase">
                                      <th className="py-2 px-3">Medicine</th>
                                      <th className="py-2 px-3">Dosage</th>
                                      <th className="py-2 px-3">Frequency</th>
                                      <th className="py-2 px-3">Duration</th>
                                      <th className="py-2 px-3">Qty</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {pkg.medicines.map((m, idx) => (
                                      <tr key={`${pkg.package_id}-med-${idx}`}>
                                        <td className="py-2 px-3 font-bold text-slate-900">{m.medicine_name}</td>
                                        <td className="py-2 px-3 text-slate-700">{m.dosage || '—'}</td>
                                        <td className="py-2 px-3 text-slate-700">{m.frequency || '—'}</td>
                                        <td className="py-2 px-3 text-slate-700">
                                          {m.duration_days ? `${m.duration_days} days` : '—'}
                                        </td>
                                        <td className="py-2 px-3 font-mono font-bold text-slate-800">{m.quantity ?? '—'}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            ) : (
                              <div className="text-[11px] text-slate-400 italic">No medicines attached to this package.</div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Doctor-Only Consultation Documents */}
                  {Array.isArray(selectedConsult?.documents) && selectedConsult.documents.length > 0 && (
                    <div className="p-4 rounded-2xl border border-emerald-200 bg-emerald-50/30 space-y-2.5">
                      <h4 className="font-black text-emerald-900 flex items-center gap-2 text-xs uppercase tracking-wider">
                        <FileText className="w-4 h-4 text-emerald-600" />
                        <span>Doctor-Only Documents ({selectedConsult.documents.length})</span>
                      </h4>
                      <div className="space-y-1.5">
                        {selectedConsult.documents.map((doc) => (
                          <div key={doc.id} className="p-2.5 bg-white rounded-xl border border-emerald-200 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <span className="font-bold text-slate-900 block truncate">{doc.file_name}</span>
                              <span className="text-[10px] text-slate-500">
                                {doc.notes ? `${doc.notes} • ` : ''}
                                {doc.created_at ? new Date(doc.created_at).toLocaleString('en-IN') : ''}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const res = await doctorApi.fetchDocumentBlob(doc.id);
                                  const blob = res instanceof Blob ? res : new Blob([res?.data || res]);
                                  window.open(window.URL.createObjectURL(blob), '_blank', 'noopener,noreferrer');
                                } catch {
                                  // ignore
                                }
                              }}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold cursor-pointer shrink-0"
                            >
                              View Document
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 7. Summary & Complete */}
                  <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3">
                    <h4 className="font-black text-slate-900 flex items-center gap-2 text-xs uppercase tracking-wider">
                      <CheckCircle className="w-4 h-4 text-emerald-600" />
                      <span>7. Summary & Follow-up</span>
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                      <InfoBlock label="Visit Date & Time" value={formatVisitDateTime(selectedConsult)} />
                      <InfoBlock label="Consulted Doctor" value={`Dr. ${selectedConsult.doctor_name || 'Doctor'}`} />
                      <InfoBlock
                        label="Follow-up Recommended"
                        value={
                          selectedConsult.followup_recommended
                            ? `Yes${
                                selectedConsult.followup_recommended_date
                                  ? ` (${formatDisplayDate(selectedConsult.followup_recommended_date)})`
                                  : ''
                              }`
                            : 'Not Recommended'
                        }
                      />
                      <InfoBlock label="Follow-up Instructions" value={selectedConsult.followup_instructions} />
                      <InfoBlock
                        label="PRO Required"
                        value={
                          selectedConsult.pro_required
                            ? `Yes (${selectedConsult.pro_priority || 'normal'})${
                                selectedConsult.pro_reason ? ` — ${selectedConsult.pro_reason}` : ''
                              }`
                            : 'No'
                        }
                      />
                      <InfoBlock label="Consultation Status" value={String(selectedConsult.status || 'completed').toUpperCase()} />
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
};
