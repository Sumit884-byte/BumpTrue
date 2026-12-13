// Garment/fabric intelligence. Image classification may suggest a category,
// but fabric, comfort, nursing access and pressure are only stated when the
// shopper or a product specification supplies them.

const STRETCH_TO_KEY = { low: 'none', medium: 'some', high: 'high' };
const LENGTHS = ['mini', 'knee', 'midi', 'maxi'];
const NURSING = ['none', 'buttons', 'zip', 'panel', 'wrap', 'unknown'];

export function normalizeProfile(profile = {}) {
  const p = profile && typeof profile === 'object' ? profile : {};
  return {
    source: ['user', 'product', 'image-estimate', 'unknown'].includes(p.source) ? p.source : 'unknown',
    verified: !!p.verified,
    stretch: ['low', 'medium', 'high'].includes(p.stretch) ? p.stretch : 'unknown',
    // null and '' mean "not given". Number() turns both into 0, which would cancel the chart's allowance.
    stretchAllowanceCm: p.stretchAllowanceCm != null && p.stretchAllowanceCm !== '' && Number(p.stretchAllowanceCm) >= 0
      ? Number(p.stretchAllowanceCm) : null,
    length: LENGTHS.includes(p.length) ? p.length : 'unknown',
    fabricWeight: ['light', 'medium', 'heavy'].includes(p.fabricWeight) ? p.fabricWeight : 'unknown',
    composition: typeof p.composition === 'string' ? p.composition.trim().slice(0, 160) : '',
    adjustableWaistband: p.adjustableWaistband === true ? true : p.adjustableWaistband === false ? false : null,
    maternityPanel: p.maternityPanel === true ? true : p.maternityPanel === false ? false : null,
    wrap: p.wrap === true ? true : p.wrap === false ? false : null,
    breathability: ['low', 'medium', 'high'].includes(p.breathability) ? p.breathability : 'unknown',
    nursingAccess: NURSING.includes(p.nursingAccess) ? p.nursingAccess : 'unknown',
    season: Array.isArray(p.season) ? p.season.filter((s) => typeof s === 'string').slice(0, 4) : [],
  };
}

// Never add a profile allowance on top of the chart allowance: that would
// count the same stretch twice. An explicit product-spec value wins.
export function effectiveStretch(profile, fallbackStretch, chart) {
  const p = normalizeProfile(profile);
  if (p.stretchAllowanceCm != null) {
    return { cm: p.stretchAllowanceCm, source: p.source === 'product' ? 'product specification' : 'user measurement' };
  }
  const key = STRETCH_TO_KEY[p.stretch] || (chart.stretchAllowance?.[fallbackStretch] != null ? fallbackStretch : 'none');
  return { cm: chart.stretchAllowance?.[key] ?? 0, source: p.stretch !== 'unknown' ? 'profile' : 'chart' };
}

function elastanePercent(composition) {
  const match = /(\d+(?:\.\d+)?)\s*%\s*(?:elastane|spandex|lycra)/i.exec(composition)
    || /(?:elastane|spandex|lycra)\s*(\d+(?:\.\d+)?)\s*%/i.exec(composition);
  return match ? Number(match[1]) : null;
}

export function analyzeFabric(profile, { roomCm = null, garmentType = 'dress', stage = 'pregnant' } = {}) {
  const p = normalizeProfile(profile);
  const trusted = p.source === 'user' || p.source === 'product';
  const hasDetails = p.stretch !== 'unknown' || p.stretchAllowanceCm != null || p.length !== 'unknown'
    || p.fabricWeight !== 'unknown' || !!p.composition || p.adjustableWaistband != null
    || p.maternityPanel != null || p.wrap != null || p.nursingAccess !== 'unknown'
    || p.breathability !== 'unknown';
  const known = trusted && hasDetails;
  const notes = [];
  if (!known) {
    notes.push('Fabric, comfort and breathability cannot be verified from a product photo. Add the product details to use them.');
  }
  const elastane = elastanePercent(p.composition);
  let elasticity = 'unknown';
  if (known && (p.stretch !== 'unknown' || elastane != null)) {
    elasticity = p.stretch === 'high' || (elastane != null && elastane >= 8) ? 'high'
      : p.stretch === 'medium' || (elastane != null && elastane >= 3) ? 'medium' : 'low';
  }
  let fitPressure = null;
  if (known && roomCm != null && Number.isFinite(roomCm)) {
    fitPressure = roomCm < 0 ? 'high' : roomCm < 2 ? 'medium' : 'low';
  }
  let breathability = 'unknown';
  if (known) {
    if (p.breathability !== 'unknown') breathability = p.breathability;
    else if (p.fabricWeight === 'light') breathability = 'medium';
  }
  const nursingAccess = p.nursingAccess !== 'unknown' ? p.nursingAccess : 'unknown';
  const postpartum = known && (p.adjustableWaistband || p.wrap || p.maternityPanel || elasticity === 'high')
    ? 'adaptable'
    : known ? 'not indicated' : 'unknown';
  if (p.length === 'mini' || p.length === 'knee') {
    notes.push('A shorter hem can ride up as the bump grows; check the length at your due-date size.');
  }
  if (garmentType === 'underBump' && trusted && p.maternityPanel) {
    notes.push('This is listed as under-bump, so confirm the panel really sits below the bump.');
  }
  if (stage === 'nursing' && nursingAccess === 'unknown') {
    notes.push('Nursing access is not documented for this garment.');
  }
  return {
    known,
    source: p.source,
    verified: p.verified,
    elasticity,
    fitPressure,
    breathability,
    nursingAccess,
    postpartum,
    length: p.length,
    notes,
    confidence: known ? (p.verified ? 0.9 : 0.65) : 0.2,
  };
}

export function fabricLabel(analysis) {
  if (!analysis?.known) return 'Fabric not verified';
  const bits = [];
  if (analysis.elasticity !== 'unknown') bits.push(`${analysis.elasticity} stretch`);
  if (analysis.fitPressure) bits.push(`${analysis.fitPressure} estimated fit pressure`);
  if (analysis.nursingAccess !== 'unknown') bits.push(`nursing: ${analysis.nursingAccess}`);
  return bits.join(' · ') || 'Fabric details supplied';
}

export { STRETCH_TO_KEY };