const fs = require('fs');
const path = require('path');
const {
  CLINIC_INFO,
  PAYMENT_RECEIPT_TERMS,
  formatBranchHeader,
  sanitizeBranchContact
} = require('../config/clinicInfo');

let CachedPDFDocument = null;
function getPDFDocument() {
  if (CachedPDFDocument) return CachedPDFDocument;
  if (process.env.JEST_WORKER_ID !== undefined) {
    // Load pdfkit via Node's native Module._load so Jest's CJS runtime does not choke on fontkit/linebreak ESM
    const Module = require('module');
    CachedPDFDocument = Module._load(require.resolve('pdfkit'), null, false);
    return CachedPDFDocument;
  }
  CachedPDFDocument = require('pdfkit');
  return CachedPDFDocument;
}

const LOGO_CANDIDATES = [
  path.join(__dirname, '../assets/wecare_logo_cropped.png'),
  path.join(__dirname, '../assets/wecare_logo.png')
];

function resolveLogoPath() {
  for (const p of LOGO_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function formatIndianNumber(val) {
  const num = Number(val);
  const safe = Number.isFinite(num) ? num : 0;
  return safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/**
 * Draws a crisp vector Indian Rupee symbol (₹) matching fontSize, then returns symbol width + gap.
 * Built-in PDF Type1 Times fonts lack U+20B9 in WinAnsi encoding; drawing vector strokes guarantees
 * clean rendering across every OS without shipping a large custom font bundle.
 */
function drawRupeeSymbol(doc, x, topY, fontSize) {
  const h = fontSize * 0.68;
  const w = fontSize * 0.44;
  const y0 = topY + fontSize * 0.2;
  const lineW = Math.max(0.75, fontSize * 0.08);

  doc.save();
  doc.strokeColor('#000000').lineWidth(lineW).lineCap('round').lineJoin('round');

  // Top horizontal bar
  doc.moveTo(x, y0).lineTo(x + w, y0).stroke();
  // Second horizontal bar
  const y1 = y0 + h * 0.28;
  doc.moveTo(x, y1).lineTo(x + w, y1).stroke();
  // Curve on right + lower neck + diagonal leg
  doc
    .moveTo(x + w * 0.35, y0)
    .bezierCurveTo(x + w * 0.85, y0, x + w * 0.85, y0 + h * 0.52, x + w * 0.25, y0 + h * 0.54)
    .lineTo(x, y0 + h * 0.54)
    .lineTo(x + w * 0.72, y0 + h)
    .stroke();

  doc.restore();
  return w + fontSize * 0.14;
}

function drawLabeledMoneyLine(doc, { label, amount, x, y, fontSize = 10.5 }) {
  doc.font('Times-Bold').fontSize(fontSize).fillColor('#000000');
  const labelText = `${label} `;
  doc.text(labelText, x, y, { lineBreak: false });
  const textWidth = doc.widthOfString(labelText);
  const symW = drawRupeeSymbol(doc, x + textWidth + 1, y, fontSize);
  doc.text(formatIndianNumber(amount), x + textWidth + 1 + symW, y, { lineBreak: false });
}

function safeStr(v, fallback = '-') {
  if (v === null || v === undefined) return fallback;
  const s = String(v).trim();
  if (!s || s.toLowerCase() === 'null' || s.toLowerCase() === 'undefined' || s.toLowerCase() === 'nan') {
    return fallback;
  }
  return s;
}

function formatMethodLabel(method) {
  const m = safeStr(method, '-');
  if (m === '-') return '-';
  const upperMap = { upi: 'UPI', cash: 'Cash', card: 'Card', razorpay: 'Razorpay', bajaj_pay: 'Bajaj Pay' };
  const key = m.toLowerCase().replace(/\s+/g, '_');
  if (upperMap[key]) return upperMap[key];
  return m
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Generates an A4 portrait Payment Receipt PDF Buffer matching the Word-style reference.
 */
function buildPaymentReceiptPdfBuffer(receipt) {
  return new Promise((resolve, reject) => {
    const PDFDocument = getPDFDocument();
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'portrait',
      margins: { top: 32, bottom: 30, left: 42, right: 42 },
      info: {
        Title: `Payment Receipt - ${safeStr(receipt.receiptNumber || receipt.billNumber, 'Receipt')}`,
        Author: CLINIC_INFO.brandName
      }
    });

    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;
    const left = 42;
    const right = pageWidth - 42;
    const contentWidth = right - left;

    // 1. HEADER: Top-left logo + centered clinic name, branch & address
    const logoPath = resolveLogoPath();
    const headerTop = 32;
    const logoHeight = 82;
    const logoBoxWidth = 92;

    if (logoPath) {
      try {
        const logoBuffer = fs.readFileSync(logoPath);
        doc.image(logoBuffer, left, headerTop, { fit: [logoBoxWidth, logoHeight] });
      } catch (_) {
        // Ignore broken image gracefully
      }
    }

    const textBlockLeft = left + logoBoxWidth + 6;
    const textBlockWidth = contentWidth - logoBoxWidth - 6;

    const sanitizedContact = sanitizeBranchContact({
      branch_name: receipt.branchName,
      branch_address: receipt.branchAddress,
      branch_phone: receipt.branchPhone,
      branch_email: receipt.branchEmail
    });
    const branchHeader = formatBranchHeader(receipt.branchName || sanitizedContact.branch_name);
    const branchAddress = sanitizedContact.branch_address;
    const branchPhone = sanitizedContact.branch_phone;
    const branchEmail = sanitizedContact.branch_email;

    let hy = headerTop + 2;
    doc.font('Times-Bold').fontSize(17.5).fillColor('#000000');
    doc.text(CLINIC_INFO.receiptClinicTitle, textBlockLeft, hy, { width: textBlockWidth, align: 'center' });
    hy = doc.y + 1;

    doc.font('Times-Bold').fontSize(13.5).fillColor('#000000');
    doc.text(branchHeader, textBlockLeft, hy, { width: textBlockWidth, align: 'center' });
    hy = doc.y + 3;

    doc.font('Times-Roman').fontSize(8.5).fillColor('#000000');
    if (branchAddress === CLINIC_INFO.fullAddress) {
      doc.text(CLINIC_INFO.addressLine1, textBlockLeft, hy, { width: textBlockWidth, align: 'center', lineGap: 1 });
      hy = doc.y + 0.5;
      doc.text(CLINIC_INFO.addressLine2, textBlockLeft, hy, { width: textBlockWidth, align: 'center', lineGap: 1 });
    } else {
      doc.text(branchAddress, textBlockLeft, hy, { width: textBlockWidth, align: 'center', lineGap: 1 });
    }
    hy = doc.y + 1;
    doc.text(`Phone: ${branchPhone}`, textBlockLeft, hy, { width: textBlockWidth, align: 'center' });
    hy = doc.y + 1;
    doc.text(`Email: ${branchEmail}`, textBlockLeft, hy, { width: textBlockWidth, align: 'center' });

    const headerBottom = Math.max(headerTop + logoHeight + 4, doc.y + 6);

    // 2. TITLE: PAYMENT RECEIPT + thin horizontal line
    doc.font('Times-Bold').fontSize(12).fillColor('#000000');
    doc.text('PAYMENT RECEIPT', left, headerBottom + 2, { width: contentWidth, align: 'center' });
    const ruleY = doc.y + 4;
    doc.save().strokeColor('#000000').lineWidth(0.8).moveTo(left, ruleY).lineTo(right, ruleY).stroke().restore();

    // 3. PATIENT DETAILS
    let y = ruleY + 10;
    const patientName = safeStr(receipt.patientName, '-');
    const regNo = safeStr(receipt.regNo, '-');
    const ageNum = receipt.age !== null && receipt.age !== undefined && String(receipt.age).trim() !== ''
      ? String(receipt.age).replace(/[^0-9]/g, '') || String(receipt.age).trim()
      : null;
    const genderRaw = receipt.gender ? String(receipt.gender).trim().toUpperCase() : '';
    const receiptNo = safeStr(receipt.receiptNumber, '');
    const dateStr = safeStr(receipt.dateFormatted, '');

    if (receiptNo || dateStr) {
      doc.font('Times-Bold').fontSize(9.5).fillColor('#000000');
      const metaParts = [];
      if (receiptNo && receiptNo !== '-') metaParts.push(`Receipt No: ${receiptNo}`);
      if (dateStr && dateStr !== '-') metaParts.push(`Date: ${dateStr}`);
      if (metaParts.length > 0) {
        doc.text(metaParts.join('    |    '), left, y, { width: contentWidth, align: 'right' });
        y = doc.y + 4;
      }
    }

    doc.font('Times-Bold').fontSize(11).fillColor('#000000');
    doc.text(`Patient's Name: ${patientName}`, left, y, { width: contentWidth });
    y = doc.y + 4;

    const regAgeText = ageNum ? `Reg No: ${regNo}   Age: ${ageNum}Y` : `Reg No: ${regNo}`;
    doc.text(regAgeText, left, y, { width: contentWidth });
    y = doc.y + 4;

    if (genderRaw) {
      doc.text(`Gender: ${genderRaw}`, left, y, { width: contentWidth });
      y = doc.y + 4;
    }

    if (receipt.renewalDate) {
      doc.text(`Renewal Date: ${safeStr(receipt.renewalDate, '')}`, left, y, { width: contentWidth });
      y = doc.y + 4;
    }

    // 4. PAYMENT DETAILS
    y += 8;
    const feeLabel = safeStr(receipt.feeLabel, 'Treatment Fee:');
    const baseAmount = Number(receipt.baseAmount ?? receipt.grandTotal ?? 0);
    const discountAmount = Number(receipt.discountAmount ?? 0);
    const taxAmount = Number(receipt.taxAmount ?? 0);
    const hasExplicitPaid = receipt.paidAmount !== undefined && receipt.paidAmount !== null;
    const paidAmount = Number(receipt.paidAmount ?? 0);
    const balanceAmount = Math.max(0, Number(receipt.balanceAmount ?? 0));
    const grandTotal = Number(receipt.grandTotal ?? 0);
    const methodDisplay = formatMethodLabel(receipt.paymentMethod);

    const lineStep = 15;
    drawLabeledMoneyLine(doc, { label: feeLabel, amount: baseAmount, x: left, y, fontSize: 10.5 });
    y += lineStep;

    if (discountAmount > 0) {
      const couponTag = receipt.couponCode ? ` (${receipt.couponCode})` : '';
      drawLabeledMoneyLine(doc, {
        label: `Discount${couponTag}:`,
        amount: discountAmount,
        x: left,
        y,
        fontSize: 10.5
      });
      y += lineStep;
    }

    if (taxAmount > 0) {
      drawLabeledMoneyLine(doc, { label: 'GST / Tax:', amount: taxAmount, x: left, y, fontSize: 10.5 });
      y += lineStep;
    }

    if (hasExplicitPaid && receipt.showPaidLine !== false && (balanceAmount > 0 || paidAmount !== grandTotal)) {
      drawLabeledMoneyLine(doc, { label: 'Amount Paid:', amount: paidAmount, x: left, y, fontSize: 10.5 });
      y += lineStep;
    }

    drawLabeledMoneyLine(doc, { label: 'Balance Amount:', amount: balanceAmount, x: left, y, fontSize: 10.5 });
    y += lineStep;

    doc.font('Times-Bold').fontSize(10.5).fillColor('#000000');
    doc.text(`Payment Method: ${methodDisplay}`, left, y, { width: contentWidth });
    y = doc.y + 3;

    drawLabeledMoneyLine(doc, { label: 'Grand Total:', amount: grandTotal, x: left, y, fontSize: 10.5 });
    y += lineStep + 4;

    // 5. TERMS & CONDITIONS
    doc.font('Times-Bold').fontSize(10.5).fillColor('#000000');
    doc.text('TERMS & CONDITIONS:', left, y, { underline: true });
    y = doc.y + 4;

    const bulletX = left + 8;
    const termTextX = left + 20;
    const termWidth = right - termTextX;

    doc.font('Times-Bold').fontSize(8.5).fillColor('#000000');
    for (const term of PAYMENT_RECEIPT_TERMS) {
      // Prevent splitting a single bullet across pages
      const hNeeded = doc.heightOfString(term, { width: termWidth, lineGap: 1 }) + 3;
      if (y + hNeeded > pageHeight - 78) {
        doc.addPage();
        y = 36;
      }
      doc.font('Times-Bold').fontSize(8.5).fillColor('#000000');
      doc.text('\u2022', bulletX, y, { lineBreak: false });
      doc.text(term, termTextX, y, { width: termWidth, lineGap: 1 });
      y = doc.y + 2.5;
    }

    // 6. FOOTER / SIGNATURES (keep together at bottom when space allows)
    const footerHeightNeeded = 52;
    const bottomFooterY = pageHeight - 30 - footerHeightNeeded;
    if (y + footerHeightNeeded > pageHeight - 30) {
      doc.addPage();
      y = 36;
    }
    const sigY = Math.max(y + 18, bottomFooterY + 14);
    const colWidth = contentWidth / 2 - 10;

    doc.font('Times-Roman').fontSize(10.5).fillColor('#000000');
    doc.text('Patient / Attendants Signature', left, sigY, { width: colWidth, align: 'left' });
    doc.text('Mobile:', left, sigY + 14, { width: colWidth, align: 'left' });

    doc.text('Authorized Signatory Cashier', right - colWidth, sigY, { width: colWidth, align: 'right' });
    doc.text(`Name: ${CLINIC_INFO.authorizedCashierName}`, right - colWidth, sigY + 14, { width: colWidth, align: 'right' });

    doc.end();
  });
}

module.exports = {
  buildPaymentReceiptPdfBuffer,
  formatIndianNumber
};
