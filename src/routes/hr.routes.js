const express = require('express');
const router = express.Router();
const hrController = require('../controllers/hr.controller');
const { authenticateToken } = require('../middleware/auth');
const { authorizeRoles } = require('../middleware/rbac');

router.use(authenticateToken);

// Super Admin: Attendance & Salary Payroll
router.get('/attendance', authorizeRoles('super_admin'), hrController.getDailyAttendance);
router.post('/attendance', authorizeRoles('super_admin'), hrController.saveDailyAttendance);
router.get('/attendance/staff/:userId', authorizeRoles('super_admin'), hrController.getStaffMonthlyAttendance);
router.get('/salary/configs', authorizeRoles('super_admin'), hrController.getSalaryConfigs);
router.put('/salary/configs/:userId', authorizeRoles('super_admin'), hrController.updateSalaryConfig);
router.get('/payroll', authorizeRoles('super_admin'), hrController.getMonthlyPayroll);
router.post('/payroll/pay', authorizeRoles('super_admin'), hrController.payStaffSalary);

// Staff (Doctor, Receptionist, PRO, Pharmacy, Executive): View Own Attendance & Salary
router.get('/my/attendance', hrController.getMyAttendance);
router.get('/my/salary', hrController.getMySalary);

module.exports = router;
