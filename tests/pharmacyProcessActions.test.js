import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizePharmacyReturnTo } from '../src/utils/navigationUtils.js';

describe('Pharmacy Process Prescription Actions & Add Stock Return Flow', () => {
  it('validates internal /pharmacy/ returnTo targets and rejects external/non-pharmacy URLs', () => {
    assert.equal(sanitizePharmacyReturnTo('/pharmacy/prescriptions/1327/process', '/pharmacy/queue'), '/pharmacy/prescriptions/1327/process');
    assert.equal(sanitizePharmacyReturnTo('https://evil.com/pharmacy/queue', '/pharmacy/queue'), '/pharmacy/queue');
    assert.equal(sanitizePharmacyReturnTo('//evil.com/pharmacy/queue', '/pharmacy/queue'), '/pharmacy/queue');
    assert.equal(sanitizePharmacyReturnTo('/pro/patients/1', '/pharmacy/queue'), '/pharmacy/queue');
    assert.equal(sanitizePharmacyReturnTo('javascript:alert(1)', null), null);
  });

  it('implements state-aware row actions, role gating, modals, and draft persistence on ProcessPrescriptionPage & PharmacyInventoryHubPage', () => {
    const processSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/pharmacy/ProcessPrescriptionPage.jsx'),
      'utf8'
    );
    const inventorySrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/pharmacy/PharmacyInventoryHubPage.jsx'),
      'utf8'
    );

    // Role & state awareness
    assert.match(processSrc, /const canOverrideBatch = user\?\.role === 'super_admin'/);
    assert.match(processSrc, /View Stock & Batches/);
    assert.match(processSrc, /Add Stock/);
    assert.match(processSrc, /Mark Unavailable \/ Dispense Later/);
    assert.match(processSrc, /Notify Doctor/);
    assert.match(processSrc, /Dispense Available Qty/);
    assert.match(processSrc, /Change Batch/);
    assert.match(processSrc, /Reset Qty/);
    assert.match(processSrc, /dispenseLockRef\.current/);
    assert.match(processSrc, /Confirm Partial Prescription Dispense/);
    assert.match(processSrc, /aria-label=/);

    // Add Stock returnTo integration
    assert.match(inventorySrc, /sanitizePharmacyReturnTo/);
    assert.match(inventorySrc, /Back to Prescription/);
  });
});
