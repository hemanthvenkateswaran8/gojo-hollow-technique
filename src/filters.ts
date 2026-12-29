import type { Vec2 } from './geometry';

class LowPassFilter {
  private value = 0;
  private initialized = false;

  filter(x: number, alpha: number): number {
    if (!this.initialized) {
      this.value = x;
      this.initialized = true;
      return x;
    }
    this.value = alpha * x + (1 - alpha) * this.value;
    return this.value;
  }

  reset(): void {
    this.initialized = false;
  }
}

/**
 * One Euro filter: low jitter when still, low lag when moving fast.
 * https://gery.casiez.net/1euro/
 */
export class OneEuroFilter {
  private readonly xFilter = new LowPassFilter();
  private readonly dxFilter = new LowPassFilter();
  private prevRaw = 0;
  private initialized = false;

  constructor(
    private minCutoff = 1.4,
    private beta = 0.045,
    private dCutoff = 1.0,
  ) {}

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(value: number, dt: number): number {
    const safeDt = Math.min(0.1, Math.max(1 / 240, dt));
    if (!this.initialized) {
      this.prevRaw = value;
      this.initialized = true;
      return this.xFilter.filter(value, 1);
    }
    const derivative = (value - this.prevRaw) / safeDt;
    this.prevRaw = value;
    const edx = this.dxFilter.filter(derivative, this.alpha(this.dCutoff, safeDt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    return this.xFilter.filter(value, this.alpha(cutoff, safeDt));
  }

  reset(): void {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.initialized = false;
  }
}

export class OneEuroVec2 {
  private readonly x: OneEuroFilter;
  private readonly y: OneEuroFilter;

  constructor(minCutoff = 1.4, beta = 0.045, dCutoff = 1.0) {
    this.x = new OneEuroFilter(minCutoff, beta, dCutoff);
    this.y = new OneEuroFilter(minCutoff, beta, dCutoff);
  }

  filter(v: Vec2, dt: number): Vec2 {
    return { x: this.x.filter(v.x, dt), y: this.y.filter(v.y, dt) };
  }

  reset(): void {
    this.x.reset();
    this.y.reset();
  }
}
