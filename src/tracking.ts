import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { OneEuroVec2, OneEuroFilter } from './filters';
import { dist, type FrameMapping, type Vec2 } from './geometry';

export interface HandState {
  present: boolean;
  indexTip: Vec2;
  middleTip: Vec2;
  indexBase: Vec2;
  middleBase: Vec2;
  wrist: Vec2;
  /** Midpoint of the two fingertips — where red + blue meet and purple forms. */
  fusionPoint: Vec2;
  /** Smoothed velocity of the fusion point, in world units per second. */
  velocity: Vec2;
  speed: number;
  /** Speed normalised by palm size (palm widths per second), so it works at any distance. */
  normalizedSpeed: number;
  palmSize: number;
  /** fingertip distance (8↔12) divided by palm size (0↔9). */
  ratio: number;
}

interface MotionSample {
  x: number;
  y: number;
  t: number;
}

const MOTION_WINDOW_MS = 110;

const base = import.meta.env.BASE_URL;
const WASM_BASE = `${base}mediapipe/wasm`;
const MODEL_PATH = `${base}mediapipe/hand_landmarker.task`;

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private delegate: 'GPU' | 'CPU' = 'GPU';
  private lastDetectTs = -1;
  private lastDetectPerf = 0;
  private lastSeenPerf = 0;
  private lastRaw: NormalizedLandmark[] | null = null;
  private motion: MotionSample[] = [];
  private velocity: Vec2 = { x: 0, y: 0 };
  private speed = 0;

  private readonly indexTipFilter = new OneEuroVec2(1.5, 0.05);
  private readonly middleTipFilter = new OneEuroVec2(1.5, 0.05);
  private readonly indexBaseFilter = new OneEuroVec2(1.2, 0.04);
  private readonly middleBaseFilter = new OneEuroVec2(1.2, 0.04);
  private readonly palmFilter = new OneEuroFilter(1.2, 0.03);

  readonly state: HandState = {
    present: false,
    indexTip: { x: 0, y: 0 },
    middleTip: { x: 0, y: 0 },
    indexBase: { x: 0, y: 0 },
    middleBase: { x: 0, y: 0 },
    wrist: { x: 0, y: 0 },
    fusionPoint: { x: 0, y: 0 },
    velocity: { x: 0, y: 0 },
    speed: 0,
    normalizedSpeed: 0,
    palmSize: 0.12,
    ratio: 1,
  };

  async init(): Promise<void> {
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    try {
      this.landmarker = await HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: 1,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      this.delegate = 'GPU';
    } catch {
      this.landmarker = await HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numHands: 1,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      this.delegate = 'CPU';
    }
  }

  get delegateName(): string {
    return this.delegate;
  }

  /** Called once per animation frame; detection runs only on fresh video frames. */
  update(video: HTMLVideoElement, timestampMs: number, mapping: FrameMapping): HandState {
    const now = performance.now();
    if (this.landmarker && timestampMs > this.lastDetectTs && now - this.lastDetectPerf >= 25) {
      this.lastDetectTs = timestampMs;
      this.lastDetectPerf = now;
      let landmarks: NormalizedLandmark[] | null = null;
      try {
        const result = this.landmarker.detectForVideo(video, timestampMs);
        landmarks = result.landmarks[0] ?? null;
      } catch (err) {
        // Some Android GPUs fail at inference time rather than init: fall back to CPU.
        if (this.delegate === 'GPU') {
          console.warn('GPU inference failed, retrying on CPU', err);
          void this.switchToCpu();
        } else {
          console.warn('Hand detection error', err);
        }
      }
      if (landmarks) {
        this.lastRaw = landmarks;
        this.lastSeenPerf = now;
        this.applyLandmarks(landmarks, mapping, now);
      }
    }

    // Grace period avoids flicker during brief occlusion, then mark hand lost.
    if (this.lastRaw && now - this.lastSeenPerf > 220) {
      this.lastRaw = null;
      this.state.present = false;
    }

    if (this.state.present) {
      this.trackMotion(this.state.fusionPoint, now);
    } else {
      this.clearMotion();
    }
    return this.state;
  }

  /** Short-window net displacement gives a jitter-resistant throw velocity. */
  private trackMotion(point: Vec2, now: number): void {
    this.motion.push({ x: point.x, y: point.y, t: now });
    while (this.motion.length > 2 && now - this.motion[0].t > MOTION_WINDOW_MS) {
      this.motion.shift();
    }
    const first = this.motion[0];
    const last = this.motion[this.motion.length - 1];
    const dt = (last.t - first.t) / 1000;
    if (dt < 0.025) return;
    const vx = (last.x - first.x) / dt;
    const vy = (last.y - first.y) / dt;
    const smooth = 0.6;
    this.velocity.x += (vx - this.velocity.x) * smooth;
    this.velocity.y += (vy - this.velocity.y) * smooth;
    this.speed = Math.hypot(this.velocity.x, this.velocity.y);
  }

  private clearMotion(): void {
    this.motion.length = 0;
    this.velocity = { x: 0, y: 0 };
    this.speed = 0;
    this.state.velocity = { x: 0, y: 0 };
    this.state.speed = 0;
    this.state.normalizedSpeed = 0;
  }

  private async switchToCpu(): Promise<void> {
    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
      const cpu = await HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numHands: 1,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      this.landmarker?.close();
      this.landmarker = cpu;
      this.delegate = 'CPU';
      this.lastDetectTs = -1;
    } catch (err) {
      console.warn('Could not switch to CPU delegate', err);
    }
  }

  private applyLandmarks(lm: NormalizedLandmark[], mapping: FrameMapping, now: number): void {
    const wasPresent = this.state.present;
    const elapsed = this.lastAppliedPerf > 0 ? (now - this.lastAppliedPerf) / 1000 : 1 / 30;
    if (!wasPresent || elapsed > 0.4) {
      this.indexTipFilter.reset();
      this.middleTipFilter.reset();
      this.indexBaseFilter.reset();
      this.middleBaseFilter.reset();
      this.palmFilter.reset();
    }
    this.lastAppliedPerf = now;

    const indexTip = mapping.videoToScreen(lm[8].x, lm[8].y);
    const middleTip = mapping.videoToScreen(lm[12].x, lm[12].y);
    const indexBase = mapping.videoToScreen(lm[5].x, lm[5].y);
    const middleBase = mapping.videoToScreen(lm[9].x, lm[9].y);
    const wrist = mapping.videoToScreen(lm[0].x, lm[0].y);

    this.state.indexTip = this.indexTipFilter.filter(indexTip, elapsed);
    this.state.middleTip = this.middleTipFilter.filter(middleTip, elapsed);
    this.state.indexBase = this.indexBaseFilter.filter(indexBase, elapsed);
    this.state.middleBase = this.middleBaseFilter.filter(middleBase, elapsed);
    this.state.wrist = wrist;
    this.state.fusionPoint = {
      x: (this.state.indexTip.x + this.state.middleTip.x) * 0.5,
      y: (this.state.indexTip.y + this.state.middleTip.y) * 0.5,
    };

    const rawPalm = dist(wrist, middleBase);
    this.state.palmSize = Math.max(0.02, this.palmFilter.filter(rawPalm, elapsed));
    this.state.ratio = dist(this.state.indexTip, this.state.middleTip) / this.state.palmSize;
    this.state.velocity = { x: this.velocity.x, y: this.velocity.y };
    this.state.speed = this.speed;
    this.state.normalizedSpeed = this.speed / this.state.palmSize;
    this.state.present = true;
  }

  private lastAppliedPerf = 0;

  reset(): void {
    this.lastRaw = null;
    this.lastDetectTs = -1;
    this.lastAppliedPerf = 0;
    this.state.present = false;
    this.clearMotion();
    this.indexTipFilter.reset();
    this.middleTipFilter.reset();
    this.indexBaseFilter.reset();
    this.middleBaseFilter.reset();
    this.palmFilter.reset();
  }
}
