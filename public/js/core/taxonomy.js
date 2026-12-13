// What kinds of garment the wardrobe knows, and the rules the outfit and capsule planners share.
// These are editable starting points for suggestions, not fashion law.

export const STAGES = ['pregnant', 'nursing', 'postpartum'];
export const OCCASIONS = ['casual', 'office', 'festive', 'photoshoot', 'travel', 'hospital', 'home'];
export const SLOTS = ['top', 'bottom', 'onePiece', 'outer', 'accessory'];

// warmth: 1 light, 2 medium, 3 warm. formality: 1 relaxed, 3 dressy.
// planner: which size-planner garment type the piece is measured as.
export const CATEGORIES = {
  dress: { label: 'Dress', slot: 'onePiece', planner: 'dress', warmth: 2, formality: 2, occasions: ['casual', 'office', 'travel', 'photoshoot'] },
  maxiDress: { label: 'Maxi dress', slot: 'onePiece', planner: 'dress', warmth: 2, formality: 2, occasions: ['casual', 'travel', 'photoshoot', 'festive'] },
  top: { label: 'Top', slot: 'top', planner: 'top', warmth: 1, formality: 2, occasions: ['casual', 'office', 'travel'] },
  nursingTop: { label: 'Nursing top', slot: 'top', planner: 'top', warmth: 1, formality: 2, occasions: ['casual', 'office', 'travel', 'home'], nursingDefault: 'yes' },
  kurti: { label: 'Kurti / kurta', slot: 'top', planner: 'top', warmth: 1, formality: 2, ethnic: true, occasions: ['casual', 'office', 'festive', 'travel'] },
  salwarSuit: { label: 'Salwar suit', slot: 'onePiece', planner: 'top', warmth: 1, formality: 3, ethnic: true, occasions: ['festive', 'office', 'casual'] },
  anarkali: { label: 'Anarkali / long ethnic dress', slot: 'onePiece', planner: 'dress', warmth: 1, formality: 3, ethnic: true, occasions: ['festive', 'photoshoot'] },
  saree: { label: 'Saree', slot: 'onePiece', planner: 'dress', warmth: 1, formality: 3, ethnic: true, occasions: ['festive', 'photoshoot', 'office'] },
  palazzo: { label: 'Palazzo', slot: 'bottom', planner: 'underBump', warmth: 1, formality: 2, ethnicOk: true, occasions: ['casual', 'office', 'festive', 'travel'] },
  leggings: { label: 'Leggings', slot: 'bottom', planner: 'overBump', warmth: 1, formality: 1, ethnicOk: true, occasions: ['casual', 'travel', 'home', 'office'] },
  jeans: { label: 'Jeans or trousers', slot: 'bottom', planner: 'overBump', warmth: 2, formality: 2, ethnicOk: true, occasions: ['casual', 'office', 'travel'] },
  skirt: { label: 'Skirt', slot: 'bottom', planner: 'overBump', warmth: 1, formality: 2, occasions: ['casual', 'office', 'photoshoot'] },
  cardigan: { label: 'Cardigan or shrug', slot: 'outer', planner: 'top', warmth: 2, formality: 2, occasions: ['casual', 'office', 'travel'] },
  jacket: { label: 'Jacket', slot: 'outer', planner: 'top', warmth: 3, formality: 2, occasions: ['casual', 'travel', 'office'] },
  dupatta: { label: 'Dupatta or stole', slot: 'accessory', planner: 'top', warmth: 1, formality: 3, ethnic: true, occasions: ['festive', 'photoshoot', 'office'] },
  nightwear: { label: 'Nightwear', slot: 'onePiece', planner: 'dress', warmth: 1, formality: 1, occasions: ['home', 'hospital'] },
  hospitalGown: { label: 'Hospital or delivery gown', slot: 'onePiece', planner: 'dress', warmth: 1, formality: 1, occasions: ['hospital'] },
};

export const categoryKeys = () => Object.keys(CATEGORIES);
export const categoryOf = (key) => CATEGORIES[key] || null;
export const slotOf = (key) => CATEGORIES[key]?.slot || null;

// A kurti or kurta goes with ethnic-friendly bottoms; western tops go with any bottom.
export function canPair(top, bottom) {
  const t = CATEGORIES[top];
  const b = CATEGORIES[bottom];
  if (!t || !b || t.slot !== 'top' || b.slot !== 'bottom') return false;
  return t.ethnic ? !!b.ethnicOk : true;
}

// Starting counts of pieces per slot for each stage. Shoppers can change every number.
export const DEFAULT_NEEDS = {
  pregnant: { top: 4, bottom: 3, onePiece: 2, outer: 1 },
  nursing: { top: 4, bottom: 3, onePiece: 2, outer: 1 },
  postpartum: { top: 4, bottom: 3, onePiece: 2, outer: 1 },
};

// Temperature to a band the outfit rules understand.
export function warmthBand(tempC) {
  if (!Number.isFinite(tempC)) return 'mild';
  if (tempC >= 28) return 'hot';
  if (tempC < 18) return 'cool';
  return 'mild';
}

// Product titles and categories rarely use our names, so match common words (English and Indian
// retail terms). The first matching rule wins, and the shopper can always change the result.
const CATEGORY_WORDS = [
  ['nursingTop', /(nursing|feeding|breast\s?feeding)\s+(top|tee|t-?shirt|shirt|blouse|tunic)/i],
  ['hospitalGown', /(hospital|delivery|labou?r|maternity)\s+gown|birthing\s+gown/i],
  ['nightwear', /night\s?(wear|suit|dress|gown)|pyjama|pajama|lounge\s?wear|sleep\s?wear/i],
  ['salwarSuit', /salwar|shalwar|churidar|patiala|kameez|sharara|co-?ord set.*(ethnic|kurta)|suit set/i],
  ['anarkali', /anarkali|gown.*(ethnic|festive)|ethnic gown/i],
  ['saree', /\b(saree|sari|lehenga)\b/i],
  ['dupatta', /dupatta|stole|chunni|shawl/i],
  ['kurti', /kurti|kurta|tunic.*(ethnic|indian)/i],
  ['palazzo', /palazzo|pallazo|culottes|flared pants?/i],
  ['leggings', /legging|jegging|tights|treggings/i],
  // "denim" alone is a fabric, so a denim jacket or dress is not jeans.
  ['jeans', /jeans|denim\s+(pants?|trousers?)|\btrousers?\b|\bpants?\b|chinos|joggers?/i],
  ['skirt', /skirt|skort/i],
  ['cardigan', /cardigan|shrug|sweater|jumper|pullover|hoodie|sweatshirt/i],
  ['jacket', /jacket|coat|blazer|puffer|parka|gilet/i],
  ['maxiDress', /maxi\s*(dress|gown)|long\s+dress/i],
  ['dress', /dress|gown|jumpsuit|romper|playsuit|kaftan|caftan/i],
  ['top', /\b(top|tee|t-?shirt|shirt|blouse|tank|cami|camisole|polo|tunic|bodysuit)\b/i],
];

export function guessCategory(...texts) {
  const text = texts.filter(Boolean).join(' ');
  for (const [key, re] of CATEGORY_WORDS) if (re.test(text)) return { category: key, guessed: true };
  return { category: 'top', guessed: false };
}

// Rough colour names for the labels in the UI.
export const COLOUR_NAMES = ['black', 'white', 'grey', 'beige', 'brown', 'navy', 'red', 'maroon', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];
