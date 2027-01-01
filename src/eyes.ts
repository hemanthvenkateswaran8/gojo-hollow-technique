import { FilesetResolver, FaceLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { clamp, dist, lerp, type FrameMapping, type Vec2 } from './geometry';

export interface EyeLandmark {
  /** Midpoint between the eye corners, in world space. */
  center: Vec2;
  /** Distance between outer and inner corners, in world units. */
  width: number;
  /** Distance between upper and lower lids, in world units. */
  height: number;
  /** Rotation of the eye line (outer -> inner corner), in radians. */
  angle: number;
  /** Tracked iris center, in world space. */
  irisCenter: Vec2;
  /** Tracked iris radius, in world units. */
  irisRadius: number;
  /** 0..1 eye openness (height / width), used to fade the glow on blinks. */
  openness: number;
}

export interface EyeState {
  present: boolean;
  /** 0..1 fade for smooth appearance/disappearance. */
  confidence: number;
  /** Two detected eyes (raw-video left eye first, raw-video right eye second). */
  eyes: [EyeLandmark, EyeLandmark];
  /** Center of the face, in world space (for the cursed-energy aura & particles). */
  faceCenter: Vec2;
  /** Half-height of the face, in world units. */
  faceRadius: number;
}

const EYE_SPECS = [
  { outer: 33, inner: 133, top: 159, bottom: 145, iris: 468, irisRing: [469, 470, 471, 472] },
  { outer: 263, inner: 362, top: 386, bottom: 374, iris: 473, irisRing: [474, 475, 476, 477] },
] as const;

const base = import.meta.env.BASE_URL;
const WASM_BASE = `${base}mediapipe/wasm`;
const MODEL_PATH = `${base}mediapipe/face_landmarker.task`;
const DETECT_INTERVAL_MS = 33;

function defaultEye(): EyeLandmark {
  return {
    center: { x: 0, y: 0 },
    width: 0.05,
    height: 0.022,
    angle: 0,
    irisCenter: { x: 0, y: 0 },
    irisRadius: 0.012,
    openness: 0.45,
  };
}

export class EyeTracker {
  private landmarker: FaceLandmarker | null = null;
  private delegate: 'GPU' | 'CPU' = 'GPU';
  private lastDetectTs = -1;
  private lastDetectPerf = 0;
  private lastSeenPerf = 0;
  private smoothed: [EyeLandmark, EyeLandmark] = [defaultEye(), defaultEye()];
  private faceCenter: Vec2 = { x: 0, y: 0 };
  private faceRadius = 0.16;
  private confidence = 0;

  readonly state: EyeState = {
    present: false,
    confidence: 0,
    eyes: [defaultEye(), defaultEye()],
    faceCenter: { x: 0, y: 0 },
    faceRadius: 0.16,
  };

  async init(): Promise<void> {
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    const options = {
      baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'GPU' as const },
      runningMode: 'VIDEO' as const,
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    };
    try {
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, options);
      this.delegate = 'GPU';
    } catch {
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, {
        ...options,
        baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'CPU' },
      });
      this.delegate = 'CPU';
    }
  }

  get delegateName(): string {
    return this.delegate;
  }

  /** Called once per animation frame; face inference runs only on fresh video frames. */
  update(video: HTMLVideoElement, timestampMs: number, mapping: FrameMapping, dt: number): EyeState {
    const now = performance.now();
    if (this.landmarker && timestampMs > this.lastDetectTs && now - this.lastDetectPerf >= DETECT_INTERVAL_MS) {
      this.lastDetectTs = timestampMs;
      this.lastDetectPerf = now;
      let landmarks: NormalizedLandmark[] | null = null;
      try {
        const result = this.landmarker.detectForVideo(video, timestampMs);
        landmarks = result.faceLandmarks[0] ?? null;
      } catch (err) {
        if (this.delegate === 'GPU') {
          console.warn('Face GPU inference failed, retrying on CPU', err);
          void this.switchToCpu();
        } else {
          console.warn('Face detection error', err);
        }
      }
      if (landmarks && landmarks.length >= 478) {
        this.lastSeenPerf = now;
        const detected = this.readEyes(landmarks, mapping);
        // Temporal smoothing keeps the glow glued to the eyes without jitter.
        const alpha = 1 - Math.exp(-dt / 0.035);
        for (let i = 0; i < 2; i++) {
          const a = this.smoothed[i];
          const b = detected.eyes[i];
          a.center = lerpVec(a.center, b.center, alpha);
          a.irisCenter = lerpVec(a.irisCenter, b.irisCenter, alpha);
          a.width = lerp(a.width, b.width, alpha);
          a.height = lerp(a.height, b.height, alpha);
          a.angle = lerpAngle(a.angle, b.angle, alpha);
          a.irisRadius = lerp(a.irisRadius, b.irisRadius, alpha);
          a.openness = lerp(a.openness, b.openness, alpha);
        }
        this.faceCenter = lerpVec(this.faceCenter, detected.faceCenter, alpha);
        this.faceRadius = lerp(this.faceRadius, detected.faceRadius, alpha);
      }
    }

    const seen = this.lastSeenPerf > 0 && now - this.lastSeenPerf < 240;
    const target = seen ? 1 : 0;
    this.confidence += (target - this.confidence) * (1 - Math.exp(-dt / (seen ? 0.08 : 0.14)));
    this.state.present = seen;
    this.state.confidence = this.confidence;
    this.state.eyes = this.smoothed;
    this.state.faceCenter = this.faceCenter;
    this.state.faceRadius = this.faceRadius;
    return this.state;
  }

  private readEyes(lm: NormalizedLandmark[], mapping: FrameMapping): EyeState {
    const eyes = EYE_SPECS.map((spec) => {
      const outer = mapping.videoToScreen(lm[spec.outer].x, lm[spec.outer].y);
      const inner = mapping.videoToScreen(lm[spec.inner].x, lm[spec.inner].y);
      const top = mapping.videoToScreen(lm[spec.top].x, lm[spec.top].y);
      const bottom = mapping.videoToScreen(lm[spec.bottom].x, lm[spec.bottom].y);
      const iris = mapping.videoToScreen(lm[spec.iris].x, lm[spec.iris].y);

      const width = Math.max(0.012, dist(outer, inner));
      const height = dist(top, bottom);
      const ringRadius = spec.irisRing.reduce(
        (sum, idx) => sum + dist(iris, mapping.videoToScreen(lm[idx].x, lm[idx].y)),
        0,
      ) / spec.irisRing.length;

      return {
        center: { x: (outer.x + inner.x) * 0.5, y: (outer.y + inner.y) * 0.5 },
        width,
        height,
        angle: Math.atan2(inner.y - outer.y, inner.x - outer.x),
        irisCenter: iris,
        irisRadius: clamp(ringRadius, width * 0.16, width * 0.42),
        openness: clamp(height / width, 0, 1),
      };
    }) as [EyeLandmark, EyeLandmark];

    const forehead = mapping.videoToScreen(lm[10].x, lm[10].y);
    const chin = mapping.videoToScreen(lm[152].x, lm[152].y);
    return {
      present: true,
      confidence: 1,
      eyes,
      faceCenter: { x: (forehead.x + chin.x) * 0.5, y: (forehead.y + chin.y) * 0.5 },
      faceRadius: clamp(dist(forehead, chin) * 0.6, 0.06, 0.5),
    };
  }

  private async switchToCpu(): Promise<void> {
    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
      const cpu = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      this.landmarker?.close();
      this.landmarker = cpu;
      this.delegate = 'CPU';
      this.lastDetectTs = -1;
    } catch (err) {
      console.warn('Could not switch face detection to CPU delegate', err);
    }
  }

  reset(): void {
    this.lastSeenPerf = 0;
    this.lastDetectTs = -1;
    this.confidence = 0;
    this.smoothed = [defaultEye(), defaultEye()];
    this.state.present = false;
    this.state.confidence = 0;
  }
}

function lerpVec(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
