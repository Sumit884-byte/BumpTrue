// Optional: read a size-chart screenshot in the browser with Tesseract.js (Apache-2.0).
// The script is loaded only when the shopper asks, from a pinned version with an integrity hash, so a
// changed file would be refused. The picture is read on this device and is never uploaded. The OCR
// engine fetches its own English language data on first use. Not used unless the shopper presses the button.

export const TESSERACT_SRC = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';
export const TESSERACT_SRI = 'sha384-2BQ3U3OdKOb0Uczxqr41I9UvZkzr4V9Hv8uSzMMZAlmhsFClvdZX5wi5fDCzG+tM';

let loading = null;

export function loadTesseract() {
  if (globalThis.Tesseract) return Promise.resolve(globalThis.Tesseract);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = TESSERACT_SRC;
      s.integrity = TESSERACT_SRI;
      s.crossOrigin = 'anonymous';
      s.referrerPolicy = 'no-referrer';
      s.onload = () => (globalThis.Tesseract ? resolve(globalThis.Tesseract) : reject(new Error('The reader did not start.')));
      s.onerror = () => reject(new Error('Could not load the screenshot reader. You can paste the table text instead.'));
      document.head.append(s);
    });
    loading.catch(() => { loading = null; });
  }
  return loading;
}

/** Returns the text found in an image file, canvas or blob. */
export async function readTableText(image) {
  const T = await loadTesseract();
  const { data } = await T.recognize(image, 'eng');
  return String(data?.text ?? '');
}
