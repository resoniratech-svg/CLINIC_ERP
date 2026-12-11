import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLINIC_INFO,
  PAYMENT_RECEIPT_TERMS,
  formatBranchHeader,
  parsePhoneLinks
} from '../src/config/clinicInfo.js';

describe('Payment Receipt Redesign & Clinic Address Single-Source-of-Truth Suite', () => {
  const rootDir = path.resolve(process.cwd());
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');

  test('1. clinicInfo exports official new address, phone links, email, and exact 12 terms', () => {
    assert.strictEqual(CLINIC_INFO.receiptClinicTitle, 'WE CARE HOMEOPATHY');
    assert.strictEqual(
      CLINIC_INFO.fullAddress,
      '# 6-6-576, Near Mancherial Chowrastha, Near Civil Hospital, Opp. Vasudeva Hospital, Karimnagar, Telangana - 505 001.'
    );
    assert.strictEqual(CLINIC_INFO.phoneDisplay, '+91 70366 70881 / 70366 70887');
    assert.strictEqual(CLINIC_INFO.email, 'doctor@wecarehomeopathy.com');
    assert.strictEqual(PAYMENT_RECEIPT_TERMS.length, 12);
    assert.strictEqual(
      PAYMENT_RECEIPT_TERMS[11],
      'All disputes are subject to Hyderabad Court Jurisdiction only. E&OE.'
    );

    assert.strictEqual(formatBranchHeader('Karimnagar Main Branch'), 'KARIMNAGAR');
    assert.strictEqual(formatBranchHeader('Secunderabad Branch'), 'SECUNDERABAD');

    const links = parsePhoneLinks(CLINIC_INFO.phoneDisplay);
    assert.strictEqual(links.length, 2);
    assert.strictEqual(links[0].href, 'tel:+917036670881');
    assert.strictEqual(links[1].href, 'tel:+917036670887');
  });

  test('2. Shared PaymentReceiptTemplate implements Word-style A4 portrait serif layout', () => {
    const tpl = readSrc('src/components/common/PaymentReceiptTemplate.jsx');
    assert.ok(tpl.includes('Times New Roman'), 'Expected serif Times New Roman font');
    assert.ok(tpl.includes('size: A4 portrait'), 'Expected A4 portrait @page CSS');
    assert.ok(tpl.includes('PAYMENT RECEIPT'), 'Expected PAYMENT RECEIPT heading');
    assert.ok(tpl.includes('TERMS &amp; CONDITIONS:'), 'Expected TERMS & CONDITIONS heading');
    assert.ok(tpl.includes('Patient / Attendants Signature'), 'Expected Patient signature label');
    assert.ok(tpl.includes('Authorized Signatory Cashier'), 'Expected Authorized Signatory Cashier label');
    assert.ok(tpl.includes('Mobile:</div>'), 'Expected Mobile left blank for physical entry');
    assert.ok(tpl.includes('authorizedCashierName'), 'Expected THIRUPATHI Cashier from CLINIC_INFO config');
    assert.ok(tpl.includes('Age: {ageLabel}'), 'Expected Age formatted as {age}Y');
    assert.ok(tpl.includes('{genderLabel && ('), 'Expected Gender hidden cleanly if missing');
  });

  test('3. Receptionist, PRO, Refund, Pharmacy Dispensing & Super Admin use shared header/receipt components', () => {
    const recModal = readSrc('src/pages/receptionist/PatientInvoiceReceiptModal.jsx');
    const proModal = readSrc('src/pages/pro/PROInvoiceModal.jsx');
    const refundModal = readSrc('src/pages/pro/RefundSlipModal.jsx');
    const rxPage = readSrc('src/pages/pharmacy/ProcessPrescriptionPage.jsx');
    const proPayments = readSrc('src/pages/pro/PROPaymentsPage.jsx');
    const proOverview = readSrc('src/pages/pro/PROPatientOverviewPage.jsx');
    const saPatients = readSrc('src/pages/patients/PatientsMonitoringPage.jsx');

    const dispenseModal = readSrc('src/components/pharmacy/DispenseSheetModal.jsx');
    assert.ok(recModal.includes('PaymentReceiptTemplate'));
    assert.ok(recModal.includes('downloadReceiptPdfFile'));
    assert.ok(proModal.includes('PaymentReceiptTemplate'));
    assert.ok(proModal.includes('downloadReceiptPdfFile'));
    assert.ok(refundModal.includes('ClinicPrintHeader'));
    assert.ok(rxPage.includes('DispenseSheetModal'));
    assert.ok(dispenseModal.includes('ClinicPrintHeader'));
    assert.ok(proPayments.includes('PROInvoiceModal'));
    assert.ok(proOverview.includes('selectedReceiptPaymentId'));
    assert.ok(saPatients.includes('PatientInvoiceReceiptModal'));
  });

  test('4. HospitalSettingsPage supports formatted clinic phone strings without 10-digit truncation', () => {
    const hsPage = readSrc('src/pages/settings/HospitalSettingsPage.jsx');
    assert.ok(hsPage.includes('CLINIC_INFO'));
    assert.ok(!hsPage.includes('slice(0, 10)'), 'Old 10-digit truncation must not break clinic phone');
  });

  test('5. Zero occurrences of old Plot #12 / +91 98765 43210 / Jurisdication typos remain in src', () => {
    const forbidden = [
      'Plot #12',
      'Near Medical Center',
      'Collectorate Road',
      '98765 43210',
      'Jurisdication',
      'KNR001'
    ];

    const walk = (dir) => {
      let out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out = out.concat(walk(full));
        else if (/\.(js|jsx|html|css)$/.test(entry.name)) out.push(full);
      }
      return out;
    };

    const files = walk(path.join(rootDir, 'src')).concat(path.join(rootDir, 'index.html'));
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const bad of forbidden) {
        assert.ok(!content.includes(bad), `Unexpected stale string "${bad}" found in ${file}`);
      }
    }
  });
});
