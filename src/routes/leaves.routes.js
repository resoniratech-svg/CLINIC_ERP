const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const { authorizeRoles } = require('../middleware/rbac');
const leavesController = require('../controllers/leaves.controller');

router.use(authenticateToken);

// Staff Leave Application & History (Doctor, Receptionist, PRO, Pharmacy, Executive)
router.post('/apply', leavesController.applyLeave);
router.get('/my', leavesController.getMyLeaves);
router.get('/:id/proof', leavesController.getLeaveProof);

// Super Admin Leave Management
router.get('/', authorizeRoles('super_admin'), leavesController.getAllLeaves);
router.put('/:id/review', authorizeRoles('super_admin'), leavesController.reviewLeave);

module.exports = router;
