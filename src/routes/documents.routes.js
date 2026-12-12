const express = require('express');
const router = express.Router();
const multer = require('multer');
const documentsController = require('../controllers/documents.controller');
const { authenticateToken } = require('../middleware/auth');
const { authorizeRoles } = require('../middleware/rbac');
const { formatResponse } = require('../utils/helpers');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const handleDocumentUpload = (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json(formatResponse(false, null, 'File size exceeds 15 MB limit'));
      }
      return res.status(400).json(formatResponse(false, null, err.message || 'File upload failed'));
    }
    next();
  });
};

router.use(authenticateToken);
router.use(authorizeRoles('super_admin', 'pro_manager'));

router.get('/', documentsController.getDocuments);
router.get('/categories', documentsController.getDocumentCategories);
router.post('/', handleDocumentUpload, documentsController.uploadDocument);
router.get('/:id/preview', documentsController.previewDocument);
router.get('/:id/download', documentsController.downloadDocument);
router.delete('/:id', documentsController.deleteDocument);

module.exports = router;
