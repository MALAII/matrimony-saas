const getAgeFromDob = (dob) => {
  if (!dob) return null;
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const m = today.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) {
    age--;
  }
  return age;
};

const normalizeList = (arr) =>
  Array.isArray(arr)
    ? arr.map((item) => String(item || '').trim().toLowerCase()).filter(Boolean)
    : [];

/**
 * Compute compatibility score (0-100) and breakdown between viewer preferences and candidate profile
 */
const computeCompatibility = (viewer, candidate) => {
  if (!viewer || !candidate) return null;

  const prefs = viewer.preferences || {};
  const checks = [];

  // 1. Age Range (Weight: 20)
  const candAge = getAgeFromDob(candidate.personal?.dob);
  const minAge = Number(prefs.minAge) || 21;
  const maxAge = Number(prefs.maxAge) || 35;
  checks.push({
    key: 'age',
    label: `Age (${minAge}–${maxAge} yrs)`,
    weight: 20,
    matched: candAge !== null && candAge >= minAge && candAge <= maxAge
  });

  // 2. Height Range (Weight: 15)
  const candHeight = Number(candidate.personal?.heightCm) || 0;
  const minHeight = Number(prefs.minHeightCm) || 150;
  const maxHeight = Number(prefs.maxHeightCm) || 195;
  checks.push({
    key: 'height',
    label: `Height (${minHeight}–${maxHeight} cm)`,
    weight: 15,
    matched: candHeight >= minHeight && candHeight <= maxHeight
  });

  // 3. Religion (Weight: 20)
  const prefReligions = normalizeList(prefs.religions);
  const candReligion = String(candidate.religious?.religion || '').trim().toLowerCase();
  const viewerReligion = String(viewer.religious?.religion || '').trim().toLowerCase();
  const religionMatched = prefReligions.length
    ? prefReligions.includes(candReligion)
    : Boolean(candReligion && viewerReligion && candReligion === viewerReligion);
  checks.push({
    key: 'religion',
    label: 'Religion Match',
    weight: 20,
    matched: religionMatched
  });

  // 4. Caste / Community (Weight: 10)
  const prefCastes = normalizeList(prefs.castes);
  const candCaste = String(candidate.religious?.caste || '').trim().toLowerCase();
  const viewerCaste = String(viewer.religious?.caste || '').trim().toLowerCase();
  const casteMatched = prefCastes.length
    ? prefCastes.some((c) => candCaste.includes(c))
    : Boolean(candCaste && viewerCaste && candCaste === viewerCaste);
  checks.push({
    key: 'caste',
    label: 'Community / Caste',
    weight: 10,
    matched: casteMatched
  });

  // 5. Diet (Weight: 15)
  const prefDiets = normalizeList(prefs.diet);
  const candDiet = String(candidate.lifestyle?.diet || '').trim().toLowerCase();
  const viewerDiet = String(viewer.lifestyle?.diet || '').trim().toLowerCase();
  const dietMatched = prefDiets.length
    ? prefDiets.includes(candDiet)
    : Boolean(candDiet && viewerDiet && candDiet === viewerDiet);
  checks.push({
    key: 'diet',
    label: 'Lifestyle & Diet',
    weight: 15,
    matched: dietMatched
  });

  // 6. Location (Weight: 10)
  const prefLocations = normalizeList(prefs.locations);
  const candCity = String(candidate.location?.city || '').trim().toLowerCase();
  const candState = String(candidate.location?.state || '').trim().toLowerCase();
  const viewerCity = String(viewer.location?.city || '').trim().toLowerCase();
  const viewerState = String(viewer.location?.state || '').trim().toLowerCase();
  const locationMatched = prefLocations.length
    ? prefLocations.some((loc) => candCity.includes(loc) || candState.includes(loc))
    : Boolean((candCity && viewerCity && candCity === viewerCity) || (candState && viewerState && candState === viewerState));
  checks.push({
    key: 'location',
    label: 'City / State',
    weight: 10,
    matched: locationMatched
  });

  // 7. Annual Income / Career (Weight: 10)
  const minIncome = Number(prefs.minAnnualIncome) || 0;
  const candIncome = Number(candidate.professional?.annualIncome) || 0;
  const incomeMatched = minIncome > 0
    ? candIncome >= minIncome
    : Boolean(candidate.professional?.occupation || candidate.professional?.highestEducation);
  checks.push({
    key: 'income',
    label: minIncome > 0 ? `Income (₹${(minIncome / 100000).toFixed(1)}L+)` : 'Career & Education',
    weight: 10,
    matched: incomeMatched
  });

  const totalWeight = checks.reduce((sum, item) => sum + item.weight, 0);
  const earnedWeight = checks.reduce((sum, item) => sum + (item.matched ? item.weight : 0), 0);
  const score = Math.round((earnedWeight / totalWeight) * 100);

  return {
    score,
    breakdown: checks.map(({ key, label, matched }) => ({ key, label, matched }))
  };
};

module.exports = {
  computeCompatibility
};
