# Hollow Fusion — Camera Energy FX

A mobile-first, 100% in-browser web app that turns your live camera feed into a **Six Eyes + Reversal Red + Lapse Blue → Hollow Purple** effect using face/eye and hand tracking with custom GLSL shaders. No backend; camera frames never leave your device.

## What you'll see

The camera feed stays at its normal colour, exposure and contrast so every object in the room remains visible. Only the technique colours **ice-blue (Six Eyes), red, blue and purple** are highlighted, with tight local bloom on the energy FX alone — no room wash, tint or full-frame shine.

When your face is visible, both eyes are detected and overlaid with **Gojo's Six Eyes**: glowing ice-blue crystalline irises, luminous blue reflections, sharp electric-blue lash lines, a subtle electric-blue cursed-energy aura around the face and slowly floating blue energy particles. The glow fades on blinks and follows your gaze via tracked iris landmarks.

Hold one hand first-person with **index and middle fingers raised in a V** (other fingers folded). Red hovers over the index finger, blue over the middle finger. Bring the fingertips together and the two colours condense into purple **at the finger position**, which stays there following your hand until you throw:

| Phase | Duration | Visual |
| --- | --- | --- |
| Charge | idle | Red/blue orbs with white-hot cores and tinted fingers |
| Form | 0.42 s | Fingertip distance / palm size drops below *together* → red and blue spiral into purple at the fingertips |
| Hold | until thrown | Hollow Purple stays at the finger position (tracking the hand): bright core, swirling purple vortex, crackling lightning ring, tilting disc, sparks |
| Throw | instant | Fast directional hand swing (or fast finger release) detects the throw direction and its landing place |
| Launch | 0.34 s | Only the purple streaks from the fingers toward the detected place of throw |
| Blast | 1.35 s | Purple detonation that stays at the detected place: light rays, jagged lightning ring, shockwaves, sparks, dark debris, small camera shake |
| Fade | 0.45 s | Afterglow settles and returns to the clean camera; open your fingers past *apart* to rearm |

## Stack

- **Vite + TypeScript** (static site)
- **MediaPipe Tasks Vision `HandLandmarker` + `FaceLandmarker`** (WASM + GPU delegate with CPU fallback), served locally from `public/mediapipe/`
- **Three.js** with custom GLSL shaders and a two-layer HDR `EffectComposer` pipeline: a clean, ungraded camera backdrop plus an FX-only `UnrealBloomPass` (tight local glow on ice-blue / red / blue / purple only, composited without altering the camera feed)

## Files

```
index.html                      App markup: canvas, hidden video, start overlay, HUD
vite.config.ts                  Vite config (camera permissions headers, optional local HTTPS, relative base)
vercel.json                     Vercel static build + HTTPS/camera headers + model cache
tsconfig.json                   Strict TypeScript config
scripts/setup-assets.mjs        Copies MediaPipe WASM + downloads the .task model
scripts/share.mjs               Publicly trusted HTTPS URL via Cloudflare Tunnel (`npm run share`)
scripts/certificates.mjs        Optional local CA + HTTPS cert for offline LAN devices
scripts/dev-https.mjs           Optional local-CA HTTPS dev server
src/main.ts                     App wiring, UI, render loop, adaptive resolution
src/style.css                   Mobile-first portrait UI, safe areas, overlay & HUD
src/camera.ts                   getUserMedia, multi-camera enumeration/switching, errors, monotonic timestamp
src/tracking.ts                 HandLandmarker init, landmark 8/12 + palm 0→9, One Euro filtering
src/eyes.ts                     FaceLandmarker init, eye/iris landmarks (33/133/159/145, 263/362/386/374, irises 468–477), temporal smoothing
src/filters.ts                  One Euro filter (scalar + Vec2)
src/geometry.ts                 Cover-crop coordinate mapping between video and world space
src/sequence.ts                 6-phase state machine + hysteresis + tracking-loss resilience
src/effects/EffectEngine.ts     Three.js scene, Six Eyes overlays, all sequence phases, particles, debris, shake
src/effects/shaders.ts          All GLSL shaders (clean camera backdrop, FX composite, Six Eyes, aura, orbs, trails, vortex, burst, debris)
src/effects/ribbon.ts           Dynamic triangle-strip ribbon for trails and procedural lightning
public/mediapipe/hand_landmarker.task             Bundled hand model (7.8 MB)
public/mediapipe/face_landmarker.task             Bundled face + iris model (3.8 MB)
public/mediapipe/wasm/vision_wasm_internal.js     Bundled WASM loader
public/mediapipe/wasm/vision_wasm_internal.wasm   Bundled WASM runtime (13.8 MB)
```

## Run & open securely in every browser

Requires **Node.js 20+**. Every browser (Chrome, Edge, Firefox, Safari, iOS, Android) only exposes `getUserMedia` in a **secure context**: HTTPS, or `localhost` / `127.0.0.1`. Plain `http://<LAN-IP>` has no `navigator.mediaDevices`, so the camera is blocked on phones and other devices.

### Public HTTPS URL with zero certificate setup (recommended)

```bash
npm install
npm run setup:assets   # optional: assets are already included in public/mediapipe/
npm run share          # builds, then prints a publicly trusted https://…trycloudflare.com URL
```

`npm run share` serves the built app locally and opens a [Cloudflare Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) (`scripts/share.mjs`, downloads `cloudflared` into `.tools/` once). The URL has a **publicly trusted certificate** — no warning, no CA installation, works in every desktop browser and phone on any network. Press `Ctrl+C` to stop. For a permanent URL, deploy to Vercel (see below).

### Local development

```bash
npm run dev            # http://localhost:5173/ — localhost is a secure context, camera works
```

Open `http://localhost:5173/` on the same PC (camera works here with no HTTPS setup). For offline LAN testing where you need HTTPS without an internet tunnel, `npm run certs` + `npm run dev:https` generate a local CA and serve HTTPS — see `scripts/certificates.mjs`.

All responses send `Permissions-Policy: camera=(self)`, `X-Content-Type-Options: nosniff` and `Referrer-Policy` (plus HSTS on deployed HTTPS), so camera permission is explicitly allowed by this origin in all browsers.

Once open, tap **Enable Camera** and allow camera access; if you blocked it earlier, click the camera/site-settings icon in the address bar, set Camera to **Allow**, and tap **Enable Camera** again. The first camera request is intentionally unconstrained (`{ video: true }`) so the permission prompt appears reliably on laptops/desktop webcams; on multi-camera phones the app then upgrades to the rear camera, and HD/30 fps is applied best-effort via `applyConstraints`.

### Controls & tuning

- **Switch camera** (top-right): cycles through **every available camera** (`deviceId` enumeration) — rear ↔ front on phones, and built-in ↔ USB/external webcams on laptops. On iOS Safari (which exposes one device entry for multiple cameras) it falls back to toggling `facingMode`. Front/user cameras are mirrored; rear cameras are not. A short toast shows the active camera name and index.
- **Tuning** (bottom-right): adjust *Apart threshold* (default `0.45`), *Together threshold* (default `0.25`) and *Throw sensitivity* (default `4.0`, in palm widths/second). Apart/together are the distance between landmarks **8** and **12** divided by palm size (landmarks **0** → **9**). You must open past *apart* before the next fusion is armed. Once purple is held, swinging your hand or opening the two fingers past the apart threshold throws it; lower throw sensitivity if flicks are not releasing the purple, raise it if small hand movements throw too easily.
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

`vercel.json` sets HSTS + `Permissions-Policy: camera=(self)` for secure camera access, and long-lived immutable caching for `/mediapipe/*` so the ~26 MB models + WASM runtime load once and are cached.

> If you exclude the binary assets from git, add a build command of `npm run setup:assets && npm run build` in Vercel so they are fetched during deployment.

## Privacy & performance notes

- All camera processing (video texture, MediaPipe inference, GLSL effects) runs locally in the browser. There is no upload, no analytics and no backend.
- `HandLandmarker` uses the GPU delegate when available and falls back to CPU automatically.
- Once formed, purple follows your fingers until you throw; brief tracking loss will not fire a phantom throw.
- Effect render scale adapts automatically to keep ~30 FPS on mid-range phones; the camera stream itself is untouched.
