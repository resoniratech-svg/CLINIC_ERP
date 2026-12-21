import axiosClient from './axiosClient';

export const authApi = {
  login: (credentials) => axiosClient.post('/auth/login', credentials),
  logout: () => axiosClient.post('/auth/logout'),
  changePassword: (data) => axiosClient.post('/auth/change-password', data),
  getProfile: () => axiosClient.get('/settings/profile'),
  updateProfile: (data) => axiosClient.put('/settings/profile', data),
  getBranches: () => axiosClient.get('/settings/branches'),
  forgotPassword: (data) =>
    axiosClient.post(
      '/auth/forgot-password',
      typeof data === 'string'
        ? { username_or_employee_id: data }
        : { username_or_employee_id: data.username_or_employee_id || data.identifier || data.username, ...data }
    ),
};

export const dashboardApi = {
  getDashboard: () => axiosClient.get('/dashboard'),
};

export const usersApi = {
  getUsers: (params) => axiosClient.get('/users', { params }),
  getUserById: (id) => axiosClient.get(`/users/${id}`),
  createUser: (data) => axiosClient.post('/users', data),
  updateUser: (id, data) => axiosClient.put(`/users/${id}`, data),
  updateUserStatus: (id, status) => axiosClient.patch(`/users/${id}/status`, { status }),
  deleteUser: (id) => axiosClient.delete(`/users/${id}`),
};

export const passwordResetApi = {
  getRequests: (params) => axiosClient.get('/password-resets', { params }),
  approveRequest: (id) => axiosClient.post(`/password-resets/${id}/approve`),
  rejectRequest: (id) => axiosClient.post(`/password-resets/${id}/reject`),
};

export const doctorsApi = {
  getDoctors: (params) => axiosClient.get('/doctors', { params }),
  getDoctorSummary: (id) => axiosClient.get(`/doctors/${id}/summary`),
  transferResponsibilities: (id, data) => axiosClient.post(`/doctors/${id}/transfer`, data),
  getDoctorReactivationPreview: (id) => axiosClient.get(`/doctors/${id}/reactivation-preview`),
  reactivateDoctor: (id, data) => axiosClient.post(`/doctors/${id}/reactivate`, data),
};

export const targetsApi = {
  getTargets: (params) => axiosClient.get('/targets', { params }),
  setTarget: (data) => axiosClient.post('/targets', data),
  setDoctorTarget: (data) => axiosClient.post('/targets/doctor-target', data),
  getDoctorPerformance: (params) => axiosClient.get('/targets/doctor-performance', { params }),
  getBreakdown: (params) => axiosClient.get('/targets/breakdown', { params }),
};

export const billingApi = {
  getConsultationFees: (params) => axiosClient.get('/billing/consultation-fees', { params }),
  setConsultationFee: (data) => axiosClient.post('/billing/consultation-fees', data),
  getBillingRules: () => axiosClient.get('/billing/rules'),
  getRevenueReport: (params) => axiosClient.get('/billing/revenue', { params }),
  downloadReceiptPdf: (billId, params) =>
    axiosClient.get(`/billing/receipts/${billId}/pdf`, { params, responseType: 'blob' }),
};

export const cashApi = {
  getCashLedger: (params) => axiosClient.get('/cash/ledger', { params }),
  createExpenditure: (data) => axiosClient.post('/cash/expenditure', data),
  getExpenditures: (params) => axiosClient.get('/cash/expenditures', { params }),
  createCashDeposit: (data) => axiosClient.post('/cash/deposit', data),
  getDepositHistory: (params) => axiosClient.get('/cash/deposits', { params }),
  createDepositRequest: (data) => axiosClient.post('/cash/deposit-requests', data),
  getDepositRequests: (params) => axiosClient.get('/cash/deposit-requests', { params }),
  getPendingDepositRequestsCount: (params) => axiosClient.get('/cash/deposit-requests/pending-count', { params }),
  getDepositRequestById: (id) => axiosClient.get(`/cash/deposit-requests/${id}`),
  approveDepositRequest: (id, data) => axiosClient.post(`/cash/deposit-requests/${id}/approve`, data || {}),
  rejectDepositRequest: (id, data) => axiosClient.post(`/cash/deposit-requests/${id}/reject`, data),
  completeDepositRequest: (id, data) => axiosClient.post(`/cash/deposit-requests/${id}/complete`, data),
};

export const crmApi = {
  getFollowups: (params) => axiosClient.get('/crm/followups', { params }),
  createFollowup: (data) => axiosClient.post('/crm/followups', data),
  getAcqPatients: (params) => axiosClient.get('/crm/acq', { params }).catch(() => axiosClient.get('/pro/acq', { params })),
  createAcqPatient: (data) => axiosClient.post('/crm/acq', data),
  getOcNrPatients: (params) => axiosClient.get('/crm/ocnr', { params }).catch(() => axiosClient.get('/pro/ocnr', { params })),
  markOcNrPatient: (data) => axiosClient.post('/crm/ocnr', data),
  createReferral: (data) => axiosClient.post('/crm/referrals', data),
};

export const callCenterApi = {
  searchPatientInbound: (data) => axiosClient.post('/callcenter/inbound/search', data),
  createLead: (data) => axiosClient.post('/callcenter/leads', data),
  importOutboundLeads: (data) =>
    axiosClient.post('/callcenter/outbound/import', data).catch((err) => {
      if (err?.response?.status === 404) {
        return axiosClient.post('/outbound/import', data);
      }
      throw err;
    }),
  getExecutiveIncentives: (params) => axiosClient.get('/callcenter/executive-incentives', { params }),
};

export const pharmacyApi = {
  // 1. Dashboard
  getDashboard: () => axiosClient.get('/pharmacy/dashboard'),

  // 2. Prescription Queue & Processing
  getPrescriptionQueue: (params) => axiosClient.get('/pharmacy/queue', { params }),
  processPrescription: (id) => axiosClient.get(`/pharmacy/prescriptions/${id}/process`),
  checkPrescriptionStock: (id) => axiosClient.get(`/pharmacy/prescriptions/${id}/stock-check`),
  getMedicineBatches: (medicineId) => axiosClient.get(`/pharmacy/medicines/${medicineId}/batches`),
  selectBatch: (itemId, data) => axiosClient.put(`/pharmacy/prescriptions/items/${itemId}/select-batch`, data),
  modifyPrescriptionItemDays: (itemId, data) => axiosClient.post(`/pharmacy/prescriptions/items/${itemId}/modify-days`, data),
  getItemModifications: (itemId) => axiosClient.get(`/pharmacy/prescriptions/items/${itemId}/modifications`),
  updateItemDispenseStatus: (itemId, data) => axiosClient.put(`/pharmacy/prescriptions/items/${itemId}/status`, data),
  saveDispenseDraft: (id, data) => axiosClient.post(`/pharmacy/prescriptions/${id}/dispense/draft`, data),
  completeDispensing: (id, data) => axiosClient.post(`/pharmacy/prescriptions/${id}/dispense/complete`, data),
  getDispenseSlips: (id) => axiosClient.get(`/pharmacy/prescriptions/${id}/dispense-slips`),
  recordDispenseSlipPrint: (id, data) => axiosClient.post(`/pharmacy/prescriptions/${id}/dispense-slips/print`, data),

  // 4. Inventory & Medicine Master
  getMedicines: (params) => axiosClient.get('/pharmacy/medicines', { params }),
  getNextMedicineSerial: () => axiosClient.get('/pharmacy/medicines/next-serial'),
  createMedicine: (data) => axiosClient.post('/pharmacy/medicines', data),
  updateMedicine: (id, data) => axiosClient.put(`/pharmacy/medicines/${id}`, data),
  deleteMedicine: (id) => axiosClient.delete(`/pharmacy/medicines/${id}`),
  getMedicineStockDetail: (id) => axiosClient.get(`/pharmacy/medicines/${id}/stock`),
  previewMedicineImport: (data) =>
    axiosClient.post('/pharmacy/medicines/import/preview', data, {
      headers: {
        'Content-Type': undefined,
      },
    }),
  confirmMedicineImport: (data) => axiosClient.post('/pharmacy/medicines/import/confirm', data),

  // 5. Stock & Excel Import
  getStock: (params) => axiosClient.get('/pharmacy/stock', { params }),
  addStock: (data) => axiosClient.post('/pharmacy/stock', data),
  previewStockImport: (data, config) => axiosClient.post('/pharmacy/stock/import/preview', data, config),
  confirmStockImport: (data) => axiosClient.post('/pharmacy/stock/import/confirm', data),
  getImportHistory: () => axiosClient.get('/pharmacy/stock/import/history'),
  getImportBatchDetail: (batchId) => axiosClient.get(`/pharmacy/stock/import/${batchId}`),

  // 6. Stock Alerts
  getLowStock: (params) => axiosClient.get('/pharmacy/stock/low-stock', { params }),
  getExpiringStock: (params) => axiosClient.get('/pharmacy/stock/expiring', { params }),
  getExpiredStock: (params) => axiosClient.get('/pharmacy/stock/expired', { params }),
  getOutOfStock: (params) => axiosClient.get('/pharmacy/stock/out-of-stock', { params }),

  // 7. Transactions & Adjustments
  getStockTransactions: (params) => axiosClient.get('/pharmacy/stock/transactions', { params }),
  createStockAdjustment: (data) => axiosClient.post('/pharmacy/stock/adjustments', data),
  getStockAdjustments: (params) => axiosClient.get('/pharmacy/stock/adjustments', { params }),
  approveStockAdjustment: (id) => axiosClient.post(`/pharmacy/stock/adjustments/${id}/approve`),
  rejectStockAdjustment: (id) => axiosClient.post(`/pharmacy/stock/adjustments/${id}/reject`),

  // 8. Medicine Returns
  createMedicineReturn: (data) => axiosClient.post('/pharmacy/returns', data),
  getMedicineReturns: (params) => axiosClient.get('/pharmacy/returns', { params }),

  // 9. Dispensing History & Patient Search
  getDispensingHistory: (params) => axiosClient.get('/pharmacy/dispensing/history', { params }),
  searchPatients: (params) => axiosClient.get('/pharmacy/patients/search', { params }),
  getPatientDispensedMedicines: (patientId) => axiosClient.get(`/pharmacy/patients/${patientId}/dispensed-medicines`),

  // 10. Pharmacy Profile
  getProfile: () => axiosClient.get('/pharmacy/profile'),
  updateProfile: (data) => axiosClient.put('/pharmacy/profile', data),
};

export const reportsApi = {
  getPatientReport: () => axiosClient.get('/reports/patients'),
  getRevenueReport: () => axiosClient.get('/reports/revenue'),
  getTargetReport: (params) => axiosClient.get('/reports/target', { params }),
  getExecutiveReport: () => axiosClient.get('/reports/executive'),
  getPharmacyReport: () => axiosClient.get('/reports/pharmacy'),
  getCrmReport: () => axiosClient.get('/reports/crm'),
};

export const logsApi = {
  getAuditLogs: (params) => axiosClient.get('/logs/audit', { params }),
  getLoginLogs: (params) => axiosClient.get('/logs/login', { params }),
};

export const settingsApi = {
  getPermissionsMatrix: () => axiosClient.get('/settings/permissions-matrix'),
  updatePermissionsMatrix: (data) => axiosClient.post('/settings/permissions-matrix', data),
  getHospitalSettings: () => axiosClient.get('/settings/hospital'),
  updateHospitalSettings: (data) => axiosClient.put('/settings/hospital', data),
  getMasterData: (type, params) => axiosClient.get(`/settings/masters/${type}`, { params }),
  addMasterData: (type, data) => axiosClient.post(`/settings/masters/${type}`, data),
  updateMasterData: (type, id, data) => axiosClient.put(`/settings/masters/${type}/${id}`, data),
  toggleMasterDataStatus: (type, id, data) => axiosClient.patch(`/settings/masters/${type}/${id}/status`, data),
  getProfile: () => axiosClient.get('/settings/profile'),
  updateProfile: (data) => axiosClient.put('/settings/profile', data),
  getBranches: () => axiosClient.get('/settings/branches'),
  updateBranch: (id, data) => axiosClient.put(`/settings/branches/${id}`, data),
};

export const receptionistApi = {
  getDashboard: () => axiosClient.get('/receptionist/dashboard'),
  searchPatients: (params) => axiosClient.get('/receptionist/patients/search', { params }),
  getPatientOverview: (id) => axiosClient.get(`/receptionist/patients/${id}/overview`),
  getPatientVisitStatus: (id) => axiosClient.get(`/receptionist/patients/${id}/visit-status`),
  registerPatient: (data) => axiosClient.post('/receptionist/patients/register', data),
  getEnquiries: (params) => axiosClient.get('/receptionist/enquiries', { params }),
  createEnquiry: (data) => axiosClient.post('/receptionist/enquiries', data),
  getEmployeeReferrals: (params) => axiosClient.get('/receptionist/referrals/employee', { params }),
  createEmployeeReferral: (data) => axiosClient.post('/receptionist/referrals/employee', data),
  getPatientReferrals: (params) => axiosClient.get('/receptionist/referrals/patient', { params }),
  createPatientReferral: (data) => axiosClient.post('/receptionist/referrals/patient', data),
  getEmployees: (params) => axiosClient.get('/receptionist/employees', { params }),
  getExecutiveLeads: (params) => axiosClient.get('/receptionist/leads', { params }),
  openExecutiveLead: (id) => axiosClient.post(`/receptionist/leads/${id}/open`),
  assignExecutiveLeadDoctor: (id, data) => axiosClient.post(`/receptionist/leads/${id}/assign`, data),
  getActiveDoctors: (params) => axiosClient.get('/receptionist/doctors', { params }),
  getAppointments: (params) => axiosClient.get('/receptionist/appointments', { params }),
  createAppointment: (data) => axiosClient.post('/receptionist/appointments', data),
  updatePatient: (id, data) => axiosClient.put(`/receptionist/patients/${id}`, data),
  getDoctorSlots: (doctorId, params) => axiosClient.get(`/receptionist/doctors/${doctorId}/available-slots`, { params }),
  rescheduleAppointment: (id, data) => axiosClient.post(`/receptionist/appointments/${id}/reschedule`, data),
  reassignDoctor: (id, data) => axiosClient.post(`/receptionist/appointments/${id}/reassign-doctor`, data),
  cancelAppointment: (id, data) => axiosClient.post(`/receptionist/appointments/${id}/cancel`, data),
  getConsultationBills: (params) => axiosClient.get('/receptionist/billing/bills', { params }),
  getPatientInvoices: (id, params) => axiosClient.get(`/receptionist/patients/${id}/invoices`, { params }),
  getInvoiceById: (id) => axiosClient.get(`/receptionist/invoices/${id}`),
  createConsultationBill: (data) => axiosClient.post('/receptionist/billing/bills', data),
  checkinAppointment: (id) => axiosClient.post(`/receptionist/appointments/${id}/checkin`),
  getWaitingQueue: () => axiosClient.get('/receptionist/checkin/waiting'),
  renewRegistration: (data) => axiosClient.post('/receptionist/renewals', data),
  getDuePatients: (params) => axiosClient.get('/receptionist/due-patients', { params }),
  collectDuePayment: (id, data) => axiosClient.post(`/receptionist/due-patients/${id}/collect`, data),
  getCallRecords: (params) => axiosClient.get('/receptionist/crm/calls', { params }),
  getPackageRenewals: (params) => axiosClient.get('/receptionist/crm/package-renewals', { params }),
  logCallRecord: (data) => axiosClient.post('/receptionist/crm/calls', data),
  getMyTasks: (params) => axiosClient.get('/receptionist/my-tasks', { params }),
  completeTask: (id) => axiosClient.post(`/receptionist/my-tasks/${id}/complete`),
  rescheduleTask: (id, data) => axiosClient.post(`/receptionist/my-tasks/${id}/reschedule`, data),
};

export const doctorApi = {
  // Dashboard
  getDashboard: () => axiosClient.get('/doctor/dashboard'),

  // Appointments & Queue
  getTodayAppointments: (params) => axiosClient.get('/doctor/appointments/today', { params }),
  getUpcomingAppointments: (params) => axiosClient.get('/doctor/appointments/upcoming', { params }),
  getPatientQueue: () => axiosClient.get('/doctor/queue'),
  getActiveDoctors: (params) => axiosClient.get('/doctor/doctors', { params }),
  getDoctorSlots: (doctorId, params) => axiosClient.get(`/doctor/doctors/${doctorId}/available-slots`, { params }),
  rescheduleAppointment: (id, data) => axiosClient.post(`/doctor/appointments/${id}/reschedule`, data),
  reassignDoctor: (id, data) => axiosClient.post(`/doctor/appointments/${id}/reassign-doctor`, data),

  // Patients
  getPatients: (params) => axiosClient.get('/doctor/patients', { params }),
  getPatientOverview: (id) => axiosClient.get(`/doctor/patients/${id}/overview`),
  updatePatient: (id, data) => axiosClient.put(`/doctor/patients/${id}`, data),

  // Consultation Lifecycle
  startConsultation: (data) => axiosClient.post('/doctor/consultations/start', data),
  updateConsultation: (id, data) => axiosClient.put(`/doctor/consultations/${id}`, data),
  getConsultationSummary: (id) => axiosClient.get(`/doctor/consultations/${id}/summary`),
  saveDraft: (id) => axiosClient.post(`/doctor/consultations/${id}/save-draft`, {}),
  completeConsultation: (data) => axiosClient.post('/doctor/consultations/complete', data),
  getConsultationHistory: (params) => axiosClient.get('/doctor/consultations', { params }),
  getConsultationDetails: (id) => axiosClient.get(`/doctor/consultations/${id}`),

  // Doctor-Only Consultation Documents
  uploadConsultationDocument: (consultId, data) => axiosClient.post(`/doctor/consultations/${consultId}/documents`, data),
  getConsultationDocuments: (consultId) => axiosClient.get(`/doctor/consultations/${consultId}/documents`),
  deleteConsultationDocument: (docId) => axiosClient.delete(`/doctor/documents/${docId}`),
  fetchDocumentBlob: (docId) => axiosClient.get(`/doctor/documents/${docId}/view`, { responseType: 'blob' }),

  // Prescriptions
  createPrescription: (data) => axiosClient.post('/doctor/prescriptions', data),
  getMyPrescriptions: (params) => axiosClient.get('/doctor/prescriptions/mine', { params }),
  getPrescriptionDetails: (id) => axiosClient.get(`/doctor/prescriptions/${id}`),

  // Treatment Plans
  createTreatmentPlan: (data) => axiosClient.post('/doctor/treatment-plans', data),
  getMyTreatmentPlans: (params) => axiosClient.get('/doctor/treatment-plans/mine', { params }),
  getTreatmentPlanDetails: (id) => axiosClient.get(`/doctor/treatment-plans/${id}`),
  updateTreatmentPlan: (id, data) => axiosClient.put(`/doctor/treatment-plans/${id}`, data),

  // Diagnosis Search
  searchDiagnoses: (q) => axiosClient.get('/doctor/diagnoses/search', { params: { q } }),

  // Targets (view-only)
  getMyTargets: (params) => axiosClient.get('/doctor/targets/mine', { params }),

  // Profile & Schedule
  getProfile: () => axiosClient.get('/doctor/profile'),
  updateProfile: (data) => axiosClient.put('/doctor/profile', data),
  getSchedule: () => axiosClient.get('/doctor/schedule'),

  // Prescription Clarifications
  getClarifications: (params) => axiosClient.get('/doctor/clarifications', { params }),
  respondToClarification: (id, data) => axiosClient.post(`/doctor/clarifications/${id}/respond`, data),
};

export const executiveApi = {
  getDashboard: () => axiosClient.get('/executive/dashboard'),
  searchPatientInbound: (params) => axiosClient.get('/executive/patients/search', { params }),
  searchPatientInboundPost: (data) => axiosClient.post('/executive/inbound/search', data),
  createLead: (data) => axiosClient.post('/executive/leads', data),
  updateLead: (id, data) => axiosClient.put(`/executive/leads/${id}`, data),
  updateOutboundLead: (id, data) => axiosClient.put(`/executive/outbound/leads/${id}`, data),
  importOutboundLeads: (data) =>
    axiosClient.post('/executive/outbound/import', data).catch((err) => {
      if (err?.response?.status === 404) {
        return axiosClient.post('/outbound/import', data);
      }
      throw err;
    }),
  getOutboundImportBatches: () =>
    axiosClient.get('/executive/outbound/batches').catch((err) => {
      if (err?.response?.status === 404) {
        return axiosClient.get('/outbound/batches');
      }
      throw err;
    }),
  getOutboundQueue: (params) =>
    axiosClient.get('/executive/outbound/queue', { params }).catch((err) => {
      if (err?.response?.status === 404) {
        return axiosClient.get('/outbound/queue', { params });
      }
      throw err;
    }),
  recordCallOutcome: (data) => axiosClient.post('/executive/calls/outcome', data),
  updateCallRecord: (id, data) => axiosClient.put(`/executive/calls/${id}`, data),
  getCallbacks: () => axiosClient.get('/executive/callbacks'),
  getLeads: (params) => axiosClient.get('/executive/leads', { params }),
  getLeadDetails: (id) => axiosClient.get(`/executive/leads/${id}`),
  getCallHistory: (params) => axiosClient.get('/executive/calls/history', { params }),
  getIncentives: (params) => axiosClient.get('/executive/incentives', { params }),
  getExecutivePerformanceReport: (params) => axiosClient.get('/executive/performance', { params }),
};

export const proApi = {
  // 1. Dashboard
  getDashboard: () => axiosClient.get('/pro/dashboard'),

  // 2. Patient Queue & Search
  getPatientQueue: (params) => axiosClient.get('/pro/queue', { params }),
  getCompletedVisitRecord: (appointmentId) => axiosClient.get(`/pro/queue/${appointmentId}/record`),
  searchPatients: (params) => axiosClient.get('/pro/patients/search', { params }),

  // 3. Patient Overview (360°)
  getPatientOverview: (id) => axiosClient.get(`/pro/patients/${id}/overview`),

  // 4. Counselling
  createCounselling: (data) => axiosClient.post('/pro/counselling', data),
  getCounsellingHistory: (params) => axiosClient.get('/pro/counselling', { params }),

  // 5. Packages / Plans
  createPackage: (data) => axiosClient.post('/pro/packages', data),
  getPackages: (params) => axiosClient.get('/pro/packages', { params }),
  updatePackage: (id, data) => axiosClient.put(`/pro/packages/${id}`, data),
  updatePackageStatus: (id, data) => axiosClient.put(`/pro/packages/${id}/status`, data),
  reportPackageMistake: (id, data) => axiosClient.post(`/pro/packages/${id}/report-mistake`, data),
  dismissPackageRxNote: (id) => axiosClient.put(`/pro/packages/${id}/dismiss-rx-note`),
  superAdminFixPackage: (id, data) => axiosClient.put(`/pro/packages/${id}/super-admin-fix`, data),

  // 6. Prescription Review & Modification
  getPrescriptionDetails: (id) => axiosClient.get(`/pro/prescriptions/${id}`),
  modifyPrescriptionItem: (itemId, data) => axiosClient.post(`/pro/prescriptions/items/${itemId}/modify`, data),
  getPrescriptionItemModifications: (itemId) => axiosClient.get(`/pro/prescriptions/items/${itemId}/modifications`),

  // 7. Billing
  createBill: (data) => axiosClient.post('/pro/bills', data),
  getPendingBills: (params) => axiosClient.get('/pro/bills/pending', { params }),
  getPaidBills: (params) => axiosClient.get('/pro/bills/paid', { params }),
  getPartialDueBills: (params) => axiosClient.get('/pro/bills/partial-due', { params }),
  getBillingHistory: (params) => axiosClient.get('/pro/bills/history', { params }),

  // 8. Payments & Refunds
  recordPayment: (data) => axiosClient.post('/pro/payments', data),
  refundPayment: (id, data) => axiosClient.post(`/pro/payments/${id}/refund`, data),
  reportPaymentMistake: (id, data) => axiosClient.post(`/pro/payments/${id}/report-mistake`, data),
  superAdminFixPayment: (id, data) => axiosClient.put(`/pro/payments/${id}/super-admin-fix`, data),
  getTodayPayments: (params) => axiosClient.get('/pro/payments/today', { params }),
  getDueCollections: (params) => axiosClient.get('/pro/payments/due-collection', { params }),
  getPaymentHistory: (params) => axiosClient.get('/pro/payments/history', { params }),
  getRefunds: (params) => axiosClient.get('/pro/refunds', { params }),
  getRefundById: (id) => axiosClient.get(`/pro/refunds/${id}`),

  // 9. CRM / Calling & Renewals & Dues & ACQ & OC/NR
  createCall: (data) => axiosClient.post('/pro/calls', data),
  getTodayCalls: (params) => axiosClient.get('/pro/calls', { params }),
  createFollowup: (data) => axiosClient.post('/pro/followups', data),
  getFollowups: (params) => axiosClient.get('/pro/followups', { params }),
  updateFollowupStatus: (id, data) => axiosClient.put(`/pro/followups/${id}/status`, data),
  completeFollowup: (id, data) => axiosClient.post(`/pro/followups/${id}/complete`, data),
  getRenewalsQueue: (params) => axiosClient.get('/pro/renewals/queue', { params }),
  createRenewal: (data) => axiosClient.post('/pro/renewals', data),
  getDuePatients: (params) => axiosClient.get('/pro/due-patients', { params }),
  getACQPatients: (params) => axiosClient.get('/pro/acq', { params }),
  updateACQPatient: (id, data) => axiosClient.put(`/pro/acq/${id}`, data),
  getOCNRPatients: (params) => axiosClient.get('/pro/ocnr', { params }),
  createOCNRPatient: (data) => axiosClient.post('/pro/ocnr', data),

  // 10. My Tasks
  getMyTasks: (params) => axiosClient.get('/pro/my-tasks', { params }),
  completeTask: (callId, data) => axiosClient.post(`/pro/my-tasks/${callId}/complete`, data),
  rescheduleTask: (callId, data) => axiosClient.post(`/pro/my-tasks/${callId}/reschedule`, data),

  // 11. Accountant / Cash Management
  getOpeningBalance: (params) => axiosClient.get('/pro/accountant/opening-balance', { params }),
  getCashRevenue: (params) => axiosClient.get('/pro/accountant/cash-revenue', { params }),
  createExpenditure: (data) => axiosClient.post('/pro/accountant/expenditure', data),
  getExpenditures: (params) => axiosClient.get('/cash/expenditures', { params }),
  getClosingBalance: (params) => axiosClient.get('/pro/accountant/closing-balance', { params }),
  depositCash: (data) => axiosClient.post('/pro/accountant/deposit', data),
  createDepositRequest: (data) => axiosClient.post('/cash/deposit-requests', data),
  getDepositRequests: (params) => axiosClient.get('/cash/deposit-requests', { params }),
  completeDepositRequest: (id, data) => axiosClient.post(`/cash/deposit-requests/${id}/complete`, data),
  getDailyCashSummary: (params) => axiosClient.get('/pro/accountant/daily-summary', { params }),
  getGrandTotal: (params) => axiosClient.get('/pro/accountant/grand-total', { params }),

  // 12. Feedback & Complaints
  createFeedback: (data) => axiosClient.post('/pro/feedback', data),
  getFeedback: (params) => axiosClient.get('/pro/feedback', { params }),
  createComplaint: (data) => axiosClient.post('/pro/complaints', data),
  updateComplaint: (id, data) => axiosClient.put(`/pro/complaints/${id}`, data),
  getComplaints: (params) => axiosClient.get('/pro/complaints', { params }),

  // 13. PRO Completion & History
  getPROChecklist: (patientId) => axiosClient.get(`/pro/patients/${patientId}/pro-checklist`),
  completePRO: (patientId) => axiosClient.post(`/pro/patients/${patientId}/complete-pro`),
  getPatientHistory: (patientId) => axiosClient.get(`/pro/patients/${patientId}/history`),

  // 13b. Invoice / Bill Details & Reports
  getBillDetails: (billId) => axiosClient.get(`/pro/bills/${billId}`),
  getOperationalReports: (params) => axiosClient.get('/pro/reports/operational', { params }),

  // 13c. Treatment plans available for billing (consolidated multi-select)
  getTreatmentPlansForBilling: (patientId) => axiosClient.get(`/pro/patients/${patientId}/treatment-plans-for-billing`),

  // 14. PRO Profile
  getProfile: () => axiosClient.get('/pro/profile'),
  updateProfile: (data) => axiosClient.put('/pro/profile', data),

  // 15. Shared My Calls & Follow-ups (mirrors Receptionist CRM)
  getMyCallRecords: (params) => axiosClient.get('/pro/crm/my-calls', { params }),
  getPackageRenewals: (params) => axiosClient.get('/pro/crm/package-renewals', { params }),
  logMyCallRecord: (data) => axiosClient.post('/pro/crm/my-calls', data),
  searchCrmPatients: (params) => axiosClient.get('/pro/crm/patients/search', { params })
};

export const couponsApi = {
  getCoupons: (params) => axiosClient.get('/coupons', { params }),
  getCouponById: (id) => axiosClient.get(`/coupons/${id}`),
  getPatientCoupons: (patientId) => axiosClient.get(`/coupons/patient/${patientId}`),
  generateCode: (params) => axiosClient.get('/coupons/generate-code', { params }),
  createCoupon: (data) => axiosClient.post('/coupons', data),
  updateCoupon: (id, data) => axiosClient.put(`/coupons/${id}`, data),
  updateStatus: (id, status) => axiosClient.patch(`/coupons/${id}/status`, { status }),
  searchPatients: (params) => axiosClient.get('/coupons/patients/search', { params }),
  validateCoupon: (params) => axiosClient.get('/coupons/validate', { params }),
  redeemCoupon: (data) => axiosClient.post('/coupons/redeem', data),
  getRedemptions: (id) => axiosClient.get(`/coupons/${id}/redemptions`)
};

export const documentsApi = {
  getDocuments: (params) => axiosClient.get('/documents', { params }),
  getCategories: () => axiosClient.get('/documents/categories'),
  uploadDocument: (formData) => axiosClient.post('/documents', formData),
  fetchDocumentBlob: (id, mode = 'preview') =>
    axiosClient.get(`/documents/${id}/${mode}`, { responseType: 'blob' }),
  deleteDocument: (id) => axiosClient.delete(`/documents/${id}`),
};

export const leavesApi = {
  applyLeave: (data) => axiosClient.post('/leaves/apply', data),
  getMyLeaves: () => axiosClient.get('/leaves/my'),
  getAllLeaves: (params) => axiosClient.get('/leaves', { params }),
  reviewLeave: (id, data) => axiosClient.put(`/leaves/${id}/review`, data),
  fetchProofBlob: (id) => axiosClient.get(`/leaves/${id}/proof`, { responseType: 'blob' }),
};

export const hrApi = {
  getDailyAttendance: (params) => axiosClient.get('/hr/attendance', { params }),
  saveDailyAttendance: (data) => axiosClient.post('/hr/attendance', data),
  getStaffMonthlyAttendance: (userId, params) => axiosClient.get(`/hr/attendance/staff/${userId}`, { params }),
  getSalaryConfigs: (params) => axiosClient.get('/hr/salary/configs', { params }),
  updateSalaryConfig: (userId, data) => axiosClient.put(`/hr/salary/configs/${userId}`, data),
  getMonthlyPayroll: (params) => axiosClient.get('/hr/payroll', { params }),
  payStaffSalary: (data) => axiosClient.post('/hr/payroll/pay', data),
  getMyAttendance: (params) => axiosClient.get('/hr/my/attendance', { params }),
  getMySalary: (params) => axiosClient.get('/hr/my/salary', { params }),
};

