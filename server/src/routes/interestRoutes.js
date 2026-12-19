const express = require('express');
const router = express.Router();
const { 
  sendInterest, 
  respondInterest, 
  cancelInterest,
  getMyInterests 
} = require('../controllers/interestController');
const tenantResolver = require('../middlewares/tenantResolver');
const { protect } = require('../middlewares/auth');

router.use(tenantResolver);
router.use(protect);

router.post('/', sendInterest);
router.get('/', getMyInterests);
router.put('/:id/respond', respondInterest);
router.put('/:id/cancel', cancelInterest);

module.exports = router;
