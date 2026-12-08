import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeProReturnTo } from '../src/utils/navigationUtils.js';

describe('PRO Checklist Clickable Redirect & Return Flow', () => {
  it('accepts valid internal /pro/ returnTo paths and rejects external or non-PRO targets', () => {
    assert.equal(sanitizeProReturnTo('/pro/patients/3006?tab=checklist', '/pro/patients/3006'), '/pro/patients/3006?tab=checklist');
    assert.equal(sanitizeProReturnTo('/pro/patients/3006', '/pro/queue'), '/pro/patients/3006');

    assert.equal(sanitizeProReturnTo('https://evil.com/pro/patients/1', '/pro/patients/3006'), '/pro/patients/3006');
    assert.equal(sanitizeProReturnTo('//evil.com/pro/patients/1', '/pro/patients/3006'), '/pro/patients/3006');
    assert.equal(sanitizeProReturnTo('javascript:alert(1)', '/pro/patients/3006'), '/pro/patients/3006');
    assert.equal(sanitizeProReturnTo('/doctor/queue', '/pro/patients/3006'), '/pro/patients/3006');
    assert.equal(sanitizeProReturnTo('/admin/users', null), null);
    assert.equal(sanitizeProReturnTo('', '/pro/patients/3006'), '/pro/patients/3006');
    assert.equal(sanitizeProReturnTo('/pro/patients/1\r\nSet-Cookie:x=1', '/pro/patients/3006'), '/pro/patients/3006');
  });

  it('wires clickable pending checklist items, keyboard support, partial payment subtext, due badge, and returnTo handling', () => {
    const overviewSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/pro/PROPatientOverviewPage.jsx'),
      'utf8'
    );
    const billingSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/pro/PROBillingPage.jsx'),
      'utf8'
    );
    const paymentsSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/pro/PROPaymentsPage.jsx'),
      'utf8'
    );

    // Overview clickable checklist gates + keyboard accessibility + warning when no invoice
    assert.match(overviewSrc, /Generate Invoice/);
    assert.match(overviewSrc, /Record Payment/);
    assert.match(overviewSrc, /Generate the treatment\/package invoice first/);
    assert.match(overviewSrc, /e\.key === 'Enter' \|\| e\.key === ' '/);
    assert.match(overviewSrc, /focus-visible:ring-2/);
    assert.match(overviewSrc, /completeLockRef\.current/);
    assert.match(overviewSrc, /Due: \{formatCurrency\(totalOutstandingDue\)\}/);
    assert.match(overviewSrc, /Paid: \$\{formatCurrency\(resolvedPaid\)\} \| Due: \$\{formatCurrency\(resolvedDue\)\}/);

    // Billing & Payments returnTo + sanitizeProReturnTo
    assert.match(billingSrc, /sanitizeProReturnTo/);
    assert.match(billingSrc, /qBillIdParam/);
    assert.match(billingSrc, /Back to Patient/);
    assert.match(paymentsSrc, /sanitizeProReturnTo/);
    assert.match(paymentsSrc, /if \(safeReturnTo\)/);
  });
});
