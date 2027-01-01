import { CameraController, cameraSecurityMessage } from './camera';
import { EffectEngine } from './effects/EffectEngine';
import { EyeTracker } from './eyes';
import { FrameMapping } from './geometry';
import { FusionSequence } from './sequence';
import { HandTracker } from './tracking';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const video = el<HTMLVideoElement>('camera');
const canvas = el<HTMLCanvasElement>('stage');
const overlay = el<HTMLDivElement>('overlay');
const startBtn = el<HTMLButtonElement>('start-btn');
const loader = el<HTMLDivElement>('loader');
const loaderText = el<HTMLSpanElement>('loader-text');
const errorBox = el<HTMLParagraphElement>('error');
const hud = el<HTMLDivElement>('hud');
const toast = el<HTMLDivElement>('toast');
const statusDot = el<HTMLSpanElement>('status-dot');
const statusText = el<HTMLSpanElement>('status-text');
const fpsText = el<HTMLSpanElement>('fps-text');
const resText = el<HTMLSpanElement>('res-text');
const flipBtn = el<HTMLButtonElement>('flip-btn');
const settingsBtn = el<HTMLButtonElement>('settings-btn');
const settings = el<HTMLDivElement>('settings');
const apartRange = el<HTMLInputElement>('apart-range');
const togetherRange = el<HTMLInputElement>('together-range');
const throwRange = el<HTMLInputElement>('throw-range');
const apartVal = el<HTMLOutputElement>('apart-val');
const togetherVal = el<HTMLOutputElement>('together-val');
const throwVal = el<HTMLOutputElement>('throw-val');

const camera = new CameraController(video);
const tracker = new HandTracker();
const eyeTracker = new EyeTracker();
const sequence = new FusionSequence();
const mapping = new FrameMapping();

let engine: EffectEngine | null = null;
let running = false;
let lastPerf = 0;

// Adaptive resolution: lower effect render scale if the frame budget slips.
const QUALITY_STEPS = [1, 0.82, 0.68, 0.55];
let qualityIndex = 0;
let fpsEma = 60;
let qualityTimer = 0;
let goodWindows = 0;
let toastTimer = 0;
let sixEyesAnnounced = false;

function showToast(message: string): void {
  toast.textContent = message;
  toast.classList.remove('hidden');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.add('hidden'), 2600);
}

function baseDpr(): number {
  return Math.min(window.devicePixelRatio || 1, 2);
}

function currentDpr(): number {
  return baseDpr() * QUALITY_STEPS[qualityIndex];
}

function applySize(): void {
  if (!engine) return;
  engine.resize(window.innerWidth, window.innerHeight, currentDpr());
  resText.textContent = `${Math.round(currentDpr() * 100)}%`;
}

function showLoader(message: string): void {
  loaderText.textContent = message;
  loader.classList.remove('hidden');
}

function hideLoader(): void {
  loader.classList.add('hidden');
}

function showError(message: string): void {
  errorBox.textContent = message;
  errorBox.classList.remove('hidden');
  hideLoader();
}

function clearError(): void {
  errorBox.textContent = '';
  errorBox.classList.add('hidden');
}

function setStatus(label: string, mode: 'idle' | 'locked' | 'firing'): void {
  if (statusText.textContent !== label) statusText.textContent = label;
  statusDot.classList.toggle('locked', mode === 'locked');
  statusDot.classList.toggle('firing', mode === 'firing');
}

startBtn.addEventListener('click', async () => {
  clearError();
  startBtn.disabled = true;
  const insecure = cameraSecurityMessage();
  if (insecure) {
    showError(insecure);
    startBtn.disabled = false;
    return;
  }
  showLoader('Starting camera…');
  try {
    await camera.start({ facing: 'environment' });
    showLoader('Loading hand & eye tracking…');
    await Promise.all([tracker.init(), eyeTracker.init()]);
    engine = new EffectEngine(canvas, video);
    applySize();
    overlay.classList.add('hidden');
    hud.classList.remove('hidden');
    flipBtn.title = `Switch camera (${camera.label})`;
    if (camera.deviceCount > 1) {
      showToast(`${camera.deviceCount} cameras found — tap ↻ to switch`);
    }
    running = true;
    lastPerf = performance.now();
    if (import.meta.env.DEV) {
      (window as unknown as Record<string, unknown>).__hollow = {
        camera, tracker, eyeTracker, sequence, mapping, get engine() { return engine; },
      };
    }
    requestAnimationFrame(loop);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not start the experience.';
    showError(message);
    startBtn.disabled = false;
  }
});

flipBtn.addEventListener('click', async () => {
  if (!running) return;
  flipBtn.disabled = true;
  try {
    const result = await camera.switchCamera();
    tracker.reset();
    eyeTracker.reset();
    sequence.reset();
    sixEyesAnnounced = false;
    flipBtn.title = `Switch camera (${camera.label})`;
    if (result.count > 1 && camera.currentIndex >= 0) {
      showToast(`Camera ${camera.currentIndex + 1}/${result.count}: ${camera.label}`);
    } else if (result.changed) {
      showToast(camera.label);
    } else {
      showToast('Only one camera available');
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not switch camera.';
    showError(message);
    // Allow the user to continue with the existing camera if switching failed.
    window.setTimeout(clearError, 4500);
  } finally {
    flipBtn.disabled = false;
  }
});

settingsBtn.addEventListener('click', () => {
  const open = settings.classList.toggle('hidden');
  settingsBtn.setAttribute('aria-expanded', String(!open));
});

apartRange.addEventListener('input', () => {
  const v = Number(apartRange.value);
  sequence.apartThreshold = v;
  apartVal.textContent = v.toFixed(2);
});

togetherRange.addEventListener('input', () => {
  const v = Number(togetherRange.value);
  sequence.togetherThreshold = v;
  togetherVal.textContent = v.toFixed(2);
});

throwRange.addEventListener('input', () => {
  const v = Number(throwRange.value);
  sequence.throwSpeed = v;
  throwVal.textContent = v.toFixed(1);
});

window.addEventListener('resize', applySize);
document.addEventListener('visibilitychange', () => {
  lastPerf = performance.now();
});

function loop(now: number): void {
  if (!running || !engine) return;
  requestAnimationFrame(loop);

  const dt = Math.min(0.1, Math.max(0.001, (now - lastPerf) / 1000));
  lastPerf = now;

  if (!camera.ready) return;

  mapping.update(
    window.innerWidth,
    window.innerHeight,
    camera.videoWidth,
    camera.videoHeight,
    camera.mirrored,
  );
  sequence.screenAspect = mapping.screenAspect;
  const hand = tracker.update(video, camera.timestamp, mapping);
  const eyes = eyeTracker.update(video, camera.timestamp, mapping, dt);
  const seq = sequence.update(dt, hand);
  engine.render(dt, seq, hand, eyes, mapping);

  if (eyes.present && !sixEyesAnnounced) {
    sixEyesAnnounced = true;
    showToast('Six Eyes detected');
  }

  // Telemetry & adaptive effect resolution.
  const instFps = 1 / Math.max(0.001, dt);
  fpsEma += (instFps - fpsEma) * 0.08;
  qualityTimer += dt;
  if (qualityTimer >= 1.0) {
    qualityTimer = 0;
    fpsText.textContent = `${Math.round(fpsEma)} fps`;
    if (fpsEma < 28 && qualityIndex < QUALITY_STEPS.length - 1) {
      qualityIndex++;
      goodWindows = 0;
      applySize();
    } else if (fpsEma > 52 && qualityIndex > 0) {
      goodWindows++;
      if (goodWindows >= 3) {
        qualityIndex--;
        goodWindows = 0;
        applySize();
      }
    } else {
      goodWindows = 0;
    }
  }

  if (seq.phase === 'charge') {
    if (!hand.present) setStatus(eyes.present ? 'Six Eyes active — show your hand' : 'Show your hand', 'idle');
    else if (seq.armed) setStatus('Bring fingers together', 'locked');
    else setStatus('Spread index & middle in a V', 'idle');
  } else if (seq.phase === 'form') {
    setStatus('Fusing red + blue into purple', 'locked');
  } else if (seq.phase === 'hold') {
    setStatus('Purple ready — throw your hand', 'locked');
  } else if (seq.phase === 'launch') {
    setStatus('Hollow Purple — thrown', 'firing');
  } else if (seq.phase === 'blast') {
    setStatus('Hollow Purple — blast', 'firing');
  } else {
    setStatus('Fading', 'firing');
  }
}
