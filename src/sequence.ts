import { clamp, lerpVec, type Vec2 } from './geometry';
import type { HandState } from './tracking';

export type Phase = 'charge' | 'orbit' | 'fusion' | 'sphere' | 'launch' | 'impact' | 'fade';

export const PHASE_DURATIONS: Record<Exclude<Phase, 'charge'>, number> = {
  orbit: 0.65,
  fusion: 0.65,
  sphere: 1.0,
  launch: 0.55,
  impact: 1.05,
  fade: 0.6,
};

const ORDER: Exclude<Phase, 'charge'>[] = ['orbit', 'fusion', 'sphere', 'launch', 'impact', 'fade'];

export interface SequenceSnapshot {
  phase: Phase;
  /** 0..1 progress within the current phase (0 during charge). */
  phaseT: number;
  /** Seconds since trigger (0 during charge). */
  elapsed: number;
  /** Frozen midpoint of the two fingertips at trigger. */
  anchor: Vec2;
  /** Positions of the fingertips at trigger, used to start the orbit. */
  startIndex: Vec2;
  startMiddle: Vec2;
  armed: boolean;
}

export class FusionSequence {
  apartThreshold = 0.45;
  togetherThreshold = 0.25;

  private phase: Phase = 'charge';
  private elapsed = 0;
  private phaseStart = 0;
  private anchor: Vec2 = { x: 0, y: -0.05 };
  private startIndex: Vec2 = { x: -0.05, y: 0 };
  private startMiddle: Vec2 = { x: 0.05, y: 0 };
  private armed = false;
  private chargeMid: Vec2 = { x: 0, y: -0.05 };
  private hasChargeMid = false;

  get snapshot(): SequenceSnapshot {
    const phaseT =
      this.phase === 'charge'
        ? 0
        : clamp((this.elapsed - this.phaseStart) / PHASE_DURATIONS[this.phase], 0, 1);
    return {
      phase: this.phase,
      phaseT,
      elapsed: this.elapsed,
      anchor: this.anchor,
      startIndex: this.startIndex,
      startMiddle: this.startMiddle,
      armed: this.armed,
    };
  }

  get isCharging(): boolean {
    return this.phase === 'charge';
  }

  /** Smoothly tracked midpoint used for charging orbs before trigger. */
  get chargePosition(): Vec2 {
    return this.chargeMid;
  }

  update(dt: number, hand: HandState): SequenceSnapshot {
    if (this.phase === 'charge') {
      if (hand.present) {
        const mid: Vec2 = {
          x: (hand.indexTip.x + hand.middleTip.x) * 0.5,
          y: (hand.indexTip.y + hand.middleTip.y) * 0.5,
        };
        this.chargeMid = this.hasChargeMid ? lerpVec(this.chargeMid, mid, 0.4) : mid;
        this.hasChargeMid = true;
        this.anchor = this.chargeMid;

        if (hand.ratio > this.apartThreshold) this.armed = true;
        if (this.armed && hand.ratio < this.togetherThreshold && hand.palmSize > 0.03) {
          this.trigger(hand);
        }
      }
      return this.snapshot;
    }

    // Once triggered, the entire sequence runs to completion even if tracking drops.
    this.elapsed += Math.min(dt, 0.1);
    let start = 0;
    for (const phase of ORDER) {
      const end = start + PHASE_DURATIONS[phase];
      if (this.elapsed < end || phase === 'fade') {
        this.phase = phase;
        this.phaseStart = start;
        break;
      }
      start = end;
    }

    if (this.phase === 'fade' && this.elapsed >= start + PHASE_DURATIONS.fade) {
      this.phase = 'charge';
      this.elapsed = 0;
      // Require the hand to open past the apart threshold before rearming.
      this.armed = false;
      this.chargeMid = this.anchor;
    }
    return this.snapshot;
  }

  reset(): void {
    this.phase = 'charge';
    this.elapsed = 0;
    this.armed = false;
    this.hasChargeMid = false;
  }

  private trigger(hand: HandState): void {
    this.phase = 'orbit';
    this.elapsed = 0;
    this.phaseStart = 0;
    this.armed = false;
    this.anchor = {
      x: (hand.indexTip.x + hand.middleTip.x) * 0.5,
      y: (hand.indexTip.y + hand.middleTip.y) * 0.5,
    };
    this.startIndex = { ...hand.indexTip };
    this.startMiddle = { ...hand.middleTip };
  }
}
