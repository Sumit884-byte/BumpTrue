// Downloads the MediaPipe Pose Landmarker model (Apache-2.0) once, so the app
// serves it itself instead of the browser fetching it from Google at runtime.
import { existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const URL_ = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'models');
const file = path.join(dir, 'pose_landmarker_full.task');

if (existsSync(file) && statSync(file).size > 1_000_000) process.exit(0);
mkdirSync(dir, { recursive: true });
console.log('Downloading the body model (about 9 MB, once)…');
try {
  const res = await fetch(URL_);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  writeFileSync(file, bytes);
  console.log(`Saved ${(bytes.length / 1e6).toFixed(1)} MB to public/models/.`);
} catch (err) {
  console.warn(`Could not download the model (${err.message}). The browser will try Google's copy instead.`);
}
