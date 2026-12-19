const express = require('express');
const router = express.Router();
const {
  getConversations,
  getMessagesWithPartner,
  sendMessageRest
} = require('../controllers/messageController');
const tenantResolver = require('../middlewares/tenantResolver');
const { protect } = require('../middlewares/auth');

router.use(tenantResolver);
router.use(protect);

router.get('/conversations', getConversations);
router.get('/:partnerId', getMessagesWithPartner);
router.post('/:partnerId', sendMessageRest);

module.exports = router;
