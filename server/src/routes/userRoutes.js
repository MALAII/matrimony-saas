const express = require('express');
const router = express.Router();
const { 
  searchProfiles, 
  getProfileById, 
  updateProfile,
  unlockContact,
  createMembershipOrder,
  verifyMembershipPayment,
  getMyPayments,
  checkoutMembership,
  uploadProfilePhoto,
  deleteProfilePhoto,
  uploadKycDocument,
  toggleShortlist,
  getShortlistedProfiles,
  toggleBlockUser,
  getBlockedProfiles,
  reportUser
} = require('../controllers/userController');
const { tenantResolver, requireNonGracePeriod } = require('../middlewares/tenantResolver');
const { protect } = require('../middlewares/auth');
const { uploadPhoto, uploadKyc } = require('../middlewares/upload');

// Optional auth middleware for search so public visitors can browse profiles, but any provided Authorization header is strictly verified
const optionalAuth = async (req, res, next) => {
  if (req.headers.authorization) {
    return protect(req, res, next);
  }
  next();
};

router.use(tenantResolver);

router.get('/search', optionalAuth, searchProfiles);
router.get('/shortlisted', protect, getShortlistedProfiles);
router.get('/blocked', protect, getBlockedProfiles);
router.put('/profile', protect, updateProfile);
router.post('/membership/create-order', protect, requireNonGracePeriod, createMembershipOrder);
router.post('/membership/verify-payment', protect, verifyMembershipPayment);
router.get('/membership/payments', protect, getMyPayments);
router.post('/membership/checkout', protect, checkoutMembership);
router.post('/upload-photo', protect, uploadPhoto.single('photo'), uploadProfilePhoto);
router.delete('/photos', protect, deleteProfilePhoto);
router.post('/upload-kyc', protect, uploadKyc.single('document'), uploadKycDocument);
router.post('/:id/shortlist', protect, toggleShortlist);
router.post('/:id/block', protect, toggleBlockUser);
router.post('/:id/report', protect, reportUser);
router.post('/:id/unlock-contact', protect, unlockContact);
router.get('/:id', optionalAuth, getProfileById);

module.exports = router;
