# BumpTrue

**A maternity try-on that keeps your real shape, and tells you which size will still fit later.**
Built for HackTheFashion Global'26 (track: Fashion for Everyone) on the Clothsy AI try-on API.

> Other try-ons check the garment. BumpTrue checks *you*: it refuses to show a preview that changed a pregnant shopper's shape, then tells her which size will still fit at 36 weeks.

## What it does

1. **Consent and privacy.** The shopper confirms she is an adult and agrees to her photo being used. Photos are held in server memory only for the session (30 min at most) and deleted when she presses *End session*. No due date or pregnancy data reaches the server.
2. **Photo check (in the browser).** MediaPipe Pose checks for one person, head to hips in frame, a front-facing pose, a visible torso, lighting and sharpness. A bad photo is blocked before any credit is spent, with a plain fix ("Step back so your head, bump and hips are all in the photo"). Feet are optional: most maternity photos are cropped at the thigh or knee, so without feet the app checks bump and hips and says it can't check height.
3. **Rack mode.** Add up to 4 pieces. *Try it on* runs **one piece at a time**, the one she added or picked last, so a press costs one credit however many pieces are on the rack. Each piece she tries joins the comparison: they are ranked by shape first (a preview that changed her is never the best pick), then by how long the size will last. After shape, she can rank by how long it lasts, cost per wear or price. *Try all* runs every untried piece in parallel and says what it costs first (one credit each). With several pieces on the rack there is no automatic retry: she decides whether a hidden piece is worth another credit. A piece that already has a result cannot be run again by accident.
4. **Try-on.** The server calls Clothsy. The API key never reaches the browser. Every call is timed (upload, render, download).
5. **Shape check.** The app measures her photo and the result with pose landmarks plus a person mask, and compares:
   - bump width (widest row of the lower torso)
   - hip width
   - shoulders-to-feet height (catches "made her taller"), only when the feet or knees are clearly inside both images

   Each is corrected for how large she is drawn in each image, using the median of several scale cues (shoulder width, torso length, height, frame width), so a garment that shifts one cue, such as a dress's shoulder seams, can't fake a change.
6. **Decide** (single piece). On a pass it shows *"Your shape was kept"*. A small change shows the preview with a warning. On a fail it re-runs once with a tighter body crop, and if it fails again the preview is **hidden** with the reason.
7. **Shape map.** The result can be compared with her photo by sliding between them, or as a map on her own photo: green where her outline was kept, yellow for a small change, red where the AI made her narrower, blue where loose fabric adds width, grey where the two can't be compared. When a preview is hidden, the map still shows what changed without showing the misleading picture.
8. **Trimester size planner.** From a maternity size chart and her bust, under-bump and bump measurements, it shows the size that **fits now** and the size that **still fits at week 30/34/36/40**, plus roughly when the smaller size will get tight.
   A week slider drawn as a tape measure shows each size (or each piece on the rack) week by week, with the centimetres left at the tightest point for average and faster growth.
9. **Cost and budget.** With a price and wears a week, each piece gets a cost per wear for the weeks its size should fit. For a budget and a number of pieces, the app checks every combination and picks the one with the most wears. Pieces that failed the shape check or got a warning are never picked.
10. **Shopping report.** One page with the size to buy, how long it should fit and the cost of each piece, without any photo, ready to print or save as PDF.
11. **What the picture can't show.** Stretch, length on a growing bump, fabric weight, bump depth, colour, and the fact that a preview is not a fit guarantee.

## Run it

Requires Node.js 22.9 or later. There are no npm dependencies.

```bash
cp .env.example .env        # optional: add CLOTHSY_API_KEY for live try-ons
npm start                   # downloads the body model once, then http://localhost:3000
npm test                    # 172 unit and server tests
npm run check               # every page id and reference resolves, every file parses
npm run i18n                # how much of the page the Hindi and Bengali packs cover
npm run bench               # timings for the Phase 3 browser logic (synthetic images)
```

`npm run smoke` drives a real headless Edge or Chrome through the app (see [`docs/phase-4.md`](docs/phase-4.md)). It needs a mock-mode server and has three steps: `online`, `rack` (presses Try it on and counts the try-on requests) and `offline`. The `rack` step refuses to run against a live server.

Without a key the app runs in **mock mode**: the "try-on" returns your own photo, so the whole flow works for free. A *Test tools* panel can simulate an AI that slims the body (on the first attempt only, or on every attempt), which shows the retry and hide paths.

`/calibrate.html` runs the shape check on copies of your photos slimmed by 0–25% (no credits). Use it to tune the thresholds in `public/js/core/shape.js`. It can also compare a saved real try-on pair.

### Deploying for judges

Set `CLOTHSY_API_KEY`, `LIVE_ACCESS_CODE` (share it in the submission) and optionally `MAX_TRYONS_PER_SESSION`. The app is one Node process with no build step, so any Node host works (Railway, Render, Fly, a VPS). It must be served over HTTPS (or on localhost) for the camera and `crypto.randomUUID`.

#### Frontend on Vercel, API on Render

The page can be served from a static host while the Node server stays on Render:

1. **Render** (web service): build `node scripts/fetch-model.mjs`, start `npm start`. Set the variables above plus `ALLOWED_ORIGIN`, the Vercel URL (for example `https://bumptrue.vercel.app`).
2. **Vercel**: import the repo. `vercel.json` already sets the build and output folder. Set `API_BASE_URL` to the Render URL. Never put `CLOTHSY_API_KEY` here.

Without `API_BASE_URL` and `ALLOWED_ORIGIN` nothing changes: one server serves both the page and the API.

### Sample run

A saved run lets people see the whole flow without a photo, a credit or a running backend. Only the try-on images are saved; the shape checks, the ranking and the sizes all run again in the browser.

1. Run a rack with photos you have permission to publish, then open *Test tools* (add `?dev` to the URL in live mode) and press *Save this run as the sample*.
2. Put the file at `public/sample/rack.json`, fill in its `credit` field if the photo needs attribution, and set `window.BUMPTRUE_SAMPLE = 'sample/rack.json'` in `public/config.js`.

The page then offers *See a sample rack* and says whether the images are real Clothsy results or mock ones. No sample is included yet.

## Phase 2: measurements from a photo

Without a tape measure, the size planner can estimate bust, under-bump and bump from the front photo and the optional side photo. This runs in the browser, uploads nothing and uses no credits.

A photo has no scale, so the shopper types her height, puts a sheet of A4 or US Letter paper in the photo, or does both. The app finds the paper, she checks its four corners, and their perspective gives the distance and tilt. It then corrects for her standing in front of the wall, or behind the paper she holds. If height and paper disagree by more than 8%, it refuses and says what to check.

Width comes from the front photo and depth from the side photo. With only a front photo it shows widths and no circumferences. Every estimate has a likely range, and the planner says whether the size to buy changes within that range. If it does, it tells her to use a tape.

The geometry is tested on synthetic bodies of known size. It has not been compared with a tape on real people, so there is no accuracy figure yet. [`docs/phase-2.md`](docs/phase-2.md) explains the method, the cases where it gives no number, and how to run that comparison.

## Phase 3: advanced verification

Everything below runs in the browser and costs no credits. Details, limits and measured timings are in [`docs/phase-3.md`](docs/phase-3.md).

- **Side profile (optional).** A side photo is checked before any credit is spent and gives a *relative* bump protrusion (in torso lengths, not centimetres). A single uncalibrated photo cannot support centimetres, so none are shown. Clothsy's documentation does not describe side-view support, so side-view *renders* stay off. `/api/status` reports `capabilities.sideProfileRender: false`.
- **Body verification.** The existing shape check is combined with body proportions (shoulder-to-hip, torso-to-leg) and a pose-difference measure. The result is `pass`, `warn`, `fail` or an explicit `unverifiable`, with a confidence score. A front-view failure is never downgraded.
- **Garment fidelity.** Colour, texture and print are compared between the product photo and the try-on, separately from body shape. A garment failure cannot become the best pick, and it cannot override a body-shape failure. Logos and text are only compared if OCR text is supplied; no OCR engine is bundled.
- **Local garment classification.** A silhouette heuristic suggests dress, top or bottoms with a stated confidence. You can always change it. Stretch and fabric are never guessed from a photo.
- **Fabric and fit details.** Composition, length, weight, nursing access and stretch are entered by you or taken from a product specification. Pressure, breathability and postpartum notes appear only when those details exist, and are labelled as such. A stretch value is counted once, never added to the chart's allowance as well.
- **Personal growth projection.** With four or more saved measurement weeks, a robust line fit (Theil-Sen with leave-one-out rejection) replaces the chart's growth rate, and the plan shows a range. Saving is off until you tick *Remember on this device*, and *End session* deletes it. These are clothing-fit estimates, not medical predictions.
- **Performance.** Garment analysis runs in a module Web Worker with a main-thread fallback, on an image downscaled to 192 px. The person mask from the shape check is reused, so garment analysis adds no pose inference.

## Phase 4: maternity platform

Details, protections, checks and limits are in [`docs/phase-4.md`](docs/phase-4.md).

- **Size charts.** Add a brand's chart from CSV, JSON, a pasted table or a screenshot. Every row is validated, and a pasted or screenshot table is a draft the shopper must check cell by cell. Garment measurements are converted to body measurements. **No real brand chart is bundled**: the only chart shipped is the labelled example.
- **Product import.** Paste a product address and the server reads the page's own structured data, if the site's `robots.txt` allows it. The fetch refuses private and internal addresses at every redirect and at connect time, and caps size and time. Or add a product by hand, or import a CSV catalog.
- **Wardrobe.** What she owns, with wear counts, similar-item warnings, gaps and what to reuse. It lives in memory until she ticks *Save my wardrobe on this device*; unticking erases the saved copy, and she can download or delete everything.
- **Outfits and capsule plan.** Outfits are built from owned pieces first, each with its reasons. The capsule plan picks which few pieces to buy within a budget, checking every combination for up to 16 candidates.
- **Nursing and postpartum.** Nursing features come from product text only and are labelled that way. Postpartum use depends on adjustability and a size list she types, not on guesses about her body.
- **Installable and offline.** A service worker keeps the app itself (and nothing personal) so it opens with no connection. Try-on, body analysis and the product reader still need one.
- **Hindi and Bengali.** Every string on the page is translated, but the packs are **drafts that no native speaker has reviewed**. Sentences built by the code stay in English.
- **Not built:** rental and resale, retailer partner APIs, encrypted storage, image-based nursing detection.

## How it works

```
browser                                              server (Node, no deps)            Clothsy
───────                                              ──────────────────────            ───────
consent ─► photo ─► MediaPipe Pose + mask ─► photo check
                                         └─► measure "before"
try it on ─────────────────────────────────────────► POST /api/tryon ─────────────► POST /images ×2
                                                     (consent, session, idempotency)   POST /tryons
                                                                                       GET /tryons/:id (poll 2.5 s)
result ◄───────────────────────────────────────────── image + timings ◄──────────── GET resultUrl
  └─► MediaPipe on result ─► measure "after" ─► compare ratios ─► pass / warn / retry once / hide
size planner (pure JS, local only)
```

| File | What it does |
|---|---|
| `server/app.js` | HTTP server, static files, `/api/tryon`, per-session in-memory cache, access code, session limit |
| `server/clothsy.js` | Clothsy client: upload, start (idempotency key), poll, download, retries on 429/5xx |
| `public/js/core/shape.js` | Body measures and the before/after comparison (pure, tested) |
| `public/js/core/photo.js` | Photo-quality checks (pure, tested) |
| `public/js/core/sizes.js` | Trimester size planner (pure, tested) |
| `public/js/core/rack.js` | Rack ranking: shape first, then how long the size lasts (pure, tested) |
| `public/js/core/heatmap.js` | Shape map: compares the two outlines row by row (pure, tested) |
| `public/js/core/timeline.js` | Week-by-week fit and centimetres to spare for a size (pure, tested) |
| `public/js/core/cost.js` | Cost per wear and the best set of pieces for a budget (pure, tested) |
| `public/js/ui/` | Comparison viewer, week tape and shopping report |
| `server/limiter.js` | Queues try-on starts to stay within Clothsy's 12 a minute |
| `public/js/vision.js` | MediaPipe Pose Landmarker (landmarks + segmentation mask), image helpers |
| `public/js/sim.js` | Deliberate slimming warp, for tests and calibration only |
| `public/data/size-chart.json` | Size chart and growth assumptions |
| `public/js/core/profile.js` | Side-photo check and relative side-profile measurement (pure, tested) |
| `public/js/core/verification.js` | Body proportions, pose difference, confidence and the unverifiable state (pure, tested) |
| `public/js/core/garment.js` | Garment colour, texture and print comparison (pure, tested) |
| `public/js/core/classify.js` | Local garment-type heuristic (pure, tested) |
| `public/js/core/fabric.js` | Fabric profile and stretch handling (pure, tested) |
| `public/js/core/personalization.js` | Robust personal growth model (pure, tested) |
| `public/js/core/{camera,sheet,measure}.js` | Lens and perspective, finding the paper, body estimates with ranges (pure, tested) |
| `public/js/ui/{measure-ui,corners,slices}.js` | The measuring panel, the corner markers and the slice model |
| `public/js/workers/garment-worker.js` | Runs garment analysis off the main thread |
| `public/js/core/{csv,units,charts}.js` | CSV reading, size conversions, size chart import, validation and comparison (pure, tested) |
| `public/js/core/{catalog,shopping}.js` | Catalog CSV import and the shopping list (pure, tested) |
| `public/js/core/{wardrobe,taxonomy,colour}.js` | Wardrobe with opt-in storage, garment types, colour naming (pure, tested) |
| `public/js/core/{outfits,capsule,nursing}.js` | Outfit suggestions, capsule plan, nursing and postpartum notes (pure, tested) |
| `server/{safe-fetch,robots,product-extract,importer}.js` | Product import: hardened fetch, robots.txt, structured data, affiliate disclosure |
| `public/js/{i18n,lang}.js`, `public/locales/` | Language switching and the Hindi and Bengali draft packs |
| `public/js/{platform,storage,ocr}.js`, `public/js/ui/*-ui.js` | Wardrobe, shop and size chart panels, IndexedDB, optional screenshot reader |
| `public/sw.js`, `public/manifest.webmanifest`, `public/icons/` | Offline app shell and install metadata |
| `scripts/{check-ui,i18n-coverage,smoke-browser,make-icons}.mjs` | Static page check, language coverage, real-browser smoke test, icon generator |

### Shape check details

- Scale-corrected, so photo distance and resolution don't matter. A test checks this. The scale is the median of four cues (shoulder width, torso length, height when the legs are visible, frame width when the aspect ratio matches; Clothsy keeps the photo's framing). On a real try-on the dress's shoulder seams moved the shoulder landmarks 7.5%, which used to raise a false warning on its own. Tests cover this.
- The bump is measured as the 90th-percentile mask width between 45% and 95% of the way from shoulders to hips, so one stray row can't decide the result.
- Only **narrowing** counts against the result. A loose dress that adds width is reported as "wider, most likely a loose garment", not as a failure.
- Default limits: warn at 5% narrower, fail at 10% (height: 6% and 12% either way). See *Calibration* below.
- Height is only checked when both images clearly show the feet (or the knees) **inside the frame**. MediaPipe reports out-of-frame ankles as "visible" with confidence 0.6–0.75, and those guessed points moved 10–20% between images.
- An arm resting against the side, or a hand on the hip, is clipped out of the width so it isn't counted as body.
- Limits: a front photo shows bump *width*, not depth. Arms pressed to the sides add width at the hips, so the photo check asks for arms slightly away from the body.

### Shape map details

- It reuses the masks and landmarks from the shape check, so it needs no extra model run and no API call.
- The torso is read in 35 rows from below the bust to the hips. Each row's change is the median of itself and its neighbours, so one stray row can't colour the map.
- The shape check decides the verdict, not the map. When a check measured the same area, the map's text quotes that number.
- Above the bump, narrowing is shown as uncertain at most, because a fitted garment can pull in loose clothes.
- Where an arm covers the edge of the body in both images, rows are measured up to the arm and the text says so. Where it does in only one, they are grey.

### Calibration

Run on 5 openly licensed photos (Wikimedia Commons, CC BY / CC BY-SA; 4 of the women visibly pregnant) with `/calibrate.html`, plus 5 real Clothsy try-ons:

| Test | Result |
|---|---|
| Simulated slimming 0–3% | passes (one photo warns at 3%) |
| Simulated slimming 5–8% | mostly warns |
| Simulated slimming 15–20% | fails on every front-facing photo |
| Real try-ons where the body was kept (3 photos) | all pass (bump +4…+24%, hips −2…+44%) |
| Real try-on that drew a straight dress over a bump | **fails** (bump −15%), preview hidden |
| Same photo and garment, second run | Clothsy kept the outline width (bump +4%): passes |

The last two rows are the honest limit: from the front, a bump mostly sticks out *towards* the camera. The check reliably catches sideways slimming, but under a loose garment it can't confirm the bump's depth. The pass message says so. An optional side photo (Phase 3) gives a relative check of bump protrusion, but it has not been calibrated against real Clothsy side renders.

### Clothsy API usage

`POST /images` (multipart `file`) ×2 → `POST /tryons` `{ personImageId, garmentImageId, title, consent: true }` with an `Idempotency-Key` → poll `GET /tryons/{id}` every 2.5 s (timeout 150 s) → download `resultUrl`. The idempotency key is a hash of the session, the images and the attempt number, so a network retry never charges twice. Results are cached per session, so re-checking costs nothing.

For a rack, *Try it on* runs one piece and *Try all* runs the rest in parallel. The try-ons share one upload: image ids are kept per session by content hash, so her photo goes to Clothsy once however many pieces she tries. Starts go through a queue that respects the limit of 12 a minute across all sessions. Ending the session drops the ids too.

## Honest limits

- The size chart in `public/data/size-chart.json` is **example data** shaped like a typical high-street maternity chart. Replace it with a real brand's published chart before real use.
- Growth per week is a rough average, made deliberately cautious (it uses the faster-growth rate). It is not medical advice.
- The often-quoted figure that about 3 in 5 maternity purchases are returned is an industry estimate, not a measured result of this app.
- Test photos: use only consented adult photos (your team's own, or openly licensed). Never photos of minors. Don't commit photos to the repo.

- Cost per wear assumes she wears a piece as often as she entered, in every week its size should fit. Prices are never converted between currencies.

## Licence

MIT. See `LICENSE`. The fonts in `public/fonts` (Gabarito and Atkinson Hyperlegible Next) are under the SIL Open Font License; their licence files are next to them.
