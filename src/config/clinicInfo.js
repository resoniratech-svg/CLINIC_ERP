/**
 * Single Source of Truth for Clinic Branding, Address, Contact Links, and Receipt Terms.
 */

export const CLINIC_INFO = Object.freeze({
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
    { label: '+91 70366 70881', href: 'tel:+917036670881' },
    { label: '70366 70887', href: 'tel:+917036670887' }
  ]),
  email: 'doctor@wecarehomeopathy.com',
  emailHref: 'mailto:doctor@wecarehomeopathy.com',
  authorizedCashierName: 'THIRUPATHI Cashier',
  logoSrc: '/assets/wecare_logo_cropped.png',
  logoFallbackSrc: '/assets/wecare_logo.png'
});

/**
 * Standard Terms & Conditions rendered on all Payment Receipts.
 * Note: Keeps "Hyderabad Court" Jurisdiction wording as specified; edit here in one place if changed.
 */
export const PAYMENT_RECEIPT_TERMS = Object.freeze([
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

/**
 * Formats branch header line dynamically (e.g. "Karimnagar Main Branch" -> "KARIMNAGAR").
 */
export function formatBranchHeader(branchName) {
  const raw = String(branchName || '').trim();
  if (!raw) return CLINIC_INFO.defaultBranchCity;
  const cleaned = raw.replace(/\s+(main\s+branch|branch)$/i, '').trim();
  return (cleaned || raw).toUpperCase();
}

/**
 * Parses a phone string (possibly containing multiple numbers separated by '/') into clickable tel: entries.
 */
export function parsePhoneLinks(phoneStr) {
  const resolved = sanitizeBranchPhone(phoneStr);
  return resolved
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const digits = part.replace(/[^\d+]/g, '');
      const normalized = digits.startsWith('+')
        ? digits
        : digits.length === 10
        ? `+91${digits}`
        : `+${digits}`;
      return { label: part, href: `tel:${normalized}` };
    });
}

const PLACEHOLDER_ADDRS = ['hyderabad, telangana', 'hyderabad', 'clinic address', 'n/a', '-'];
const PLACEHOLDER_PHONES = ['9876543210', '+91 9876543210', '+919876543210', '0000000000', '1234567890', '-'];

export function sanitizeBranchAddress(val) {
  const s = val === null || val === undefined ? '' : String(val).trim();
  if (!s || ['null', 'undefined', 'nan'].includes(s.toLowerCase()) || PLACEHOLDER_ADDRS.includes(s.toLowerCase())) {
    return CLINIC_INFO.fullAddress;
  }
  return s;
}

export function sanitizeBranchPhone(val) {
  const s = val === null || val === undefined ? '' : String(val).trim();
  if (!s || ['null', 'undefined', 'nan'].includes(s.toLowerCase()) || PLACEHOLDER_PHONES.includes(s.toLowerCase())) {
    return CLINIC_INFO.phoneDisplay;
  }
  return s;
}

export function sanitizeBranchEmail(val) {
  const s = val === null || val === undefined ? '' : String(val).trim();
  if (!s || ['null', 'undefined', 'nan', 'admin@hospital.com'].includes(s.toLowerCase())) {
    return CLINIC_INFO.email;
  }
  return s;
}
