import { clamp, lerp, lerpVec, type Vec2 } from './geometry';
import type { HandState } from './tracking';

/**
 * Hollow Purple sequence:
 *  charge  — Reversal Red (index) + Lapse Blue (middle) hover on the two fingers
 *  form    — fingertips meet; only red + blue spiral together into purple AT the fingers
 *  hold    — purple stays at the finger position, following the hand, until thrown
 *  launch  — throw detected; only purple streaks toward the detected throw place
 *  blast   — purple blast detonates and stays at the detected place
 *  fade    — afterglow fades back to the clean camera view
 */
export type Phase = 'charge' | 'form' | 'hold' | 'launch' | 'blast' | 'fade';

export const PHASE_DURATIONS: Record<'form' | 'launch' | 'blast' | 'fade', number> = {
  form: 0.42,
  launch: 0.34,
  blast: 1.35,
  fade: 0.45,
};

export interface SequenceSnapshot {
  phase: Phase;
  /** 0..1 progress within a timed phase; 0 during charge / hold. */
  phaseT: number;
  /** Seconds spent in the current phase. */
  elapsed: number;
  /** Live fusion position, tracking the fingertips while forming / holding purple. */
  anchor: Vec2;
  /** Frozen fingertip position at the instant of the throw. */
  launchPoint: Vec2;
  /** Detected place of throw where the purple blast detonates and stays. */
  impactPoint: Vec2;
  /** Unit vector of the detected throw. */
  throwDirection: Vec2;
  /** 0..1 condensation progress (0 in charge, 1 once purple has formed). */
  formT: number;
  /** Seconds the purple orb has remained at the fingertips. */
  holdTime: number;
  /** 0..1 throw strength, derived from hand speed; scales the blast. */
  throwPower: number;
  armed: boolean;
}

function norm(v: Vec2): Vec2 {
  const len = Math.hypot(v.x, v.y);
  return len > 1e-5 ? { x: v.x / len, y: v.y / len } : { x: 0, y: 1 };
}

export class FusionSequence {
  apartThreshold = 0.45;
  togetherThreshold = 0.25;
  /** Minimum hand speed (palm widths / second) that counts as a throw. */
  throwSpeed = 4.0;
  /** Opening the fingers past this ratio while flicking also releases the purple. */
  releaseRatio = 0.34;
  /** Viewport aspect used to keep the detected throw place on screen. */
  screenAspect = 9 / 16;

  private phase: Phase = 'charge';
  private elapsed = 0;
  private anchor: Vec2 = { x: 0, y: -0.05 };
  private launchPoint: Vec2 = { x: 0, y: 0 };
  private impactPoint: Vec2 = { x: -0.2, y: 0.25 };
  private throwDirection: Vec2 = { x: -0.6, y: 0.8 };
  private throwPower = 0.5;
  private formT = 0;
  private holdTime = 0;
  private armed = false;
  private hasAnchor = false;
  private lostTime = 0;

  get snapshot(): SequenceSnapshot {
    const phaseT =
      this.phase === 'charge' || this.phase === 'hold'
        ? 0
        : clamp(this.elapsed / PHASE_DURATIONS[this.phase], 0, 1);
    return {
      phase: this.phase,
      phaseT,
      elapsed: this.elapsed,
      anchor: { ...this.anchor },
      launchPoint: { ...this.launchPoint },
      impactPoint: { ...this.impactPoint },
      throwDirection: { ...this.throwDirection },
      formT: this.formT,
      holdTime: this.holdTime,
      throwPower: this.throwPower,
      armed: this.armed,
    };
  }

  get isCharging(): boolean {
    return this.phase === 'charge';
  }

  update(dt: number, hand: HandState): SequenceSnapshot {
    const step = Math.min(dt, 0.1);
    const mid: Vec2 = {
      x: (hand.indexTip.x + hand.middleTip.x) * 0.5,
      y: (hand.indexTip.y + hand.middleTip.y) * 0.5,
    };

    if (hand.present) {
      this.lostTime = 0;
    } else {
      this.lostTime += step;
    }

    switch (this.phase) {
      case 'charge':
        this.updateCharge(hand, mid);
        break;
      case 'form':
        this.updateForm(step, hand, mid);
        break;
      case 'hold':
        this.updateHold(step, hand, mid);
        break;
      case 'launch':
        this.elapsed += step;
        if (this.elapsed >= PHASE_DURATIONS.launch) this.enter('blast');
        break;
      case 'blast':
        this.elapsed += step;
        if (this.elapsed >= PHASE_DURATIONS.blast) this.enter('fade');
        break;
      case 'fade':
        this.elapsed += step;
        if (this.elapsed >= PHASE_DURATIONS.fade) {
          this.phase = 'charge';
          this.elapsed = 0;
          this.formT = 0;
          this.holdTime = 0;
          this.armed = false;
        }
        break;
    }
    return this.snapshot;
  }

  reset(): void {
    this.phase = 'charge';
    this.elapsed = 0;
    this.formT = 0;
    this.holdTime = 0;
    this.armed = false;
    this.hasAnchor = false;
    this.lostTime = 0;
  }

  private enter(phase: Phase): void {
    this.phase = phase;
    this.elapsed = 0;
  }

  private updateCharge(hand: HandState, mid: Vec2): void {
    if (!hand.present) return;
    this.anchor = this.hasAnchor ? lerpVec(this.anchor, mid, 0.45) : mid;
    this.hasAnchor = true;

    // Must open past apartThreshold once before the two fingers can fuse again.
    if (hand.ratio > this.apartThreshold) this.armed = true;
    if (this.armed && hand.ratio < this.togetherThreshold && hand.palmSize > 0.03) {
      this.armed = false;
      this.formT = 0;
      this.holdTime = 0;
      this.anchor = mid;
      this.enter('form');
    }
  }

  private updateForm(dt: number, hand: HandState, mid: Vec2): void {
    this.elapsed += dt;
    this.formT = clamp(this.elapsed / PHASE_DURATIONS.form, 0, 1);
    if (hand.present) this.anchor = lerpVec(this.anchor, mid, 0.5);

    // Fingers opened again before purple condensed: go back to charge, rearm.
    if (hand.present && hand.ratio > this.apartThreshold) {
      this.phase = 'charge';
      this.elapsed = 0;
      this.formT = 0;
      this.armed = true;
      return;
    }
    if (this.formT >= 1) {
      this.holdTime = 0;
      this.enter('hold');
    }
  }

  private updateHold(dt: number, hand: HandState, mid: Vec2): void {
    this.elapsed += dt;
    this.holdTime += dt;
    if (hand.present) {
      // Purple follows the two-finger position until the hand throws.
      this.anchor = lerpVec(this.anchor, mid, 0.42);
      if (this.holdTime > 0.14) {
        const throwDir = this.detectThrow(hand, mid);
        if (throwDir) this.launch(throwDir, hand);
      }
    } else if (this.lostTime > 0.45) {
      // No phantom throw when the hand simply leaves the frame; fade the
      // purple away at the last known finger position.
      this.impactPoint = { ...this.anchor };
      this.enter('fade');
    }
  }

  /** Detects a throw: a directional hand swing or releasing the two fingers. */
  private detectThrow(hand: HandState, mid: Vec2): Vec2 | null {
    const speed = hand.normalizedSpeed;
    const swung = speed >= this.throwSpeed;
    // Releasing the V always fires; a partial spread fires on a small flick.
    const released = hand.ratio > this.releaseRatio
      && (speed >= this.throwSpeed * 0.35 || hand.ratio > this.apartThreshold);
    if (!swung && !released) return null;

    // Throw direction comes from the actual hand motion; pointing is the fallback.
    if (speed > 0.5) return norm(hand.velocity);
    return norm({ x: mid.x - hand.wrist.x, y: mid.y - hand.wrist.y });
  }

  /** Launches the purple along the throw vector and locates its blast point. */
  private launch(dir: Vec2, hand: HandState): void {
    this.launchPoint = { ...this.anchor };
    this.throwDirection = dir;
    this.throwPower = clamp((hand.normalizedSpeed - 2.0) / 18.0, 0.15, 1);

    const exitT = this.rayToViewEdge(this.launchPoint, dir);
    const reach = lerp(0.34, 1.05, this.throwPower);
    const travel = Math.min(exitT, reach);
    const bounds = this.viewBounds();
    this.impactPoint = {
      x: clamp(this.launchPoint.x + dir.x * travel, -bounds.halfW, bounds.halfW),
      y: clamp(this.launchPoint.y + dir.y * travel, -bounds.halfH, bounds.halfH),
    };
    this.enter('launch');
  }

  private viewBounds(): { halfW: number; halfH: number } {
    return {
      halfW: Math.max(0.12, this.screenAspect * 0.5 - 0.11),
      halfH: 0.5 - 0.13,
    };
  }

  /** Distance along dir from origin to the inset viewport edge, so the blast stays visible. */
  private rayToViewEdge(origin: Vec2, dir: Vec2): number {
    const { halfW, halfH } = this.viewBounds();
    let best = 1.4;
    if (dir.x > 1e-5) best = Math.min(best, (halfW - origin.x) / dir.x);
    else if (dir.x < -1e-5) best = Math.min(best, (-halfW - origin.x) / dir.x);
    if (dir.y > 1e-5) best = Math.min(best, (halfH - origin.y) / dir.y);
    else if (dir.y < -1e-5) best = Math.min(best, (-halfH - origin.y) / dir.y);
    return clamp(best, 0.16, 1.4);
  }
}
