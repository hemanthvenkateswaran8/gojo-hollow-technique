# Hollow Fusion — Camera Energy FX

A mobile-first, 100% in-browser web app that turns your live camera feed into a photorealistic **red + blue → purple fusion** effect using hand tracking and custom GLSL shaders. No backend; camera frames never leave your device.

## What you'll see

Hold one hand first-person with **index and middle fingers raised in a V** (other fingers folded). Red and blue orbs hover above the two fingertips and tint each finger. Bring the two fingertips together to fire the ~4.5 s sequence:

| Phase | Duration | Visual |
| --- | --- | --- |
| Charge | idle | Red/blue orbs with white-hot cores, flickering shells, halos and tinted fingers |
| Trigger | instant | Fingertip distance / palm size drops below the *together* threshold |
| Orbit | 0.65 s | Orbs leave the fingers, spiral together with long curved light trails |
| Fusion | 0.65 s | White-violet flash → swirling purple vortex; room takes on a purple tint |
| Sphere | 1.0 s | Bright core, crackling circular lightning ring, shockwaves, tilting disc, heat distortion |
| Launch | 0.55 s | Shrinks and streaks toward the upper left with a thin trail; room tint fades |
| Impact | 1.05 s | Desaturation + motion blur → huge purple burst, light rays, jagged lightning ring, dark debris, camera shake |
| Fade | 0.6 s | Returns to the clean camera view and rearms |

## Stack

- **Vite + TypeScript** (static site)
- **MediaPipe Tasks Vision `HandLandmarker`** (WASM + GPU delegate with CPU fallback), served locally from `public/mediapipe/`
- **Three.js** with custom GLSL shaders, `EffectComposer` + `UnrealBloomPass` (HDR half-float target), `OutputPass` (ACES filmic tone mapping) and a final film-grain / chromatic-aberration / vignette pass

## Files

```
index.html                      App markup: canvas, hidden video, start overlay, HUD
vite.config.ts                  Vite config (relative base for static hosting)
vercel.json                     Vercel static build + cache headers for model/WASM
tsconfig.json                   Strict TypeScript config
scripts/setup-assets.mjs        Copies MediaPipe WASM + downloads the .task model
src/main.ts                     App wiring, UI, render loop, adaptive resolution
src/style.css                   Mobile-first portrait UI, safe areas, overlay & HUD
src/camera.ts                   getUserMedia, multi-camera enumeration/switching, errors, monotonic timestamp
src/tracking.ts                 HandLandmarker init, landmark 8/12 + palm 0→9, One Euro filtering
src/filters.ts                  One Euro filter (scalar + Vec2)
src/geometry.ts                 Cover-crop coordinate mapping between video and world space
src/sequence.ts                 7-phase state machine + hysteresis + tracking-loss resilience
src/effects/EffectEngine.ts     Three.js scene, all sequence phases, particles, debris, shake
src/effects/shaders.ts          All GLSL shaders (video grade, orbs, trails, vortex, burst, grain)
src/effects/ribbon.ts           Dynamic triangle-strip ribbon for trails and procedural lightning
public/mediapipe/hand_landmarker.task             Bundled hand model (7.8 MB)
public/mediapipe/wasm/vision_wasm_internal.js     Bundled WASM loader
public/mediapipe/wasm/vision_wasm_internal.wasm   Bundled WASM runtime (13.8 MB)
```

## Local run

Requires **Node.js 20+** and a browser with camera access. Camera access requires **HTTPS or `localhost`**.

```bash
npm install
npm run setup:assets   # optional: assets are already included in public/mediapipe/
npm run dev            # open the printed http://localhost:5173 URL
```

To test the production bundle locally:

```bash
npm run build
npm run preview
```

Open on your phone (same Wi-Fi) using the LAN URL printed by `vite --host`, or deploy to Vercel for HTTPS. Tap **Enable Camera** and allow camera access when the browser asks; the hand tracker then loads. If you accidentally blocked it, click the camera icon in the browser's address bar, set Camera to **Allow**, and tap **Enable Camera** again.

The first camera request is intentionally unconstrained (`{ video: true }`) so the permission prompt appears reliably on laptops/desktop webcams; on multi-camera phones the app then upgrades to the rear camera, and HD/30 fps is applied best-effort via `applyConstraints`.

### Controls & tuning

- **Switch camera** (top-right): cycles through **every available camera** (`deviceId` enumeration) — rear ↔ front on phones, and built-in ↔ USB/external webcams on laptops. On iOS Safari (which exposes one device entry for multiple cameras) it falls back to toggling `facingMode`. Front/user cameras are mirrored; rear cameras are not. A short toast shows the active camera name and index.
- **Tuning** (bottom-right): adjust *Apart threshold* (default `0.45`) and *Together threshold* (default `0.25`). These are the distance between landmarks **8** and **12** divided by palm size (landmarks **0** → **9**). You must open past *apart* before the next trigger is armed.
- **Telemetry** (bottom-left): live FPS and current effect resolution percentage. Resolution automatically steps down (`100% → 82% → 68% → 55%`) if FPS drops below 28, and steps back up above 52 FPS.

## Deploy to Vercel

The project is a static site with no serverless functions or environment variables.

### Option A — Vercel CLI

```bash
npm install -g vercel
vercel login
vercel            # accept defaults; framework: Vite, build: npm run build, output: dist
vercel --prod
```

### Option B — Git import (recommended)

1. Push this folder to a GitHub/GitLab/Bitbucket repository (include `public/mediapipe/` in the commit, or run `npm run setup:assets` during build).
2. In [vercel.com/new](https://vercel.com/new), import the repo.
3. Vercel auto-detects Vite: **Build Command** `npm run build`, **Output Directory** `dist`.
4. Click **Deploy**. Open the HTTPS URL on your phone.

`vercel.json` sets long-lived immutable caching for `/mediapipe/*` so the 22 MB model + WASM runtime load once and are cached.

> If you exclude the binary assets from git, add a build command of `npm run setup:assets && npm run build` in Vercel so they are fetched during deployment.

## Privacy & performance notes

- All camera processing (video texture, MediaPipe inference, GLSL effects) runs locally in the browser. There is no upload, no analytics and no backend.
- `HandLandmarker` uses the GPU delegate when available and falls back to CPU automatically.
- Once triggered, the sequence finishes on its own using the frozen fingertip anchor — brief tracking loss will not interrupt it.
- Effect render scale adapts automatically to keep ~30 FPS on mid-range phones; the camera stream itself is untouched.
