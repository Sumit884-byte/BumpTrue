// Nursing access and postpartum compatibility. Text and the shopper's own answers only:
// a flat product photo cannot show a concealed panel, and nothing here predicts anyone's body.
import { normalizeProfile } from './fabric.js';

const RULES = [
  { key: 'panel', re: /(feeding|nursing|breast\s?feeding)\s+(panel|layer|flap|opening|access)|hidden\s+(feeding|nursing)|concealed\s+(feeding|nursing)|double\s+layer/i },
  { key: 'zip', re: /(feeding|nursing)\s+zips?|(side|front|hidden|concealed|invisible)\s+zip|zip[-\s]?(front|up|down)|zipper/i },
  { key: 'buttons', re: /button[-\s]?(down|front|through|up)|front\s+button|front[-\s]?open|buttoned\s+placket/i },
  { key: 'wrap', re: /\b(wrap|cross[-\s]?over|surplice)\b/i },
  { key: 'pull-down', re: /pull[-\s]?(down|aside)|lift[-\s]?up|lift\s+&?\s*nurse/i },
];
// Words that say the garment itself is for nursing, including features named after it ("feeding zips").
const NURSING_WORDS = /(nursing|breast\s?feeding|feeding)[-\s](friendly|ready|wear|dress|top|kurti|kurta|gown)|(nursing|feeding)\s+(zips?|panel|layer|flap|opening)|hidden\s+(nursing|feeding)|concealed\s+(nursing|feeding)|\bfor\s+(nursing|breastfeeding)\b|nursing\s+access|feeding\s+(access|friendly)|\bnursing\b|\bbreastfeeding\b/i;

/**
 * Looks for documented nursing features in product text. Returns what it found and the evidence,
 * and marks the result as unconfirmed so the shopper can accept or correct it.
 */
export function detectNursingFeatures(text) {
  const s = String(text ?? '');
  const features = RULES.filter((r) => r.re.test(s)).map((r) => ({ key: r.key, evidence: (r.re.exec(s) || [''])[0].trim() }));
  const stated = NURSING_WORDS.test(s);
  let access = 'unknown';
  if (stated && features.length) access = 'yes';
  else if (stated) access = 'yes';
  else if (features.some((f) => ['panel', 'zip', 'buttons', 'wrap', 'pull-down'].includes(f.key))) access = 'maybe';
  return {
    access,
    features,
    source: 'product text',
    verified: false,
    note: access === 'yes' ? 'The product text mentions nursing or feeding. Check how the opening works.'
      : access === 'maybe' ? 'The product has a front opening (zip, buttons or wrap), but the text does not say it is made for nursing.'
        : 'Nothing in the text says whether this is nursing friendly.',
  };
}

/**
 * Postpartum usability from adjustability and the sizes the shopper says she may wear.
 * It never assumes how a body changes: `sizes` is her own list, and without one the size is unknown.
 */
export function postpartumCompatibility(item, { postpartumSizes = [] } = {}) {
  const p = normalizeProfile(item?.profile);
  const own = p.source === 'user' || p.source === 'product';
  const signals = [];
  if (own && p.adjustableWaistband) signals.push('adjustable waistband');
  if (own && p.wrap) signals.push('wrap design');
  if (own && p.maternityPanel === false) signals.push('no fixed maternity panel');
  if (own && p.stretch === 'high') signals.push('high stretch');
  if (/drawstring|elastic(ated)?\s+waist|tie[-\s]?(up|back|front)/i.test(`${item?.name ?? ''} ${item?.notes ?? ''} ${p.composition}`)) signals.push('elastic or tie waist');
  const want = postpartumSizes.map((s) => String(s).toLowerCase());
  const have = String(item?.size ?? '').toLowerCase();
  let sizeFit = 'unknown';
  if (want.length && have) sizeFit = want.includes(have) ? 'in your range' : 'outside your range';
  let level = 'unknown';
  if (signals.length >= 2 && sizeFit !== 'outside your range') level = 'likely';
  else if (signals.length >= 1 && sizeFit !== 'outside your range') level = 'possible';
  else if (sizeFit === 'in your range') level = 'possible';
  return {
    level,
    signals,
    sizeFit,
    note: level === 'unknown'
      ? 'Add fabric details or the sizes you may wear after birth to see this. We make no assumption about your body.'
      : `Based on ${signals.length ? signals.join(', ') : 'the size you chose'}${sizeFit === 'unknown' ? '' : ` and your size range (${sizeFit})`}. We make no assumption about your body after birth.`,
  };
}

/** Whether a piece suits a stage, from what is known. `confirmed` stages come from the shopper. */
export function suggestStages(item, { postpartumSizes = [] } = {}) {
  const stages = new Set(item?.stages?.length ? item.stages : ['pregnant']);
  const access = item?.nursingAccess ?? 'unknown';
  const pp = postpartumCompatibility(item, { postpartumSizes });
  const suggested = [];
  if (access === 'yes' && !stages.has('nursing')) suggested.push('nursing');
  if (pp.level === 'likely' && !stages.has('postpartum')) suggested.push('postpartum');
  return { stages: [...stages], suggested, postpartum: pp };
}

export function reuseAdvice(item, { postpartumSizes = [] } = {}) {
  const { stages, postpartum } = suggestStages(item, { postpartumSizes });
  const nursing = item?.nursingAccess === 'yes';
  if (nursing && postpartum.level === 'likely') return 'A long-term piece: it works now, while nursing, and probably after.';
  if (nursing) return 'Useful while nursing. Check it for after birth once you know what you need.';
  if (postpartum.level === 'likely') return 'Likely to stay useful after birth because it adjusts.';
  if (stages.length === 1 && stages[0] === 'pregnant') return 'Made for pregnancy. Consider swapping, selling or donating it afterwards.';
  return '';
}
