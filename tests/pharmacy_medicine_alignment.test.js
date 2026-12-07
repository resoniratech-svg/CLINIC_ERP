const request = require('supertest');
const app = require('../src/app');
const db = require('../src/db');
const fs = require('fs');
const path = require('path');

describe('Pharmacy Portal & Super Admin Pharmacy Master Alignment Integration Suite', () => {
  let adminToken;
  let pharmacyToken;
  let createdMedId;
  let createdMedSerial;

  beforeAll(async () => {
    // Run backfill migration to ensure clean state
    const migrationSql = fs.readFileSync(
      path.join(__dirname, '../migrations/backfill_medicine_serial_numbers.sql'),
      'utf8'
    );
    await db.query(migrationSql);

    // Super Admin login
    const adminRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: 'admin', password: 'SuperAdmin@123' });
    adminToken = adminRes.body?.data?.token;

    // Pharmacy login
    const phaRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: 'peter_pharmacy', password: 'Password@123' });
    pharmacyToken = phaRes.body?.data?.token;
  });

  describe('1. Serial Number Generation & Backfill Integrity', () => {
    test('1.1 All existing medicines have valid, unique MED-XXXXX serials', async () => {
      const res = await db.query(`SELECT id, serial_number, medicine_name FROM medicine_master`);
      expect(res.rows.length).toBeGreaterThan(0);
      for (const row of res.rows) {
        expect(row.serial_number).toBeDefined();
        expect(row.serial_number).not.toBeNull();
        expect(row.serial_number).toMatch(/^MED-[0-9]{5}$/);
      }
    });

    test('1.2 Serial backfill migration is idempotent', async () => {
      const before = await db.query(`SELECT id, serial_number FROM medicine_master ORDER BY id ASC`);
      const migrationSql = fs.readFileSync(
        path.join(__dirname, '../migrations/backfill_medicine_serial_numbers.sql'),
        'utf8'
      );
      await db.query(migrationSql);
      const after = await db.query(`SELECT id, serial_number FROM medicine_master ORDER BY id ASC`);
      expect(before.rows).toEqual(after.rows);
    });

    test('1.3 GET /api/v1/pharmacy/medicines/next-serial returns correct sequential serial for both roles', async () => {
      const adminNext = await request(app)
        .get('/api/v1/pharmacy/medicines/next-serial')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(adminNext.status).toBe(200);
      expect(adminNext.body.success).toBe(true);
      expect(adminNext.body.data.serial_number).toMatch(/^MED-[0-9]{5}$/);

      const pharmacyNext = await request(app)
        .get('/api/v1/pharmacy/medicines/next-serial')
        .set('Authorization', `Bearer ${pharmacyToken}`);
      expect(pharmacyNext.status).toBe(200);
      expect(pharmacyNext.body.success).toBe(true);
      expect(pharmacyNext.body.data.serial_number).toBe(adminNext.body.data.serial_number);
    });
  });

  describe('2. Canonical 4-Field Medicine Creation & Validation', () => {
    test('2.1 Rejects empty or whitespace-only medicine name', async () => {
      const res1 = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({ medicine_name: '', strength: '30C' });
      expect(res1.status).toBe(400);

      const res2 = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({ medicine_name: '   ', strength: '30C' });
      expect(res2.status).toBe(400);
    });

    test('2.2 Accepts empty or whitespace-only strength/potency and normalizes to null', async () => {
      const uniqueName = `Bryonia OptionalPotency ${Date.now()}`;
      const res = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({ medicine_name: uniqueName, strength: '  ' });
      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.medicine_name).toBe(uniqueName);
      expect(res.body.data.strength).toBeNull();
      expect(res.body.data.serial_number).toMatch(/^MED-[0-9]{5}$/);
    });

    test('2.3 Rejects negative or invalid numeric quantity', async () => {
      const res1 = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({ medicine_name: 'Bryonia Alba', strength: '30C', quantity: -10 });
      expect(res1.status).toBe(400);

      const res2 = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({ medicine_name: 'Bryonia Alba', strength: '30C', quantity: 'abc' });
      expect(res2.status).toBe(400);
    });

    test('2.4 Successfully creates medicine with optional quantity and assigns serial number', async () => {
      const uniqueName = `Hypericum Perf ${Date.now()}`;
      const res = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({
          medicine_name: uniqueName,
          strength: '200C',
          quantity: 75
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.medicine_name).toBe(uniqueName);
      expect(res.body.data.strength).toBe('200C');
      expect(res.body.data.serial_number).toMatch(/^MED-[0-9]{5}$/);

      createdMedId = res.body.data.id;
      createdMedSerial = res.body.data.serial_number;

      // Verify stock entry created
      const stockRes = await db.query(
        `SELECT * FROM medicine_stock WHERE medicine_id = $1`,
        [createdMedId]
      );
      expect(stockRes.rows.length).toBe(1);
      expect(stockRes.rows[0].quantity).toBe(75);
    });

    test('2.5 Successfully creates medicine with no quantity (optional)', async () => {
      const uniqueName = `Rhus Tox ${Date.now()}`;
      const res = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          medicine_name: uniqueName,
          strength: '1M'
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.medicine_name).toBe(uniqueName);
      expect(res.body.data.strength).toBe('1M');
      expect(res.body.data.serial_number).toMatch(/^MED-[0-9]{5}$/);

      // Verify no stock entry created
      const stockRes = await db.query(
        `SELECT * FROM medicine_stock WHERE medicine_id = $1`,
        [res.body.data.id]
      );
      expect(stockRes.rows.length).toBe(0);
    });
  });

  describe('3. Single Source of Truth & Duplicate Consolidation', () => {
    test('3.1 Adding existing medicine with different case or whitespace merges and consolidates stock', async () => {
      const initialStockRes = await db.query(
        `SELECT SUM(quantity) as qty FROM medicine_stock WHERE medicine_id = $1`,
        [createdMedId]
      );
      const initialQty = parseInt(initialStockRes.rows[0]?.qty || 0, 10);

      // Fetch created medicine details
      const medRes = await db.query(`SELECT medicine_name, strength FROM medicine_master WHERE id = $1`, [createdMedId]);
      const currentName = medRes.rows[0].medicine_name;

      // Post duplicate with altered casing and extra spacing
      const dupRes = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({
          medicine_name: `  ${currentName.toUpperCase()}  `,
          strength: ' 200C ',
          quantity: 25
        });

      expect(dupRes.status).toBe(200);
      expect(dupRes.body.success).toBe(true);
      expect(dupRes.body.data.id).toBe(createdMedId);
      expect(dupRes.body.data.serial_number).toBe(createdMedSerial);
      expect(dupRes.body.data.merged).toBe(true);

      const finalStockRes = await db.query(
        `SELECT SUM(quantity) as qty FROM medicine_stock WHERE medicine_id = $1`,
        [createdMedId]
      );
      const finalQty = parseInt(finalStockRes.rows[0]?.qty || 0, 10);
      expect(finalQty).toBe(initialQty + 25);
    });

    test('3.2 Same medicine name with different strength creates distinct record with new serial', async () => {
      const medRes = await db.query(`SELECT medicine_name FROM medicine_master WHERE id = $1`, [createdMedId]);
      const currentName = medRes.rows[0].medicine_name;

      const diffRes = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({
          medicine_name: currentName,
          strength: '10M',
          quantity: 10
        });

      expect(diffRes.status).toBe(201);
      expect(diffRes.body.data.id).not.toBe(createdMedId);
      expect(diffRes.body.data.serial_number).not.toBe(createdMedSerial);
      expect(diffRes.body.data.strength).toBe('10M');
    });

    test('3.3 Single source of truth: Super Admin and Pharmacy see identical catalog data', async () => {
      const adminList = await request(app)
        .get('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${adminToken}`);
      const pharmacyList = await request(app)
        .get('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`);

      expect(adminList.status).toBe(200);
      expect(pharmacyList.status).toBe(200);

      const adminItem = adminList.body.data.find(m => m.id === createdMedId);
      const pharmacyItem = pharmacyList.body.data.find(m => m.id === createdMedId);

      expect(adminItem).toBeDefined();
      expect(pharmacyItem).toBeDefined();
      expect(adminItem.serial_number).toBe(pharmacyItem.serial_number);
      expect(adminItem.medicine_name).toBe(pharmacyItem.medicine_name);
      expect(adminItem.strength).toBe(pharmacyItem.strength);
      expect(adminItem.quantity).toBe(pharmacyItem.quantity);
    });
  });

  describe('4. Medicine Update & Serial Immutability', () => {
    test('4.1 Updating medicine details updates name/strength but preserves serial_number', async () => {
      const updatedName = `Hypericum Perf Fortis ${Date.now()}`;
      const updateRes = await request(app)
        .put(`/api/v1/pharmacy/medicines/${createdMedId}`)
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({
          medicine_name: updatedName,
          strength: '200CH',
          serial_number: 'MED-99999' // attempt to override serial
        });

      expect(updateRes.status).toBe(200);
      expect(updateRes.body.success).toBe(true);

      const verifyRes = await db.query(`SELECT * FROM medicine_master WHERE id = $1`, [createdMedId]);
      expect(verifyRes.rows[0].medicine_name).toBe(updatedName);
      expect(verifyRes.rows[0].strength).toBe('200CH');
      // Serial number must NOT be overwritten
      expect(verifyRes.rows[0].serial_number).toBe(createdMedSerial);
      expect(verifyRes.rows[0].serial_number).not.toBe('MED-99999');
    });
  });

  describe('5. Stock Adjustments & Serial Integration', () => {
    test('5.1 Stock adjustments API returns serial_number and supports search by serial', async () => {
      // Find a stock item for createdMedId
      const sRes = await db.query(`SELECT id FROM medicine_stock WHERE medicine_id = $1 LIMIT 1`, [createdMedId]);
      if (sRes.rows.length > 0) {
        const stockId = sRes.rows[0].id;
        // Create an adjustment
        await request(app)
          .post('/api/v1/pharmacy/stock/adjustments')
          .set('Authorization', `Bearer ${pharmacyToken}`)
          .send({
            medicine_id: createdMedId,
            stock_id: stockId,
            physical_quantity: 100,
            reason: 'stock_count_correction',
            remarks: 'Audit verification test'
          });

        // Query adjustments with search by serial_number
        const adjRes = await request(app)
          .get(`/api/v1/pharmacy/stock/adjustments?search=${createdMedSerial}`)
          .set('Authorization', `Bearer ${pharmacyToken}`);

        expect(adjRes.status).toBe(200);
        expect(adjRes.body.success).toBe(true);
        expect(adjRes.body.data.length).toBeGreaterThan(0);
        expect(adjRes.body.data[0].serial_number).toBe(createdMedSerial);
        expect(adjRes.body.data[0].medicine_name).toBeDefined();
      }
    });
  });

  describe('6. Super Admin Excel Import Contract Compatibility', () => {
    test('6.1 Import confirm API accepts items with canonical formulary fields', async () => {
      const testImportName = `Imported Calcarea ${Date.now()}`;
      const payload = {
        file_name: 'test_formulary_import.xlsx',
        items: [
          {
            serial_number: '',
            medicine_name: testImportName,
            potency: '30C',
            quantity: 50
          }
        ],
        row_issues: [],
        duplicate_rows: 0,
        invalid_rows: 0
      };

      const res = await request(app)
        .post('/api/v1/pharmacy/medicines/import/confirm')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(payload);

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.successfully_imported).toBe(1);

      // Verify the imported medicine has an auto-assigned serial number and is visible to Pharmacy
      const phaSearch = await request(app)
        .get(`/api/v1/pharmacy/medicines?search=${encodeURIComponent(testImportName)}`)
        .set('Authorization', `Bearer ${pharmacyToken}`);

      expect(phaSearch.status).toBe(200);
      expect(phaSearch.body.data.length).toBe(1);
      expect(phaSearch.body.data[0].medicine_name).toBe(testImportName);
      expect(phaSearch.body.data[0].strength).toBe('30C');
      expect(phaSearch.body.data[0].serial_number).toMatch(/^MED-[0-9]{5}$/);
      expect(phaSearch.body.data[0].quantity).toBe(50);
    });

    test('6.2 Pharmacy user can directly preview and confirm medicine formulary Excel import', async () => {
      const xlsx = require('xlsx');
      const uniqueName = `PhaExcel_${Date.now()}`;
      const wsData = [
        ['Sl#', 'Drug Name', 'Power', 'Available Quantity'],
        ['1', uniqueName, '200C', 75],
      ];
      const ws = xlsx.utils.aoa_to_sheet(wsData);
      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, ws, 'Formulary');
      const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

      // Preview as pharmacy user
      const previewRes = await request(app)
        .post('/api/v1/pharmacy/medicines/import/preview')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .attach('file', buf, 'pharmacy_formulary.xlsx');

      expect(previewRes.status).toBe(200);
      expect(previewRes.body.success).toBe(true);
      expect(previewRes.body.data.valid_rows).toBe(1);
      expect(previewRes.body.data.detected_columns.medicine_name).toBe('Drug Name');
      expect(previewRes.body.data.detected_columns.potency).toBe('Power');
      expect(previewRes.body.data.detected_columns.quantity).toBe('Available Quantity');
      expect(previewRes.body.data.detected_columns.serial).toBe('Sl#');

      // Confirm import as pharmacy user
      const confirmRes = await request(app)
        .post('/api/v1/pharmacy/medicines/import/confirm')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({
          file_name: 'pharmacy_formulary.xlsx',
          items: previewRes.body.data.valid_items,
          row_issues: previewRes.body.data.row_issues,
          duplicate_rows: previewRes.body.data.duplicate_rows,
          invalid_rows: previewRes.body.data.invalid_rows
        });

      expect(confirmRes.status).toBe(201);
      expect(confirmRes.body.success).toBe(true);
      expect(confirmRes.body.data.successfully_imported).toBe(1);

      // Verify item exists with serial and stock
      const getRes = await request(app)
        .get(`/api/v1/pharmacy/medicines?search=${encodeURIComponent(uniqueName)}`)
        .set('Authorization', `Bearer ${pharmacyToken}`);

      expect(getRes.status).toBe(200);
      expect(getRes.body.data.length).toBe(1);
      expect(getRes.body.data[0].serial_number).toMatch(/^MED-[0-9]{5}$/);
      expect(getRes.body.data[0].quantity).toBe(75);
    });

    test('6.3 Re-importing stock increases quantity of existing medicine without creating duplicate records', async () => {
      const xlsx = require('xlsx');
      const medName = `ReimportMed_${Date.now()}`;
      
      // Step 1: Create initial medicine with 20 quantity
      const initRes = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({
          medicine_name: medName,
          strength: '1M',
          quantity: 20
        });
      expect(initRes.status).toBe(201);
      const initialSerial = initRes.body.data.serial_number;

      // Step 2: Import Excel with additional 30 quantity
      const wsData = [
        ['S.No', 'Medicine Name', 'Strength', 'Qty'],
        ['1', medName, '1M', 30],
      ];
      const ws = xlsx.utils.aoa_to_sheet(wsData);
      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, ws, 'Formulary');
      const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

      const previewRes = await request(app)
        .post('/api/v1/pharmacy/medicines/import/preview')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .attach('file', buf, 'reimport.xlsx');

      expect(previewRes.status).toBe(200);
      expect(previewRes.body.data.merged_count).toBe(1);
      expect(previewRes.body.data.new_items_count).toBe(0);

      const confirmRes = await request(app)
        .post('/api/v1/pharmacy/medicines/import/confirm')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({
          file_name: 'reimport.xlsx',
          items: previewRes.body.data.valid_items,
          row_issues: previewRes.body.data.row_issues,
          duplicate_rows: previewRes.body.data.duplicate_rows,
          invalid_rows: previewRes.body.data.invalid_rows
        });

      expect(confirmRes.status).toBe(201);
      expect(confirmRes.body.data.successfully_merged).toBe(1);

      // Verify no duplicates were created and total quantity accumulated to 50
      const checkRes = await request(app)
        .get(`/api/v1/pharmacy/medicines?search=${encodeURIComponent(medName)}`)
        .set('Authorization', `Bearer ${pharmacyToken}`);

      expect(checkRes.status).toBe(200);
      expect(checkRes.body.data.length).toBe(1);
      expect(checkRes.body.data[0].serial_number).toBe(initialSerial);
      expect(checkRes.body.data[0].quantity).toBe(50);
    });

    test('6.4 Duplicate mapped headers use the first column and return a warning (instead of failing)', async () => {
      const xlsx = require('xlsx');
      const wsData = [
        ['Medicine Name', 'Strength', 'Quantity', 'Stock Qty'],
        [`Test MultiCol ${Date.now()}`, '30C', 10, 20],
      ];
      const ws = xlsx.utils.aoa_to_sheet(wsData);
      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, ws, 'Formulary');
      const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

      const res = await request(app)
        .post('/api/v1/pharmacy/medicines/import/preview')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .attach('file', buf, 'duplicate_cols.xlsx');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.detected_columns.quantity).toBe('Quantity');
      expect(res.body.data.valid_items[0].quantity).toBe(10);
      expect(res.body.data.warnings.length).toBeGreaterThan(0);
      expect(res.body.data.warnings[0]).toMatch(/Multiple columns/);
    });

    test('6.5 Strictly excludes monetary columns (Amount, Rate, MRP, Purchase Price) from matching Quantity', async () => {
      const xlsx = require('xlsx');
      const wsData = [
        ['Medicine Name', 'Strength', 'Purchase Price', 'MRP', 'Amount', 'Rate'],
        ['No Quantity Med', '30C', 100, 150, 500, 99],
      ];
      const ws = xlsx.utils.aoa_to_sheet(wsData);
      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, ws, 'Formulary');
      const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

      const res = await request(app)
        .post('/api/v1/pharmacy/medicines/import/preview')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .attach('file', buf, 'monetary.xlsx');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.detected_columns.quantity).toBeNull();
      expect(res.body.data.valid_items[0].quantity).toBe(0);
    });
  });

  describe('7. Optional Potency / Strength End-to-End Scenarios (Super Admin & Pharmacy Portals)', () => {
    const xlsx = require('xlsx');

    test('7.1 Manual add with name only (no potency, no quantity) works in both portals and merges duplicates when potency is empty', async () => {
      const ts = Date.now();
      const adminMedName = `SA NameOnly ${ts}`;
      const phaMedName = `Pha NameOnly ${ts}`;

      // Super Admin manual add (name only)
      const saCreate = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ medicine_name: adminMedName });
      expect(saCreate.status).toBe(201);
      expect(saCreate.body.data.medicine_name).toBe(adminMedName);
      expect(saCreate.body.data.strength).toBeNull();
      expect(saCreate.body.data.serial_number).toMatch(/^MED-[0-9]{5}$/);

      // Duplicate check: adding same name with whitespace potency merges instead of creating duplicate
      const saDup = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ medicine_name: `  ${adminMedName.toLowerCase()}  `, strength: '   ', quantity: 15 });
      expect(saDup.status).toBe(200);
      expect(saDup.body.data.merged).toBe(true);
      expect(saDup.body.data.serial_number).toBe(saCreate.body.data.serial_number);
      expect(saDup.body.data.quantity).toBe(15);

      // Pharmacy manual add (name only)
      const phaCreate = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({ medicine_name: phaMedName, strength: null });
      expect(phaCreate.status).toBe(201);
      expect(phaCreate.body.data.strength).toBeNull();
      expect(phaCreate.body.data.serial_number).toMatch(/^MED-[0-9]{5}$/);
    });

    test('7.2 Manual add with name + potency continues to work and stays distinct from empty-potency entry', async () => {
      const ts = Date.now();
      const baseName = `Calendula Mix ${ts}`;

      const noPotRes = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({ medicine_name: baseName });
      expect(noPotRes.status).toBe(201);
      expect(noPotRes.body.data.strength).toBeNull();

      const withPotRes = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ medicine_name: baseName, strength: 'Q' });
      expect(withPotRes.status).toBe(201);
      expect(withPotRes.body.data.strength).toBe('Q');
      expect(withPotRes.body.data.serial_number).not.toBe(noPotRes.body.data.serial_number);
    });

    test('7.3 Excel upload with Potency column present but blank succeeds for both Super Admin and Pharmacy', async () => {
      const ts = Date.now();
      for (const [label, token] of [['SA', adminToken], ['PHA', pharmacyToken]]) {
        const medName = `BlankPotExcel_${label}_${ts}`;
        const ws = xlsx.utils.aoa_to_sheet([
          ['Sl.No', 'Medicine Name', 'Potency', 'Quantity'],
          ['1', medName, '', 12],
          ['2', `${medName}_NoQty`, '   ', '']
        ]);
        const wb = xlsx.utils.book_new();
        xlsx.utils.book_append_sheet(wb, ws, 'Formulary');
        const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

        const previewRes = await request(app)
          .post('/api/v1/pharmacy/medicines/import/preview')
          .set('Authorization', `Bearer ${token}`)
          .attach('file', buf, 'blank_potency.xlsx');
        expect(previewRes.status).toBe(200);
        expect(previewRes.body.data.valid_rows).toBe(2);
        expect(previewRes.body.data.invalid_rows).toBe(0);
        expect(previewRes.body.data.detected_columns.potency).toBe('Potency');

        const confirmRes = await request(app)
          .post('/api/v1/pharmacy/medicines/import/confirm')
          .set('Authorization', `Bearer ${token}`)
          .send({
            file_name: 'blank_potency.xlsx',
            items: previewRes.body.data.valid_items,
            row_issues: previewRes.body.data.row_issues,
            duplicate_rows: previewRes.body.data.duplicate_rows,
            invalid_rows: previewRes.body.data.invalid_rows
          });
        expect(confirmRes.status).toBe(201);
        expect(confirmRes.body.data.successfully_imported).toBe(2);
        expect(confirmRes.body.data.imported_medicines[0].strength).toBeNull();
      }
    });

    test('7.4 Excel upload with NO Potency column at all succeeds for both Super Admin and Pharmacy', async () => {
      const ts = Date.now();
      for (const [label, token] of [['SA', adminToken], ['PHA', pharmacyToken]]) {
        const medName = `NoPotCol_${label}_${ts}`;
        const ws = xlsx.utils.aoa_to_sheet([
          ['Medicine Name', 'Quantity'],
          [medName, 25],
          [`${medName}_Only`, '']
        ]);
        const wb = xlsx.utils.book_new();
        xlsx.utils.book_append_sheet(wb, ws, 'Formulary');
        const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

        const previewRes = await request(app)
          .post('/api/v1/pharmacy/medicines/import/preview')
          .set('Authorization', `Bearer ${token}`)
          .attach('file', buf, 'no_potency_col.xlsx');
        expect(previewRes.status).toBe(200);
        expect(previewRes.body.data.valid_rows).toBe(2);
        expect(previewRes.body.data.invalid_rows).toBe(0);
        expect(previewRes.body.data.detected_columns.potency).toBeNull();

        const confirmRes = await request(app)
          .post('/api/v1/pharmacy/medicines/import/confirm')
          .set('Authorization', `Bearer ${token}`)
          .send({
            file_name: 'no_potency_col.xlsx',
            items: previewRes.body.data.valid_items,
            row_issues: previewRes.body.data.row_issues,
            duplicate_rows: previewRes.body.data.duplicate_rows,
            invalid_rows: previewRes.body.data.invalid_rows
          });
        expect(confirmRes.status).toBe(201);
        expect(confirmRes.body.data.successfully_imported).toBe(2);
      }
    });

    test('7.5 Excel upload rejects rows missing Medicine Name with a clear error even without Potency column', async () => {
      const ts = Date.now();
      const ws = xlsx.utils.aoa_to_sheet([
        ['Medicine Name', 'Quantity'],
        ['', 10],
        [`ValidRow_${ts}`, 5]
      ]);
      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, ws, 'Formulary');
      const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

      const previewRes = await request(app)
        .post('/api/v1/pharmacy/medicines/import/preview')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', buf, 'missing_name.xlsx');
      expect(previewRes.status).toBe(200);
      expect(previewRes.body.data.valid_rows).toBe(1);
      expect(previewRes.body.data.invalid_rows).toBe(1);
      expect(previewRes.body.data.row_issues[0].reason).toBe('Medicine Name is missing');
    });

    test('7.6 Existing medicines display, search, and edit cleanly (including clearing or updating potency)', async () => {
      const ts = Date.now();
      const name = `EditableMed ${ts}`;
      const createRes = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ medicine_name: name, strength: '30C', quantity: 10 });
      expect(createRes.status).toBe(201);
      const id = createRes.body.data.id;
      const serial = createRes.body.data.serial_number;

      // Edit potency to empty (null)
      const clearRes = await request(app)
        .put(`/api/v1/pharmacy/medicines/${id}`)
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({ medicine_name: name, strength: '' });
      expect(clearRes.status).toBe(200);
      expect(clearRes.body.data.strength).toBeNull();
      expect(clearRes.body.data.serial_number).toBe(serial);

      // Search by name & serial still returns it
      const searchRes = await request(app)
        .get(`/api/v1/pharmacy/medicines?search=${encodeURIComponent(serial)}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.data.length).toBe(1);
      expect(searchRes.body.data[0].strength).toBeNull();
    });
  });

  describe('8. Part A — Delete Medicine Endpoint, Safety Checks & Branch Scoping', () => {
    test('8.1 Unauthenticated or unauthorized role cannot delete a medicine', async () => {
      const noAuth = await request(app).delete('/api/v1/pharmacy/medicines/1');
      expect(noAuth.status).toBe(401);
    });

    test('8.2 Soft deletes medicine with no stock or history for both Super Admin and Pharmacy, preserves serial, logs audit, and hides from list', async () => {
      const ts = Date.now();
      for (const [label, token] of [['SA', adminToken], ['PHA', pharmacyToken]]) {
        const medName = `Deletable_${label}_${ts}`;
        const createRes = await request(app)
          .post('/api/v1/pharmacy/medicines')
          .set('Authorization', `Bearer ${token}`)
          .send({ medicine_name: medName });
        expect(createRes.status).toBe(201);
        const medId = createRes.body.data.id;
        const serial = createRes.body.data.serial_number;

        const delRes = await request(app)
          .delete(`/api/v1/pharmacy/medicines/${medId}`)
          .set('Authorization', `Bearer ${token}`);
        expect(delRes.status).toBe(200);
        expect(delRes.body.success).toBe(true);

        // Must disappear from formulary list & search
        const listRes = await request(app)
          .get(`/api/v1/pharmacy/medicines?search=${encodeURIComponent(medName)}`)
          .set('Authorization', `Bearer ${token}`);
        expect(listRes.status).toBe(200);
        expect(listRes.body.data.find((m) => m.id === medId)).toBeUndefined();

        // DB row stays soft-deleted with serial preserved (never reused by next-serial)
        const dbRow = await db.query(`SELECT status, serial_number FROM medicine_master WHERE id = $1`, [medId]);
        expect(dbRow.rows[0].status).toBe('deleted');
        expect(dbRow.rows[0].serial_number).toBe(serial);

        const nextSerialRes = await request(app)
          .get('/api/v1/pharmacy/medicines/next-serial')
          .set('Authorization', `Bearer ${token}`);
        expect(nextSerialRes.body.data.serial_number).not.toBe(serial);

        // Verify audit log created (wait briefly for nextTick auditLogger)
        await new Promise((r) => setTimeout(r, 80));
        const auditRes = await db.query(
          `SELECT * FROM audit_logs WHERE action = 'Delete Medicine Master Item' AND record_id = $1 ORDER BY id DESC LIMIT 1`,
          [String(medId)]
        );
        expect(auditRes.rows.length).toBe(1);
      }
    });

    test('8.3 Blocks deleting a medicine that has stock or transaction history', async () => {
      const ts = Date.now();
      const createRes = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ medicine_name: `HasStockMed_${ts}`, strength: '30C', quantity: 10 });
      expect(createRes.status).toBe(201);
      const medId = createRes.body.data.id;

      const delRes = await request(app)
        .delete(`/api/v1/pharmacy/medicines/${medId}`)
        .set('Authorization', `Bearer ${pharmacyToken}`);
      expect(delRes.status).toBe(409);
      expect(delRes.body.success).toBe(false);
      expect(delRes.body.message).toMatch(/stock\/transaction history/i);
    });

    test('8.4 Blocks Pharmacy user from deleting a medicine referenced in another branch', async () => {
      const ts = Date.now();
      // Create second branch if not present
      const bCheck = await db.query(`SELECT branch_id FROM branches WHERE branch_id != 1 LIMIT 1`);
      let otherBranchId;
      if (bCheck.rows.length > 0) {
        otherBranchId = bCheck.rows[0].branch_id;
      } else {
        const bIns = await db.query(
          `INSERT INTO branches (branch_name, branch_code, status) VALUES ('Branch Two', 'BR002', 'active') RETURNING branch_id`
        );
        otherBranchId = bIns.rows[0].branch_id;
      }

      const medRes = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ medicine_name: `OtherBranchMed_${ts}`, strength: '1M' });
      expect(medRes.status).toBe(201);
      const medId = medRes.body.data.id;

      await db.query(
        `INSERT INTO medicine_stock (medicine_id, batch_number, expiry_date, quantity, branch_id)
         VALUES ($1, $2, CURRENT_DATE + INTERVAL '1 year', 20, $3)`,
        [medId, `OB-BAT-${ts}`, otherBranchId]
      );

      const delRes = await request(app)
        .delete(`/api/v1/pharmacy/medicines/${medId}`)
        .set('Authorization', `Bearer ${pharmacyToken}`);
      expect(delRes.status).toBe(403);
      expect(delRes.body.success).toBe(false);
      expect(delRes.body.message).toMatch(/another branch/i);
    });
  });

  describe('9. Part B — Flexible Headers, Optional Sl.No, CSV BOM, Multi-Row Header & Number Parsing', () => {
    const xlsx = require('xlsx');

    test('9.1 Accepts flexible headers ("Product Name", "Drugs", "Qty", "Sl.No", "Sr No") and ignores numeric Sl.No row counter', async () => {
      const ts = Date.now();
      for (const [label, token, headerSet] of [
        ['SA', adminToken, ['Sl.No:', 'Product Name', 'Dilution', 'Opening Stock']],
        ['PHA', pharmacyToken, ['Sr No', 'Drugs', 'Power', 'No of Units']]
      ]) {
        const med1 = `FlexHeader1_${label}_${ts}`;
        const med2 = `FlexHeader2_${label}_${ts}`;
        const ws = xlsx.utils.aoa_to_sheet([
          ['', 'WeCare Formulary Export Banner (Title Row)', '', ''],
          [],
          headerSet,
          ['1', med1, '200C', '1,000'],
          ['2', med2, '', '']
        ]);
        const wb = xlsx.utils.book_new();
        xlsx.utils.book_append_sheet(wb, ws, 'Sheet1');
        const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

        const previewRes = await request(app)
          .post('/api/v1/pharmacy/medicines/import/preview')
          .set('Authorization', `Bearer ${token}`)
          .attach('file', buf, `flex_${label}.xlsx`);

        expect(previewRes.status).toBe(200);
        expect(previewRes.body.data.valid_rows).toBe(2);
        expect(previewRes.body.data.valid_items[0].quantity).toBe(1000);
        expect(previewRes.body.data.valid_items[0].source_serial).toBeNull();
        expect(previewRes.body.data.valid_items[1].quantity).toBe(0);

        const confirmRes = await request(app)
          .post('/api/v1/pharmacy/medicines/import/confirm')
          .set('Authorization', `Bearer ${token}`)
          .send({
            file_name: `flex_${label}.xlsx`,
            items: previewRes.body.data.valid_items,
            row_issues: previewRes.body.data.row_issues,
            duplicate_rows: previewRes.body.data.duplicate_rows,
            skipped_rows: previewRes.body.data.skipped_rows,
            invalid_rows: previewRes.body.data.invalid_rows
          });
        expect(confirmRes.status).toBe(201);
        expect(confirmRes.body.data.successfully_imported).toBe(2);
        // Auto-generated MED-xxxxx serials (never numeric 1, 2)
        expect(confirmRes.body.data.imported_medicines[0].serial_number).toMatch(/^MED-[0-9]{5}$/);
        expect(confirmRes.body.data.imported_medicines[1].serial_number).toMatch(/^MED-[0-9]{5}$/);
      }
    });

    test('9.2 Supports CSV with UTF-8 BOM, only Medicine Name column, and ignores unknown columns', async () => {
      const ts = Date.now();
      const csvText = `\uFEFF  Medicine_Name: , Unknown Col \nCSV_Remedy_${ts}, extra_ignored\nCSV_Remedy2_${ts}, ignored2\n`;
      const buf = Buffer.from(csvText, 'utf8');

      const previewRes = await request(app)
        .post('/api/v1/pharmacy/medicines/import/preview')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .attach('file', buf, 'bom_only_name.csv');

      expect(previewRes.status).toBe(200);
      expect(previewRes.body.data.valid_rows).toBe(2);
      expect(previewRes.body.data.detected_columns.serial).toBeNull();
      expect(previewRes.body.data.detected_columns.potency).toBeNull();
      expect(previewRes.body.data.detected_columns.quantity).toBeNull();

      const confirmRes = await request(app)
        .post('/api/v1/pharmacy/medicines/import/confirm')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .send({
          file_name: 'bom_only_name.csv',
          items: previewRes.body.data.valid_items,
          row_issues: [],
          invalid_rows: 0
        });
      expect(confirmRes.status).toBe(201);
      expect(confirmRes.body.data.successfully_imported).toBe(2);
    });

    test('9.3 Honors valid new MED-xxxxx serial and skips already-existing MED-xxxxx serial without overwriting', async () => {
      const ts = Date.now();
      const existingRes = await request(app)
        .post('/api/v1/pharmacy/medicines')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ medicine_name: `ExistingSerialOwner_${ts}`, strength: '30C' });
      const existingSerial = existingRes.body.data.serial_number;

      const ws = xlsx.utils.aoa_to_sheet([
        ['Serial Number', 'Medicine Name'],
        [existingSerial, `ShouldBeSkipped_${ts}`],
        [`MED-99${String(ts).slice(-4)}`, `ValidCustomSerial_${ts}`]
      ]);
      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, ws, 'Sheet1');
      const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

      const previewRes = await request(app)
        .post('/api/v1/pharmacy/medicines/import/preview')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', buf, 'explicit_serials.xlsx');
      expect(previewRes.status).toBe(200);
      expect(previewRes.body.data.skipped_rows).toBe(1);
      expect(previewRes.body.data.valid_rows).toBe(1);
      expect(previewRes.body.data.skipped_items[0].reason).toMatch(/already exists/i);
    });

    test('9.4 Fails cleanly with accepted header names list when no column maps to Medicine Name', async () => {
      const ws = xlsx.utils.aoa_to_sheet([
        ['Sl.No', 'Potency', 'Qty'],
        ['1', '30C', '10']
      ]);
      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, ws, 'BadHeaders');
      const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

      const res = await request(app)
        .post('/api/v1/pharmacy/medicines/import/preview')
        .set('Authorization', `Bearer ${pharmacyToken}`)
        .attach('file', buf, 'bad_headers.xlsx');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/Accepted header names include/i);
      expect(res.body.message).toMatch(/Product Name/);
    });
  });
});

