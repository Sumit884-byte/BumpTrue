// Lightweight local garment classifier. It uses silhouette and image features,
// not a remote model. Confidence is deliberately capped and the user can always
// override the result. Stretch and fabric cannot be verified from a photo.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function classifyGarment(features) {
  const shape = features?.shape;
  if (!shape || !(shape.areaRatio > 0.01)) {
    return {
      type: null,
      confidence: 0,
      source: 'local-heuristic',
      verified: false,
      note: 'The garment outline was not clear enough to classify. Choose its type.',
      alternatives: [],
    };
  }
  const { aspectRatio, bottomSplit = 0, topWidth = 0, midWidth = 0, bottomWidth = 0 } = shape;
  let type;
  let confidence;
  const alternatives = [];

  if (bottomSplit > 0.2) {
    // Two leg openings are visible. Under-bump vs over-bump depends on the
    // panel, which a flat product photo often hides, so confidence stays low.
    type = 'underBump';
    confidence = 0.58;
    alternatives.push({ type: 'overBump', confidence: 0.42 });
  } else if (aspectRatio >= 1.25 && bottomWidth >= topWidth * 0.85) {
    type = 'dress';
    confidence = clamp(0.55 + (aspectRatio - 1.25) * 0.15, 0.55, 0.75);
    alternatives.push({ type: 'top', confidence: 0.25 });
  } else {
    type = 'top';
    confidence = clamp(0.55 + (1.25 - aspectRatio) * 0.2, 0.5, 0.72);
    if (midWidth > topWidth * 1.35) alternatives.push({ type: 'dress', confidence: 0.3 });
  }

  return {
    type,
    confidence,
    source: 'local-heuristic',
    verified: false,
    note: type === 'underBump'
      ? 'Bottoms detected. Check whether the panel sits over or under the bump.'
      : 'Estimated from the product silhouette. Confirm the garment type before relying on the size plan.',
    alternatives,
  };
}

export function classifyStretch() {
  return {
    stretch: null,
    confidence: 0,
    source: 'image-estimate',
    note: 'Stretch and fabric composition cannot be verified from a product photo.',
  };
}

export function classificationLabel(classification) {
  if (!classification?.type) return 'Type not detected';
  const pct = Math.round((classification.confidence || 0) * 100);
  return `${classification.type} (${pct}% confidence, local estimate)`;
}