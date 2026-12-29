/**
 * Copies the MediaPipe WASM runtime from node_modules into public/mediapipe/wasm
 * and downloads the hand landmarker model if it is not already present.
 * All inference happens in the browser; nothing is uploaded.
 */
import { copyFile, mkdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wasmOut = path.join(root, 'public', 'mediapipe', 'wasm');
const modelOut = path.join(root, 'public', 'mediapipe', 'hand_landmarker.task');
const modelUrl =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

await mkdir(wasmOut, { recursive: true });

for (const name of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) {
  await copyFile(
    path.join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm', name),
    path.join(wasmOut, name),
  );
}

try {
  await stat(modelOut);
  console.log('Model already present:', modelOut);
} catch {
  console.log('Downloading hand_landmarker.task ...');
  const res = await fetch(modelUrl);
  if (!res.ok) throw new Error(`Failed to download model: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const { writeFile } = await import('node:fs/promises');
  await writeFile(modelOut, buf);
  console.log('Saved model:', modelOut, `(${(buf.length / 1e6).toFixed(1)} MB)`);
}
