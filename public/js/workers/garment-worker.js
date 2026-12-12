// Worker for local garment feature extraction and classification.
import { extractGarmentFeatures, garmentMaskFromPerson } from '../core/garment.js';
import { classifyGarment, classifyStretch } from '../core/classify.js';

self.onmessage = (event) => {
  const { id, imageData, personMask = null, landmarks = null, type = 'dress' } = event.data;
  try {
    const mask = personMask ? garmentMaskFromPerson(imageData, personMask, landmarks, type) : null;
    const features = extractGarmentFeatures(imageData, { mask });
    self.postMessage({
      id,
      features,
      classification: classifyGarment(features),
      stretch: classifyStretch(features),
    });
  } catch (err) {
    self.postMessage({ id, error: err.message || 'Garment analysis failed.' });
  }
};