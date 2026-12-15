# Phase 4: maternity platform

Phase 4 adds the parts of BumpTrue that are not a try-on: size charts, products, a wardrobe, outfits, a capsule plan, an installable offline app, and Hindi and Bengali. This page says what each part does, what protects it, how it was checked, and what it does not do.

Phase 4 sits on top of Phase 3 (`phase-3-advanced-ai-verification`) and needs its modules (fabric profile, garment type, nursing fields). Merge Phase 3 first.

## What was built

| Feature | Where | What it does | Main limit |
|---|---|---|---|
| Size charts | `core/{csv,units,charts}.js`, `ui/charts-ui.js` | Reads a chart from CSV, JSON, a pasted table or a screenshot. Every row is checked, nothing is repaired silently. Garment measurements become body measurements (`toBodyChart`). Two brands can be compared by measurements, not by label. | **No real brand chart is bundled.** Only the example chart ships, and it is labelled as an example. |
| Product import | `server/{safe-fetch,robots,product-extract,importer}.js`, `ui/shop-ui.js` | Reads one product page: robots.txt first, then the page's own JSON-LD, then Open Graph, then the title. Also reads a CSV catalog. | Pages that build their data in the browser return little. No retailer APIs. Not run against live shop sites. |
| Digital wardrobe | `core/{wardrobe,taxonomy,colour}.js`, `storage.js`, `ui/wardrobe-ui.js` | Items, wear counts, favourites, similar-item warnings, gaps, what to reuse or let go. Saved on the device only after an explicit tick, and the tick can be undone. | No encryption of what is saved. |
| Outfits | `core/outfits.js` | Built from owned pieces first, with the reason for each. A purchase is suggested only when fewer than 3 owned outfits exist. Weather, stage, occasion, coverage and comfort are respected. | The colour and pairing rules are simple and explained, not fashion advice. |
| Nursing and postpartum | `core/nursing.js` | Reads nursing features from product text (feeding zips, panels, wrap, front buttons). Postpartum use comes from adjustability and a size list the shopper types. | Text only, always shown as "from the product text". A photo cannot show a hidden panel, so there is no image-based detection. No assumption is made about how a body changes. |
| Capsule plan | `core/capsule.js` | Which few pieces to buy to fill the gaps within a budget. Checks every combination for up to 16 candidates, and says so when it uses a shortcut for more. Duplicates are rejected unless they add a stage or nursing access. | The shortcut for more than 16 candidates is approximate. |
| Offline app | `sw.js`, `manifest.webmanifest`, `icons/` | Installable. The app opens with no connection. | Try-on and body analysis still need a connection (see below). |
| Languages | `i18n.js`, `lang.js`, `locales/{hi,bn}.json` | Hindi and Bengali for all page text and about 40 labels the scripts add. English is the fallback for anything missing. | **Drafts that no native speaker has reviewed.** Sentences built by the code, such as size advice, stay in English. |
| Accessibility | `index.html`, `styles.css`, `ui/*` | Skip link, language attribute, a polite live region, labelled controls, keyboard-operable tabs, visible focus, reduced motion, checked colour contrast. | Not tested with a screen reader. See the list below. |

Not built: rental and resale, retailer partner APIs, Shopify JSON endpoints (no agreements to use them), encrypted storage, image-based nursing detection.

## Decisions worth knowing

- **No invented brand data.** A chart is only as good as its source, so every chart carries where it came from and when it was retrieved. A pasted or screenshot table is a draft: each row has a checkbox the shopper must tick after comparing with the original.
- **Garment charts are converted, not trusted.** Garment measurements are flat (doubled), and a garment needs ease. The default ease is 4 cm and can be changed. A stretch allowance is counted once.
- **UK, US and EU labels are only approximate** (US = UK − 4, EU = UK + 28). India has no numeric conversion here, and the code says so instead of guessing.
- **Nothing is stored before consent.** The wardrobe lives in memory until the shopper ticks the box. Only then is an IndexedDB database created. Unticking erases it. `localStorage` holds her language, the flag that she opted in, the size charts she added (published tables, not personal data), and, only if she ticks *Remember on this device* in the size planner (Phase 3), her measurement history.
- **Outfit rendering is optional and costs credits.** One credit per piece that has a photo. "Add to the try-on rack" only adds to the rack; nothing is spent until she presses *Try it on*.
- **Try it on runs one piece per press.** With several pieces on the rack it tries on only the one she added or picked last, so a press costs one credit however many pieces are on the rack (before this, it tried on every piece at once). Each piece she tries joins the comparison and ranking. A piece that already has a result is not run again, there is no automatic retry once several pieces are on the rack, and a saved sample still shows every piece because it costs nothing. With a single piece on the rack nothing changes: its shape check still retries once on its own, and the hint beside the button says so. `tryOnTarget` and `tryOnPlan` in `core/rack.js` make the choice and are tested, and `npm run smoke -- rack` checks in a real browser that three presses with four pieces on the rack send three try-on requests. *Try all* was added later: it runs every untried piece in parallel and shows the total credits on the button.
- **The service worker keeps no personal data.** See *Offline* below.

## Product import: what protects it

Fetching an address a stranger typed is how servers get attacked, so the fetch is strict (`server/safe-fetch.js`, 100% of its lines are run by tests):

- Only `http` and `https`, ports 80 and 443, no username or password in the address.
- The name is resolved first and every address must be public. Private, loopback, link-local, reserved and IPv4-mapped IPv6 ranges are refused.
- The check runs again at connect time, so a name that answers differently the second time (DNS rebinding) is stopped.
- Every redirect is checked again, and at most 3 are followed.
- Pages are capped at 1.5 MB, images at 4 MB, and a request at 8 seconds. Content is read as it arrives and cut off at the cap. Compression is not requested.
- Images are accepted by their first bytes (JPEG, PNG, WebP), not by what the server says they are, and come back as data URLs.
- `robots.txt` is read first, with our own user agent (`BumpTrueBot/1.0`). A 404 means open, a server error means closed, and a disallow means the shopper adds the product by hand.
- The server needs a session id, asks for the access code in live mode, allows `MAX_IMPORTS_PER_SESSION` pages (default 20) and 4 at once, and can be switched off with `IMPORT_ENABLED=0`.
- Affiliate links exist only for hosts listed in `AFFILIATE_LINKS`. Each one is labelled in the page and carries `rel="sponsored"`.

These were tested with local servers and injected name resolvers (private answers, redirects into private space, oversize and slow bodies, rebinding). They were not run against real shop websites.

## Offline (service worker)

- **Saved:** the page, scripts, styles, fonts, icons, the example size chart, `config.js` and the two language packs: 55 files, listed in `public/sw.js`. A test fails if a file the app loads is missing from that list.
- **Never saved:** anything under `/api/`, any request that is not a GET, any other website, any response marked `Cache-Control: no-store`, the body model, and every photo and measurement (those never go through the worker at all).
- **How it behaves:** the network is tried first with a 3.5 second limit, so online you always get the newest files. On a slow or missing connection the saved copy is shown, and refreshed when the network answers.
- **Not offline:** try-on needs Clothsy. Body analysis loads MediaPipe from jsDelivr. The product reader needs the server. The screenshot reader downloads Tesseract.js from jsDelivr (pinned version with a subresource integrity hash) plus its English language data, only when the button is pressed. Its in-browser path has **not** been run, because that needs those downloads.
- Change `CACHE_VERSION` in `sw.js` whenever the file list changes.

## Languages

Hindi and Bengali each hold 227 entries: 186 strings from the page (every translatable string in `index.html`, 100%) and 41 labels and messages that the scripts put on the page as fixed text. Run `npm run i18n` for the numbers and for any string that has no translation yet.

Text is matched by its English wording, so a missing entry shows English and nothing breaks. Text with a name or number built into the sentence (for example "Added Navy wrap dress.") is not translated. The tab title is translated. The brand name is left alone.

The packs were drafted by an AI assistant. **They must be reviewed by native speakers before anyone relies on them**, ideally someone who has been pregnant or works in maternal health. The files say so in `_meta`, and the page footer says so too. To fix a translation, edit the JSON file; the key is the exact English text.

## How it was checked

| Check | Result |
|---|---|
| `npm test` | 154 tests pass (70 from earlier phases, 84 new) |
| Line coverage of `public/js/core` and `server` (Node's built-in coverage) | 97.9% lines, 85.1% branches, 95.3% functions. Browser-only modules (`ui/`, `lang.js`, `storage.js`, `sw.js`) are not in this figure. |
| `npm run check` | every browser and server file parses; 154 element ids are unique; every id the scripts look up and every `for`, `aria-controls`, `aria-labelledby` and `#link` in the page resolves |
| `tests/contrast.test.js` | text colours reach 4.5:1 and control edges and focus rings 3:1, in the light and the dark theme (WCAG 2.x formula on the colour variables) |
| `tests/pwa.test.js` | the real `sw.js` runs in a sandbox with a fake cache and network: install, update, offline, slow network, no-store, API and upload requests ignored |
| `npm run smoke` | a real headless Edge, driven over the DevTools protocol against a mock-mode server: 23 checks while online, 19 for the rack (below) and 8 with the server stopped, no console errors |

What the browser run shows: the page starts; the five tabs work and the arrow keys move between them; no database exists until the shopper agrees, and agreeing creates it; items are saved and come back after the browser reloads with the **server switched off**; switching saving off, then on, then deleting everything leaves no database, flag or list; Hindi and Bengali change the heading, tab title, tabs, placeholders, select options and `lang` attribute, and English comes back exactly; the service worker caches 55 files, none from `/api/` or `models/`; an API call fails offline instead of being answered from a cache.

The rack run puts four pieces on the rack and presses *Try it on* three times, picking a different piece before the second and third press. The page sent exactly three try-on requests, for the newest piece, the piece picked next and the one after, and a piece that already had a result could not be run again. It uses a stand-in for the body model, so it needs no photo of a person; that means it checks the page's own logic, not how well real pose detection works.

The browser run uses mock mode only (the rack step refuses to start against a live server), so no credits are spent.

## Not verified

- **No screen reader** (NVDA, VoiceOver, TalkBack) was used. No axe or Lighthouse run. No test at 200 to 400% zoom, on a phone, or of touch target sizes.
- **Only Edge (Chromium)** was used. Firefox and Safari have not been tried, and Safari handles service workers and IndexedDB differently.
- **The screenshot reader** (Tesseract.js) was not run. The paste-a-table path next to it is tested.
- **Real shop pages.** The importer was not pointed at live websites.
- **Real Clothsy results** for outfit rendering. The credit counting is tested; a live render of an outfit is not.
- **Hindi and Bengali wording**, as above.
- **Performance.** Phase 4 has no measured timings. Only Phase 3 has a benchmark.
- **A wardrobe with a large number of photos.** Photos are stored as data URLs in IndexedDB, and browser storage limits were not explored.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `IMPORT_ENABLED` | on | `0` turns off *Read this page* (the routes return 404). `/api/status` reports `capabilities.productImport`. |
| `MAX_IMPORTS_PER_SESSION` | 20 | Pages one browser session may ask us to read. |
| `AFFILIATE_LINKS` | none | JSON such as `{"shop.example":"ref=abc123"}`. Only for hosts you have an agreement with. Links are labelled as affiliate links. |

## Adding a brand's size chart

Use the *Size charts* tab, *Add a chart from a file*. A CSV looks like this (lines starting with `#` are optional):

```
# brand: Example Maternity
# unit: cm
# basis: body
# retrieved: 2026-12-01
# source: https://example.com/size-guide
label,uk,bust,underBump,bumpMax
S,8-10,84-92,88-96,104
M,12-14,94-102,98-106,110
```

Ranges are `min-max`, or use paired columns such as `bust_min` and `bust_max`. A blank cell means the range is missing, not zero. `# unit: in` converts inches. `# basis: garment` (with `# flat: yes` for flat measurements) marks garment measurements, which are converted to body measurements with the ease setting.

A chart is **rejected**, naming the size to fix, when a size has no label or a repeated label, a missing or non-positive range, a minimum above its maximum, or no bump maximum. A chart is **accepted with a warning** when sizes do not run smallest to largest, when there is a gap of more than 6 cm in bust between sizes, when a number looks like the wrong unit, when it is an example, or when its retrieval date is missing or more than a year old.
