import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('PRO Patient Queue — Completed Tab & Read-Only Visit Record UI Contracts', () => {
  const rootDir = path.resolve(process.cwd());
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');

  test('1. API client exposes proApi.getCompletedVisitRecord without altering getPatientQueue', () => {
    const apiSrc = readSrc('src/api/index.js');
    assert.match(apiSrc, /getPatientQueue:\s*\(params\)\s*=>\s*axiosClient\.get\('\/pro\/queue',\s*\{\s*params\s*\}\)/);
    assert.match(apiSrc, /getCompletedVisitRecord:\s*\(appointmentId\)\s*=>\s*axiosClient\.get\(`\/pro\/queue\/\$\{appointmentId\}\/record`\)/);
  });

  test('2. PROPatientQueuePage renders 4th Completed tab right after In Progress and preserves existing tabs/empty state', () => {
    const pageSrc = readSrc('src/pages/pro/PROPatientQueuePage.jsx');
    const pendingIdx = pageSrc.indexOf("{ id: 'pending', label: 'PRO Pending' }");
    const inProgIdx = pageSrc.indexOf("{ id: 'in_progress', label: 'In Progress' }");
    const compIdx = pageSrc.indexOf("{ id: 'completed', label: 'Completed' }");

    assert.ok(pendingIdx !== -1 && inProgIdx !== -1 && compIdx !== -1, 'Expected all queue tabs');
    assert.ok(pendingIdx < inProgIdx && inProgIdx < compIdx, 'Expected Completed tab immediately after In Progress');

    assert.ok(pageSrc.includes('No patients waiting in PRO queue'), 'Existing empty state preserved');
    assert.ok(pageSrc.includes('No completed records found'), 'Expected Completed empty-state title');
    assert.ok(pageSrc.includes('Patients appear here after their payment is completed.'), 'Expected Completed empty-state subtext');
    assert.ok(pageSrc.includes('View Record'), 'Expected View Record action in Completed table');
    assert.ok(pageSrc.includes('PROCompletedRecordModal'), 'Expected read-only modal integration');
  });

  test('3. PROCompletedRecordModal renders strictly read-only Patient, Treatment Plan, Prescriptions & Payments sections', () => {
    const modalSrc = readSrc('src/pages/pro/PROCompletedRecordModal.jsx');
    assert.ok(modalSrc.includes('Patient Details'));
    assert.ok(modalSrc.includes('Treatment Plan'));
    assert.ok(modalSrc.includes('Prescriptions'));
    assert.ok(modalSrc.includes('Payment Records'));
    assert.ok(modalSrc.includes('View / Print Receipt'));
    assert.ok(modalSrc.includes('PROInvoiceModal'));
    assert.ok(modalSrc.includes('Read-Only'));
    assert.ok(!modalSrc.includes('delete') && !modalSrc.includes('Record Payment'), 'Must stay strictly read-only');
  });
});
