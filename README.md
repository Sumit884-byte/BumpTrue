# BumpTrue

**A maternity try-on that keeps your real shape, and tells you which size will still fit later.**
Built for HackTheFashion Global'26 (track: Fashion for Everyone) on the Clothsy AI try-on API.

> Other try-ons check the garment. BumpTrue checks *you*: it refuses to show a preview that changed a pregnant shopper's shape, then tells her which size will still fit at 36 weeks.

## What it does

1. **Consent and privacy.** The shopper confirms she is an adult and agrees to her photo being used. Photos are held in server memory only for the session (30 min at most) and deleted when she presses *End session*. No due date or pregnancy data reaches the server.
2. **Photo check (in the browser).** MediaPipe Pose checks for one person, head to hips in frame, a front-facing pose, a visible torso, lighting and sharpness. A bad photo is blocked before any credit is spent, with a plain fix ("Step back so your head, bump and hips are all in the photo"). Feet are optional: most maternity photos are cropped at the thigh or knee, so without feet the app checks bump and hips and says it can't check height.
3. **Rack mode.** Add up to 4 pieces and try them all on at once. They are ranked by shape first (a preview that changed her is never the best pick), then by how long the size will last. The ranking updates as she enters her measurements. One credit per piece, with no automatic retry: she decides whether a hidden piece is worth another credit.
4. **Try-on.** The server calls Clothsy. The API key never reaches the browser. Every call is timed (upload, render, download).
5. **Shape check.** The app measures her photo and the result with pose landmarks plus a person mask, and compares:
   - bump width (widest row of the lower torso)
   - hip width
   - shoulders-to-feet height (catches "made her taller"), only when the feet or knees are clearly inside both images

   Each is corrected for how large she is drawn in each image, using the median of several scale cues (shoulder width, torso length, height, frame width), so a garment that shifts one cue, such as a dress's shoulder seams, can't fake a change.
6. **Decide** (single piece). On a pass it shows *"Your shape was kept"*. A small change shows the preview with a warning. On a fail it re-runs once with a tighter body crop, and if it fails again the preview is **hidden** with the reason.
7. **Trimester size planner.** From a maternity size chart and her bust, under-bump and bump measurements, it shows the size that **fits now** and the size that **still fits at week 30/34/36/40**, plus roughly when the smaller size will get tight.
8. **What the picture can't show.** Stretch, length on a growing bump, fabric weight, bump depth, colour, and the fact that a preview is not a fit guarantee.

## Run it

Requires Node.js 22.9 or later. There are no npm dependencies.

```bash
cp .env.example .env        # optional: add CLOTHSY_API_KEY for live try-ons
npm start                   # downloads the body model once, then http://localhost:3000
npm test                    # 35 unit and server tests
```

Without a key the app runs in **mock mode**: the "try-on" returns your own photo, so the whole flow works for free. A *Test tools* panel can simulate an AI that slims the body (on the first attempt only, or on every attempt), which shows the retry and hide paths.

`/calibrate.html` runs the shape check on copies of your photos slimmed by 0–25% (no credits). Use it to tune the thresholds in `public/js/core/shape.js`. It can also compare a saved real try-on pair.

### Deploying for judges

Set `CLOTHSY_API_KEY`, `LIVE_ACCESS_CODE` (share it in the submission) and optionally `MAX_TRYONS_PER_SESSION`. The app is one Node process with no build step, so any Node host works (Railway, Render, Fly, a VPS). It must be served over HTTPS (or on localhost) for the camera and `crypto.randomUUID`.

#### Frontend on Vercel, API on Render

The page can be served from a static host while the Node server stays on Render:

1. **Render** (web service): build `node scripts/fetch-model.mjs`, start `npm start`. Set the variables above plus `ALLOWED_ORIGIN`, the Vercel URL (for example `https://bumptrue.vercel.app`).
2. **Vercel**: import the repo. `vercel.json` already sets the build and output folder. Set `API_BASE_URL` to the Render URL. Never put `CLOTHSY_API_KEY` here.

Without `API_BASE_URL` and `ALLOWED_ORIGIN` nothing changes: one server serves both the page and the API.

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
| `server/limiter.js` | Queues try-on starts to stay within Clothsy's 12 a minute |
| `public/js/vision.js` | MediaPipe Pose Landmarker (landmarks + segmentation mask), image helpers |
| `public/js/sim.js` | Deliberate slimming warp, for tests and calibration only |
| `public/data/size-chart.json` | Size chart and growth assumptions |

### Shape check details

- Scale-corrected, so photo distance and resolution don't matter. A test checks this. The scale is the median of four cues (shoulder width, torso length, height when the legs are visible, frame width when the aspect ratio matches; Clothsy keeps the photo's framing). On a real try-on the dress's shoulder seams moved the shoulder landmarks 7.5%, which used to raise a false warning on its own. Tests cover this.
- The bump is measured as the 90th-percentile mask width between 45% and 95% of the way from shoulders to hips, so one stray row can't decide the result.
- Only **narrowing** counts against the result. A loose dress that adds width is reported as "wider, most likely a loose garment", not as a failure.
- Default limits: warn at 5% narrower, fail at 10% (height: 6% and 12% either way). See *Calibration* below.
- Height is only checked when both images clearly show the feet (or the knees) **inside the frame**. MediaPipe reports out-of-frame ankles as "visible" with confidence 0.6–0.75, and those guessed points moved 10–20% between images.
- An arm resting against the side, or a hand on the hip, is clipped out of the width so it isn't counted as body.
- Limits: a front photo shows bump *width*, not depth. Arms pressed to the sides add width at the hips, so the photo check asks for arms slightly away from the body.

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

The last two rows are the honest limit: from the front, a bump mostly sticks out *towards* the camera. The check reliably catches sideways slimming, but under a loose garment it can't confirm the bump's depth. The pass message says so. A side-view photo would close this gap (future work).

### Clothsy API usage

`POST /images` (multipart `file`) ×2 → `POST /tryons` `{ personImageId, garmentImageId, title, consent: true }` with an `Idempotency-Key` → poll `GET /tryons/{id}` every 2.5 s (timeout 150 s) → download `resultUrl`. The idempotency key is a hash of the session, the images and the attempt number, so a network retry never charges twice. Results are cached per session, so re-checking costs nothing.

For a rack, the try-ons run in parallel and share one upload: image ids are kept per session by content hash, so her photo goes to Clothsy once however many pieces she tries. Starts go through a queue that respects the limit of 12 a minute across all sessions. Ending the session drops the ids too.

## Honest limits

- The size chart in `public/data/size-chart.json` is **example data** shaped like a typical high-street maternity chart. Replace it with a real brand's published chart before real use.
- Growth per week is a rough average, made deliberately cautious (it uses the faster-growth rate). It is not medical advice.
- The often-quoted figure that about 3 in 5 maternity purchases are returned is an industry estimate, not a measured result of this app.
- Test photos: use only consented adult photos (your team's own, or openly licensed). Never photos of minors. Don't commit photos to the repo.

## Licence

MIT. See `LICENSE`.
