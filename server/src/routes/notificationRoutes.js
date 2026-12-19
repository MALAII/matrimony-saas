const express = require('express');
const router = express.Router();
const {
  getMyNotifications,
  markNotificationsRead
} = require('../controllers/notificationController');
const tenantResolver = require('../middlewares/tenantResolver');
const { protect } = require('../middlewares/auth');

router.use(tenantResolver);
router.use(protect);

router.get('/', getMyNotifications);
router.put('/read', markNotificationsRead);

module.exports = router;
