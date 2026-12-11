/**
 * Single Source of Truth for Clinic Branding, Contact Address, and Payment Receipt Terms.
 * Used by PDF generators, email footers, and idempotent database settings sync.
 */

const CLINIC_INFO = Object.freeze({
  brandName: 'WeCare Homeopathy',
  receiptClinicTitle: 'WE CARE HOMEOPATHY',
  defaultBranchCode: 'KRM001',
  defaultBranchName: 'Karimnagar Main Branch',
  defaultBranchCity: 'KARIMNAGAR',
  addressLine1: '# 6-6-576, Near Mancherial Chowrastha, Near Civil Hospital,',
  addressLine2: 'Opp. Vasudeva Hospital, Karimnagar, Telangana - 505 001.',
  fullAddress:
    '# 6-6-576, Near Mancherial Chowrastha, Near Civil Hospital, Opp. Vasudeva Hospital, Karimnagar, Telangana - 505 001.',
  city: 'Karimnagar',
  state: 'Telangana',
  pincode: '505 001',
  phoneDisplay: '+91 70366 70881 / 70366 70887',
  phones: Object.freeze([
    { label: '+91 70366 70881', tel: '+917036670881' },
    { label: '70366 70887', tel: '+917036670887' }
  ]),
  email: 'doctor@wecarehomeopathy.com',
  authorizedCashierName: 'THIRUPATHI Cashier',
  logoFilename: 'wecare_logo_cropped.png',
  logoPublicPath: '/assets/wecare_logo_cropped.png',
  logoFallbackPath: '/assets/wecare_logo.png'
});

/**
 * Standard Terms & Conditions printed on Payment Receipts.
 * Note: Jurisdiction clause ("Hyderabad Court") is centralized here so it can be edited in one place.
 */
const PAYMENT_RECEIPT_TERMS = Object.freeze([
  'The facilities of joining the card includes any number of consultations with physician. Only the bearer can avail the facilities of the card.',
  'The card facilities are given only to the one on whose name the card is made.',
  'The fee is non transferable, non refundable and non extendable.',
  "Patients are strictly advised to use medicines as per attending physician's recommendation. We assume patients have the responsibility to inform the attending physician about the status of the health or any serious disorder during the course of treatment.",
  'We expect & would appreciate patients to visit the clinic as per the due date of their consultations.',
  'Patients are requested to co-operate with the mode of treatment, as sometimes, the speed of recovery is slow (the time of recovery may vary).',
  'The duration of treatment and results may vary from patient to patient.',
  'The Doctor and the clinic has given no guarantee to me (Patient) about the results and duration of the treatment.',
  'During critical emergencies patients / attendants are advised to inform the attending physician.',
  'Case Sheet Records are (Digital) and kept with the Doctor (in Server) till the end of the course of the treatment.',
  'This Corporate Clinic promises to provide Best Service and Treatment to all Patients.',
  'All disputes are subject to Hyderabad Court Jurisdiction only. E&OE.'
]);

function formatBranchHeader(branchName) {
  const raw = String(branchName || '').trim();
  if (!raw) return CLINIC_INFO.defaultBranchCity;
  const cleaned = raw.replace(/\s+(main\s+branch|branch)$/i, '').trim();
  return (cleaned || raw).toUpperCase();
}

const PLACEHOLDER_ADDRESSES = new Set([
  'hyderabad, telangana',
  'hyderabad',
  'clinic address',
  'n/a',
  '-'
]);

const PLACEHOLDER_PHONES = new Set([
  '9876543210',
  '+91 9876543210',
  '+919876543210',
  '0000000000',
  '1234567890',
  '-'
]);

function isPlaceholderAddress(val) {
  const s = String(val || '').trim().toLowerCase();
  return !s || PLACEHOLDER_ADDRESSES.has(s);
}

function isPlaceholderPhone(val) {
  const s = String(val || '').trim().toLowerCase();
  return !s || PLACEHOLDER_PHONES.has(s);
}

/**
 * Resolves authoritative clinic contact fields for a branch or settings record,
 * rejecting legacy placeholder values ("Hyderabad, Telangana", "9876543210") so
 * receipts, slips, and headers always display valid branch contact details.
 */
function sanitizeBranchContact(row = {}, settingsOverride = {}) {
  const rawName = row.branch_name || settingsOverride.branch_name || '';
  const rawAddr = row.branch_address ?? row.address;
  const rawPhone = row.branch_phone ?? row.phone_number ?? row.phone;
  const rawEmail = row.branch_email ?? row.email;

  const branchName = !rawName || /^hyderabad\s+main\s+branch$/i.test(String(rawName).trim())
    ? CLINIC_INFO.defaultBranchName
    : String(rawName).trim();

  const overrideAddr = !isPlaceholderAddress(settingsOverride.hospital_address)
    ? String(settingsOverride.hospital_address).trim()
    : CLINIC_INFO.fullAddress;
  const overridePhone = !isPlaceholderPhone(settingsOverride.hospital_phone)
    ? String(settingsOverride.hospital_phone).trim()
    : CLINIC_INFO.phoneDisplay;
  const overrideEmail = String(settingsOverride.hospital_email || '').trim() || CLINIC_INFO.email;

  const resolvedAddress = isPlaceholderAddress(rawAddr) ? overrideAddr : String(rawAddr).trim();
  const resolvedPhone = isPlaceholderPhone(rawPhone) ? overridePhone : String(rawPhone).trim();
  const resolvedEmail = (!rawEmail || /^admin@hospital\.com$/i.test(String(rawEmail).trim()))
    ? overrideEmail
    : String(rawEmail).trim();

  return {
    branch_name: branchName,
    branch_address: resolvedAddress,
    branch_phone: resolvedPhone,
    branch_email: resolvedEmail
  };
}

module.exports = {
  CLINIC_INFO,
  PAYMENT_RECEIPT_TERMS,
  formatBranchHeader,
  isPlaceholderAddress,
  isPlaceholderPhone,
  sanitizeBranchContact
};
