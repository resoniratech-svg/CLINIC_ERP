const xlsx = require('xlsx');

const MEDICINE_IMPORT_ALIASES = {
  medicine_name: [
    'medicine name', 'medicine', 'medicines', 'name',
    'product', 'product name', 'productname',
    'item', 'item name', 'itemname',
    'drug', 'drugs', 'drug name', 'drugname',
    'remedy', 'remedy name', 'remedyname',
    'medicine/product name', 'medicine product name',
    'description', 'name of medicine', 'm name', 'mname'
  ],
  potency: [
    'potency', 'strength', 'power',
    'potency/strength', 'potency / strength',
    'dilution', 'pot',
    'potency optional', 'potency (optional)',
    'strength optional', 'strength (optional)',
    'medicine potency', 'medicine strength', 'potency strength',
    'dosage', 'dose'
  ],
  quantity: [
    'quantity', 'qty', 'qty.', 'stock', 'stock qty', 'stock quantity',
    'opening stock', 'available qty', 'available quantity',
    'count', 'units', 'no of units',
    'initial quantity', 'opening quantity', 'q.t.y', 'qnty', 'quant'
  ],
  serial: [
    'serial number', 'serial no', 'serial.no', 'serial',
    'sno', 's no', 's.no',
    'sl no', 'sl. no', 'slno', 'sl.no', 'sl number', 'sl. number',
    'sr no', 'srno', 'sr.no', 'sr. no',
    'id', 'code', 'medicine code', 'item code',
    'sl#', 'serial#', 'number'
  ],
  expiry_date: [
    'expiry date', 'expiry', 'exp date', 'exp', 'expiration date',
    'best before', 'valid till', 'valid upto', 'exp. date', 'expirydate'
  ]
};

const ACCEPTED_MEDICINE_NAME_LABELS = [
  'Medicine Name', 'Product Name', 'Drug Name', 'Item Name',
  'Remedy Name', 'Medicine', 'Drugs', 'Product', 'Remedy',
  'Name', 'Description', 'Medicine/Product Name'
];

const EXCLUDED_QUANTITY_HEADERS = new Set([
  'amount', 'rate', 'mrp', 'price', 'purchase price', 'purchase_price',
  'purchaseprice', 'purchase rate', 'purchase_rate', 'purchaserate',
  'sale price', 'sale rate', 'saleprice', 'salerate', 'cost',
  'batch', 'batch number', 'batch no', 'batchnumber', 'batchno',
  'expiry', 'expiry date', 'expirydate'
]);

const FIELD_LABELS = {
  medicine_name: 'Medicine Name',
  potency: 'Potency / Strength',
  quantity: 'Quantity',
  serial: 'Serial Number / Sl.No',
  expiry_date: 'Expiry Date'
};

/**
 * Normalizes a spreadsheet header for alias matching:
 * strips BOM, trims whitespace, lowercases, drops trailing colons,
 * replaces dots/underscores/hyphens/slashes with spaces, and collapses whitespace.
 */
function normalizeHeaderString(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/:+$/, '')
    .replace(/[._/\-#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips all non-alphanumeric characters after trimming/lowercasing
 * so variants like "Sl. No.", "Medicine_Name:", "Qty." become "slno", "medicinename", "qty".
 */
function compactHeaderString(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const ALIAS_LOOKUP = (() => {
  const map = {};
  for (const [canonicalField, aliasList] of Object.entries(MEDICINE_IMPORT_ALIASES)) {
    for (const alias of aliasList) {
      const norm = normalizeHeaderString(alias);
      const compact = compactHeaderString(alias);
      if (norm) map[norm] = canonicalField;
      if (compact) map[compact] = canonicalField;
    }
  }
  return map;
})();

/**
 * Resolves raw spreadsheet header strings to canonical formulary fields.
 * - Requires at least one Medicine Name column.
 * - If multiple columns map to the same logical field, keeps the first and emits a warning.
 * - Ignores unknown/unmapped columns.
 */
function resolveMedicineImportHeaders(rawHeaders) {
  const detectedColumns = {}; // canonicalField -> [{ header, index }]
  const headerToField = {};
  const warnings = [];

  for (let i = 0; i < rawHeaders.length; i++) {
    const raw = rawHeaders[i];
    const cleanedRaw = raw === null || raw === undefined ? '' : String(raw).replace(/^\uFEFF/, '').trim();
    if (!cleanedRaw) continue;

    const norm = normalizeHeaderString(cleanedRaw);
    const compact = compactHeaderString(cleanedRaw);

    if (EXCLUDED_QUANTITY_HEADERS.has(norm) || EXCLUDED_QUANTITY_HEADERS.has(compact)) {
      continue;
    }

    const canonical = ALIAS_LOOKUP[norm] || ALIAS_LOOKUP[compact];
    if (canonical) {
      if (!detectedColumns[canonical]) {
        detectedColumns[canonical] = [];
      }
      detectedColumns[canonical].push({ header: cleanedRaw, index: i });
      if (!headerToField[cleanedRaw]) {
        headerToField[cleanedRaw] = canonical;
      }
    }
  }

  // If two or more columns map to the same field, use the first and warn (do not reject)
  for (const [field, entries] of Object.entries(detectedColumns)) {
    if (entries.length > 1) {
      const headerList = entries.map((e) => `"${e.header}"`).join(', ');
      warnings.push(
        `Multiple columns (${headerList}) matched "${FIELD_LABELS[field]}". Using "${entries[0].header}" and ignoring the duplicate column(s).`
      );
    }
  }

  if (!detectedColumns.medicine_name || detectedColumns.medicine_name.length === 0) {
    return {
      error: `Required Medicine Name column not found. Accepted header names include: ${ACCEPTED_MEDICINE_NAME_LABELS.join(', ')}.`
    };
  }

  return {
    success: true,
    warnings,
    detectedColumns: {
      serial: detectedColumns.serial ? detectedColumns.serial[0].header : null,
      medicine_name: detectedColumns.medicine_name[0].header,
      potency: detectedColumns.potency ? detectedColumns.potency[0].header : null,
      quantity: detectedColumns.quantity ? detectedColumns.quantity[0].header : null,
      expiry_date: detectedColumns.expiry_date ? detectedColumns.expiry_date[0].header : null
    },
    columnIndexes: {
      serial: detectedColumns.serial ? detectedColumns.serial[0].index : -1,
      medicine_name: detectedColumns.medicine_name[0].index,
      potency: detectedColumns.potency ? detectedColumns.potency[0].index : -1,
      quantity: detectedColumns.quantity ? detectedColumns.quantity[0].index : -1,
      expiry_date: detectedColumns.expiry_date ? detectedColumns.expiry_date[0].index : -1
    },
    headerToField
  };
}

function parseOptionalExpiryDate(rawVal) {
  if (rawVal === null || rawVal === undefined) return null;
  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 20000 && rawVal < 100000) {
    const utcDays = Math.floor(rawVal - 25569);
    const d = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const str = String(rawVal).replace(/^\uFEFF/, '').trim();
  if (!str) return null;

  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return null;
}

/**
 * Parses an optional quantity string/number.
 * Strips commas and spaces ("1,000" -> 1000). Blank -> 0.
 */
function parseOptionalQuantity(rawVal) {
  const cleaned = String(rawVal ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/[\s,\u00A0]+/g, '');

  if (cleaned === '') {
    return { valid: true, quantity: 0, wasBlank: true };
  }

  if (!/^-?\d+$/.test(cleaned)) {
    const asNum = Number(cleaned);
    if (!isNaN(asNum) && asNum < 0) {
      return { valid: false, reason: 'Quantity cannot be negative' };
    }
    return {
      valid: false,
      reason: `Invalid quantity "${String(rawVal).trim()}". Quantity must be a whole number (0 or greater)`
    };
  }

  const parsed = parseInt(cleaned, 10);
  if (parsed < 0) {
    return { valid: false, reason: 'Quantity cannot be negative' };
  }

  return { valid: true, quantity: parsed, wasBlank: false };
}

/**
 * Resolves an optional Serial Number cell.
 * - Numeric-only row counters (1, 2, 3...) or blank values are ignored -> auto-generate MED-xxxxx.
 * - Only values matching MED-xxxxx (e.g. MED-00001) are honored as explicit serial numbers.
 */
function resolveOptionalSerial(rawVal) {
  const cleaned = String(rawVal ?? '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return { serial: null, ignoredNumeric: false };
  }
  if (/^\d+$/.test(cleaned)) {
    return { serial: null, ignoredNumeric: true };
  }
  const medMatch = cleaned.match(/^MED-([0-9]+)$/i);
  if (medMatch) {
    const digits = medMatch[1];
    const normalized = `MED-${digits.length < 5 ? digits.padStart(5, '0') : digits}`;
    return { serial: normalized, ignoredNumeric: false };
  }
  return { serial: null, ignoredNumeric: false };
}

/**
 * Parses an .xlsx, .xls, or .csv buffer into normalized headers + data rows.
 * Automatically skips title/merged/blank rows to locate the header row containing
 * a recognizable Medicine Name column.
 */
function parseMedicineWorkbook(fileBuffer) {
  let bufferToRead = fileBuffer;
  if (
    Buffer.isBuffer(fileBuffer) &&
    fileBuffer.length >= 3 &&
    fileBuffer[0] === 0xEF &&
    fileBuffer[1] === 0xBB &&
    fileBuffer[2] === 0xBF
  ) {
    bufferToRead = fileBuffer.slice(3);
  }

  const workbook = xlsx.read(bufferToRead, { type: 'buffer' });
  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    const err = new Error('Uploaded file contains no worksheets.');
    err.status = 400;
    throw err;
  }

  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rawSheetData = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  if (!rawSheetData || rawSheetData.length === 0) {
    const err = new Error('Uploaded spreadsheet is empty.');
    err.status = 400;
    throw err;
  }

  let headerRowIndex = -1;
  let headerResolution = null;
  let hasAnyNonEmptyRow = false;

  for (let r = 0; r < rawSheetData.length; r++) {
    const row = rawSheetData[r];
    if (!row || !row.some((cell) => String(cell ?? '').replace(/^\uFEFF/, '').trim() !== '')) {
      continue;
    }
    hasAnyNonEmptyRow = true;
    const candidate = resolveMedicineImportHeaders(row);
    if (candidate.success) {
      headerRowIndex = r;
      headerResolution = candidate;
      break;
    }
  }

  if (!hasAnyNonEmptyRow) {
    const err = new Error('Uploaded spreadsheet contains no data rows.');
    err.status = 400;
    throw err;
  }

  if (headerRowIndex === -1 || !headerResolution) {
    const err = new Error(
      `Required Medicine Name column not found. Accepted header names include: ${ACCEPTED_MEDICINE_NAME_LABELS.join(', ')}.`
    );
    err.status = 400;
    throw err;
  }

  const {
    serial: serialIdx,
    medicine_name: medIdx,
    potency: potIdx,
    quantity: qtyIdx,
    expiry_date: expiryIdx
  } = headerResolution.columnIndexes;

  const dataRows = [];
  for (let r = headerRowIndex + 1; r < rawSheetData.length; r++) {
    const row = rawSheetData[r];
    if (!row || !row.some((cell) => String(cell ?? '').replace(/^\uFEFF/, '').trim() !== '')) {
      continue;
    }
    dataRows.push({
      rowNum: r + 1,
      rawSerial: serialIdx >= 0 ? String(row[serialIdx] ?? '').replace(/^\uFEFF/, '').trim() : '',
      medicineName: medIdx >= 0 ? String(row[medIdx] ?? '').replace(/^\uFEFF/, '').trim() : '',
      potency: potIdx >= 0 ? String(row[potIdx] ?? '').replace(/^\uFEFF/, '').trim() : '',
      quantityStr: qtyIdx >= 0 ? String(row[qtyIdx] ?? '').replace(/^\uFEFF/, '').trim() : '',
      expiryDate: expiryIdx >= 0 ? parseOptionalExpiryDate(row[expiryIdx]) : null
    });
  }

  return {
    headerResolution,
    dataRows
  };
}

module.exports = {
  MEDICINE_IMPORT_ALIASES,
  ACCEPTED_MEDICINE_NAME_LABELS,
  EXCLUDED_QUANTITY_HEADERS,
  normalizeHeaderString,
  compactHeaderString,
  resolveMedicineImportHeaders,
  parseOptionalQuantity,
  resolveOptionalSerial,
  parseMedicineWorkbook
};
