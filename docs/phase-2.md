# Phase 2: measurements from a photo

Everything here runs in the browser. It adds no Clothsy calls, no downloads and no dependencies. A photo added only for measuring is never uploaded.

## From pixels to centimetres

1. **Scale.** One or both of:
   - her height, when the photo shows her from head to feet
   - a sheet of A4 or US Letter paper, held flat against her body or fixed to the wall behind her
2. **Paper corners.** `core/sheet.js` looks for a bright, neutral, four-sided shape with the right proportions. It only suggests: nothing is calculated until she confirms the four markers, which she can drag or move with the arrow keys.
3. **Distance and tilt.** `core/camera.js` fits the position of the sheet to its corners. Four corners of a small sheet show its tilt poorly: one pixel of error looks like a tilted sheet and pulls it closer. The fit therefore also weighs how phones and sheets are usually held.
4. **Lens.** The 35 mm equivalent focal length is read from the JPEG if it is there (no other EXIF field is read). Otherwise a 27 mm phone lens is assumed with a wide error.
5. **Her body, not the paper.** Her middle is behind a sheet she holds, and in front of one on the wall. Ignoring this makes her 5 to 15% too small or too large, so the app asks where the paper is and how far she stands from the wall.
6. **Width and depth.** Widths come from the person mask of the front photo, one row every 2.5% of the torso. Depths come from the side photo, scaled by her torso length.
7. **Round the body.** Each slice is taken as a rounded shape between an ellipse and a slightly squarer one. Bust is read at 25 to 42% of the way from shoulders to hips, the bump at 50 to 100% and under-bump at 95 to 110%.

The slice model on the page draws these same slices. It is a picture of the measurements, not a body scan.

## Ranges

The calculation is repeated 240 times with every input moved by a plausible error (`ERR` in `core/measure.js`): corner position, lens, tilt, body depth, gap to the wall, typed height, hair and shoes, outline edge, side-photo scale and slice shape. The range shown holds 90% of the results. These error sizes are reasoned starting values. They have not been fitted to real measurements.

The planner then works out the size at both ends of the range. If it is the same size, she can choose. If not, it names both and asks her to measure with a tape.

## When it gives no number

| Case | What happens |
|---|---|
| No height and no paper | Asks for one |
| Height given, but head or feet cut off | Asks for a full-length photo or paper |
| Corners that cannot be this paper | Asks her to check them |
| Paper turned more than 35 degrees | Asks for it to face the camera |
| Paper and height disagree by more than 8% | Refuses, and says how tall the paper would make her |
| Range wider than 12% either way | Refuses, and says how to improve the photo |
| Loose clothes | Leaves out every body measurement |
| No side photo | Shows widths only |
| An arm in the side outline | Leaves out the measurements it would inflate |

Estimates cannot be saved to the measurement history: from week to week, their error would look like growth.

## Tests

`tests/measure.test.js` builds a body of known size, photographs it with a simulated camera at several distances and tilts, and checks the result. On that body, bump and bust come back within 4% from height and within 6% from paper, and the true value lies inside the range. This shows that the geometry is right. It says nothing about real people, whose outlines, clothes and posture are less tidy.

## Measuring real accuracy

1. Ask consenting adults to take the photos in fitted clothes.
2. Have someone measure them with a tape, without seeing the estimate.
3. Put both in a CSV with the header `measure,value,low,high,actual` and no names.
4. Run `node scripts/measure-accuracy.mjs results.csv`. It prints the mean absolute error, bias, worst error and how often the tape fell inside the range.

Do not quote an accuracy figure before this has been done.

## Left out on purpose

- **Depth from a single photo by AI.** It gives relative depth only and needs a large model download. It would not give centimetres without the same reference.
- **Floor planes and vanishing points.** They need clear straight lines in the room. The paper and her height give the scale more directly.
- **Lens distortion.** Phones already correct it in normal photos. Ultra-wide shots are not corrected.
- **Bank cards as a reference.** A photo of one would show its number.
- **Detecting loose clothes.** The shopper says so herself.
