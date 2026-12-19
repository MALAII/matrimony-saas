/**
 * Apply member photo and contact privacy controls consistently across endpoints.
 */
const applyProfilePrivacy = (profileObj, { viewer = null, connection = null, isUnlocked = false, maskContact = false } = {}) => {
  const result = { ...profileObj };
  const isSelf = Boolean(viewer && String(viewer._id) === String(result._id));
  const isAccepted = connection?.status === 'accepted';

  const photoVis = result.privacy?.photoVisibility || 'public';
  const canViewPhotos = photoVis === 'public' || isSelf || isAccepted || isUnlocked;

  result.hiddenPhotoCount = Array.isArray(result.photos) ? result.photos.length : 0;
  result.photoPrivacyMode = photoVis;
  result.isPhotoLocked = !canViewPhotos;

  if (!canViewPhotos) {
    result.photos = [];
  }

  if (maskContact) {
    const phoneVis = result.privacy?.phoneVisibility || 'premium_only';
    const canViewPhone =
      isSelf ||
      isAccepted ||
      isUnlocked ||
      (phoneVis === 'all_members' && Boolean(viewer));

    result.isAcceptedOnlyContact = phoneVis === 'accepted_interests_only' && !canViewPhone;

    if (!canViewPhone) {
      result.phone = result.phone
        ? `${result.phone.slice(0, 3)}XXXXXX${result.phone.slice(-2)}`
        : 'Locked (Upgrade to View)';
      result.email = result.email ? `${result.email.slice(0, 2)}***@***.com` : 'Locked';
      result.isContactLocked = true;
    } else {
      result.isContactLocked = false;
    }
  }

  return result;
};

module.exports = {
  applyProfilePrivacy
};
