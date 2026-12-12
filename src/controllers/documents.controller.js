const path = require('path');
const db = require('../db');
const { formatResponse, escapeLike } = require('../utils/helpers');

const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.csv',
  '.txt',
  '.ppt',
  '.pptx',
]);

function cleanOptionalString(val) {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  return trimmed || null;
}

function isAllowedFile(file) {
  if (!file || !file.originalname) return false;
  const ext = path.extname(file.originalname).toLowerCase();
  return ALLOWED_EXTENSIONS.has(ext);
}

/**
 * List shared documents for the current branch (Super Admin & PRO).
 */
async function getDocuments(req, res) {
  try {
    const branchId = req.user.branch_id || 1;
    const { search, sender_role, category } = req.query;

    let query = `
      SELECT d.document_id, d.branch_id, d.title, d.category, d.notes,
             d.file_name, d.mime_type, d.file_size,
             d.uploaded_by, d.uploaded_by_role, d.status, d.created_at, d.updated_at,
             u.full_name AS uploaded_by_name, u.username AS uploaded_by_username
      FROM documents d
      LEFT JOIN users u ON d.uploaded_by = u.user_id
      WHERE d.branch_id = $1 AND d.status = 'active'
    `;
    const params = [branchId];

    if (sender_role && sender_role.trim()) {
      params.push(sender_role.trim());
      query += ` AND d.uploaded_by_role = $${params.length}`;
    }

    if (category && category.trim()) {
      params.push(category.trim());
      query += ` AND LOWER(COALESCE(d.category, '')) = LOWER($${params.length})`;
    }

    if (search && search.trim()) {
      const escaped = escapeLike(search.trim());
      params.push(`%${escaped}%`);
      query += ` AND (
        d.title ILIKE $${params.length}
        OR COALESCE(d.category, '') ILIKE $${params.length}
        OR COALESCE(d.notes, '') ILIKE $${params.length}
        OR d.file_name ILIKE $${params.length}
        OR COALESCE(u.full_name, '') ILIKE $${params.length}
      )`;
    }

    query += ` ORDER BY d.created_at DESC, d.document_id DESC`;

    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Documents retrieved successfully'));
  } catch (err) {
    console.error('getDocuments error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

/**
 * Return distinct non-empty categories present on active branch documents.
 */
async function getDocumentCategories(req, res) {
  try {
    const branchId = req.user.branch_id || 1;
    const catRes = await db.query(
      `SELECT DISTINCT TRIM(category) AS category
       FROM documents
       WHERE branch_id = $1
         AND status = 'active'
         AND category IS NOT NULL
         AND TRIM(category) != ''
       ORDER BY TRIM(category) ASC`,
      [branchId]
    );
    return res.json(
      formatResponse(
        true,
        catRes.rows.map((r) => r.category),
        'Document categories retrieved successfully'
      )
    );
  } catch (err) {
    console.error('getDocumentCategories error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

/**
 * Upload a new certificate, PDF, image, or document shared between Super Admin and PRO.
 */
async function uploadDocument(req, res) {
  try {
    const branchId = req.user.branch_id || 1;
    const userId = req.user.user_id;
    const userRole = req.user.role;

    const cleanTitle = cleanOptionalString(req.body?.title);
    if (!cleanTitle) {
      return res.status(400).json(formatResponse(false, null, 'Document title is required'));
    }
    if (cleanTitle.length > 200) {
      return res.status(400).json(formatResponse(false, null, 'Document title must be 200 characters or fewer'));
    }

    const file = req.file;
    if (!file || !file.buffer) {
      return res.status(400).json(formatResponse(false, null, 'Please select a file to upload'));
    }

    if (!isAllowedFile(file)) {
      return res.status(400).json(
        formatResponse(false, null, 'Unsupported file type. Allowed: PDF, JPG, JPEG, PNG, WEBP, GIF, BMP, DOC, DOCX, XLS, XLSX, CSV, TXT, PPT, PPTX')
      );
    }

    const cleanCategory = cleanOptionalString(req.body?.category);
    if (cleanCategory && cleanCategory.length > 100) {
      return res.status(400).json(formatResponse(false, null, 'Category must be 100 characters or fewer'));
    }
    const cleanNotes = cleanOptionalString(req.body?.notes);
    const safeFileName = path.basename(file.originalname).slice(0, 255);
    const mimeType = file.mimetype || 'application/octet-stream';

    const insertRes = await db.query(
      `INSERT INTO documents (
         branch_id, title, category, notes,
         file_name, mime_type, file_size, file_data,
         uploaded_by, uploaded_by_role
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING document_id, branch_id, title, category, notes,
                 file_name, mime_type, file_size,
                 uploaded_by, uploaded_by_role, status, created_at, updated_at`,
      [
        branchId,
        cleanTitle,
        cleanCategory,
        cleanNotes,
        safeFileName,
        mimeType,
        file.size,
        file.buffer,
        userId,
        userRole,
      ]
    );

    const createdDoc = {
      ...insertRes.rows[0],
      uploaded_by_name: req.user.full_name || null,
      uploaded_by_username: req.user.username || null,
    };

    res.locals.auditEntry = {
      module: 'Documents',
      action: 'Upload Document',
      recordId: createdDoc.document_id,
      newValue: {
        title: createdDoc.title,
        category: createdDoc.category,
        file_name: createdDoc.file_name,
        file_size: createdDoc.file_size,
        uploaded_by_role: createdDoc.uploaded_by_role,
      },
    };

    return res.status(201).json(formatResponse(true, createdDoc, 'Document uploaded successfully'));
  } catch (err) {
    console.error('uploadDocument error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

/**
 * Shared binary streaming helper for preview and download.
 */
async function streamDocument(req, res, dispositionType) {
  try {
    const docId = parseInt(req.params.id, 10);
    if (isNaN(docId) || docId <= 0) {
      return res.status(400).json(formatResponse(false, null, 'Invalid document ID'));
    }

    const branchId = req.user.branch_id || 1;
    const docRes = await db.query(
      `SELECT document_id, file_name, mime_type, file_size, file_data
       FROM documents
       WHERE document_id = $1 AND branch_id = $2 AND status = 'active'`,
      [docId, branchId]
    );

    if (docRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Document not found'));
    }

    const doc = docRes.rows[0];
    const safeName = String(doc.file_name || 'document').replace(/["\r\n\\]/g, '_');

    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
    res.setHeader('Content-Length', doc.file_data.length);
    res.setHeader(
      'Content-Disposition',
      `${dispositionType}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
    );
    return res.send(doc.file_data);
  } catch (err) {
    console.error('streamDocument error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

function previewDocument(req, res) {
  return streamDocument(req, res, 'inline');
}

function downloadDocument(req, res) {
  return streamDocument(req, res, 'attachment');
}

/**
 * Soft-delete a document (available to both Super Admin and PRO).
 */
async function deleteDocument(req, res) {
  try {
    const docId = parseInt(req.params.id, 10);
    if (isNaN(docId) || docId <= 0) {
      return res.status(400).json(formatResponse(false, null, 'Invalid document ID'));
    }

    const branchId = req.user.branch_id || 1;
    const existingRes = await db.query(
      `SELECT document_id, title, category, file_name, uploaded_by, uploaded_by_role
       FROM documents
       WHERE document_id = $1 AND branch_id = $2 AND status = 'active'`,
      [docId, branchId]
    );

    if (existingRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Document not found'));
    }

    const existing = existingRes.rows[0];
    await db.query(
      `UPDATE documents
       SET status = 'deleted',
           deleted_by = $1,
           deleted_at = now(),
           updated_at = now()
       WHERE document_id = $2`,
      [req.user.user_id, docId]
    );

    res.locals.auditEntry = {
      module: 'Documents',
      action: 'Delete Document',
      recordId: docId,
      oldValue: {
        title: existing.title,
        category: existing.category,
        file_name: existing.file_name,
        uploaded_by_role: existing.uploaded_by_role,
      },
      newValue: { status: 'deleted', deleted_by: req.user.user_id },
    };

    return res.json(formatResponse(true, { document_id: docId }, 'Document deleted successfully'));
  } catch (err) {
    console.error('deleteDocument error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

module.exports = {
  getDocuments,
  getDocumentCategories,
  uploadDocument,
  previewDocument,
  downloadDocument,
  deleteDocument,
};
