/**
 * Copies the MediaPipe WASM runtime from node_modules into public/mediapipe/wasm
 * and downloads the hand & face landmarker models if they are not already present.
 * All inference happens in the browser; nothing is uploaded.
 */
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wasmOut = path.join(root, 'public', 'mediapipe', 'wasm');
const models = [
  {
    file: 'hand_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  },
  {
    file: 'face_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
  },
];

await mkdir(wasmOut, { recursive: true });

for (const name of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) {
  await copyFile(
    path.join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm', name),
    path.join(wasmOut, name),
  );
}

for (const { file, url } of models) {
  const modelOut = path.join(root, 'public', 'mediapipe', file);
  try {
    await stat(modelOut);
    console.log('Model already present:', modelOut);
  } catch {
    console.log(`Downloading ${file} ...`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to download ${file}: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await writeFile(modelOut, buf);
    console.log('Saved model:', modelOut, `(${(buf.length / 1e6).toFixed(1)} MB)`);
  }
}
