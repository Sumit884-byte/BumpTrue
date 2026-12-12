# Phase 3: advanced verification

Phase 3 adds side-profile verification, garment fidelity, local garment classification, fabric details, personal fit projections and some performance work. It runs in the browser and makes no extra Clothsy or other paid API calls.

## What changed, by file

| Feature | Files |
|---|---|
| Side-profile check and relative measure | `public/js/core/profile.js`, `public/js/vision.js` (`sideProfileOf`), `public/index.html`, `public/js/app.js` |
| Body verification (proportions, pose, confidence, unverifiable) | `public/js/core/verification.js` |
| Garment fidelity | `public/js/core/garment.js` |
| Local garment classification | `public/js/core/classify.js` |
| Fabric details and stretch handling | `public/js/core/fabric.js`, `public/js/core/sizes.js`, `public/js/core/timeline.js` |
| Personal growth projection | `public/js/core/personalization.js`, `public/js/core/sizes.js` |
| Ranking with garment fidelity | `public/js/core/rack.js` |
| Web Worker for garment analysis | `public/js/workers/garment-worker.js`, `public/js/vision.js` (`analyzeGarmentImage`) |
| Session counters now expire | `server/app.js` |
| Clothsy failure timers | `server/clothsy.js` |

## How each part decides

**Side profile.** The side photo goes through the same quality checks as the front photo, except the front-facing check is replaced by a side-on check. The bump protrusion is how far the bump's front edge sticks out beyond the chest line, divided by torso length. It is a ratio, not centimetres. One uncalibrated photo has no scale, so the app does not show centimetres.

**Body verification.** `verifyBody` starts from the existing front shape check and adds two proportion checks (shoulder-to-hip, torso-to-leg), a pose difference (largest change in six joint angles) and an optional side-profile result. Rules:

- A front-check failure stays a failure. A proportion or side-profile failure also gives `fail`.
- A pose change over 30 degrees turns a pass into a warning.
- Low confidence turns a pass (confidence under 35%) or a warning (under 25%) into `unverifiable`, which can never be a best pick. It never turns a failure into anything softer.
- Missing measurements give `unverifiable`, unless the front check had already failed.

**Garment fidelity.** The product photo and the try-on are each reduced to hue, saturation, brightness and shade histograms, an edge and gradient texture measure and a coarse 4x4 colour grid. The try-on region is cut from the person mask the shape check already made, with arms clipped out for dresses and tops. The verdict is separate from the body verdict:

- A recolour fails. A uniform brightness change does not.
- A wider or different outline is only a weak cue and never fails on its own.
- If the garment region is small or poorly separated, the result is `unverifiable`.
- Logos and text are compared only if OCR text is passed in. No OCR engine is bundled.

**Ranking.** Order is body verdict, then garment fidelity, then whether any size fits, then the chosen priority. `best` is never set on a body failure, an `unverifiable` result or a garment-fidelity failure.

**Personal growth.** With four or more weeks of saved measurements, the growth rate is a Theil-Sen slope with leave-one-out rejection of a single bad entry. The projection shows a range from the spread of the residuals. Saved measurements stay in `localStorage` only if you tick *Remember on this device*, and *End session* deletes them. Nothing is sent to the server.

## Clothsy credits

Phase 3 adds **no** Clothsy calls. A try-on still costs one credit, and a single-piece shape retry still costs one more. A failure caused only by the new proportion check does **not** trigger an automatic retry, so it cannot spend a credit silently. The side photo, garment analysis, classification and projections never leave the browser.

Side-view **renders** are disabled. Clothsy's public documentation does not describe side-profile support, so the status route reports `capabilities.sideProfileRender: false`. A test-only input lets you compare a side result you already have, which costs nothing.

## Measured performance

`npm run bench` on Node 26.15.0, synthetic 512 px images, no model, no network, no worker overhead:

| Step | Mean | p95 |
|---|---|---|
| Extract garment features (512 px, downscaled to 192 px) | 3.68 ms | 4.38 ms |
| Compare garment fidelity | 0.003 ms | 0.008 ms |
| Classify garment | 0.001 ms | 0.001 ms |
| Side profile from landmarks and mask | 0.025 ms | 0.055 ms |

These are not browser or phone timings. The MediaPipe pose model still dominates the cost of a shape check, and I have not measured it, memory use or mobile performance here.

## Tests

`npm test` runs 70 tests (44 existing, 26 new). Coverage of `public/js/core/*.js` from `node --experimental-test-coverage` on the pure-logic tests: 98.3% lines, 84.4% branches, 97.4% functions, with every file at 94% lines or higher. The server tests are not in that figure.

New tests cover side photo acceptance and rejection, relative protrusion, proportion and pose checks, the unverifiable state, colour and print changes, lighting and outline tolerance, mask-based garment regions, classification, stretch handling without double counting, profile normalisation, robust growth with an outlier, scenario ranges, ranking that never recommends a fidelity failure, expiry of session counters and the capability flag.

## What is not done, and why

- **No accuracy figures.** I have no ground-truth photos or measurements, so I have not measured error rates, false positives or false negatives for side-profile, proportion or garment checks. The thresholds are reasoned starting values, not calibrated ones. Use `/calibrate.html` with consented photos before trusting them.
- **Classification is a heuristic.** It uses silhouette only and is wrong on flat-lay shots with unusual cropping. It was not trained or evaluated. No ONNX Runtime, Transformers.js or other model was added, so there is no new licence to check.
- **No OCR.** Tesseract.js was not added. Text and logo comparison needs you to supply text.
- **Side renders blocked** by missing Clothsy documentation (above).
- **Not browser-tested.** I could not run a browser here. I checked that every JS file parses and every element id used by the code exists in `index.html` (`node scripts/check-ui.mjs`), but the UI flow has not been exercised end to end. Please try it with a real photo before merging.
- **Not covered by the tests:** the Web Worker path, DOM rendering and the MediaPipe adapters in `vision.js`.
- **Garment fidelity is weakest** on prints that match the background colour and on strongly folded or occluded garments, where it falls back to `unverifiable` or a warning.
- **Fit and growth numbers** are clothing-fit estimates from example chart data, not medical predictions.
