export interface Vec2 {
  x: number;
  y: number;
}

export function vec2(x = 0, y = 0): Vec2 {
  return { x, y };
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpVec(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Maps normalized video coordinates (MediaPipe convention: y=0 top, y=1 bottom)
 * to the orthographic world space used by the renderer:
 *   x in [-screenAspect/2, +screenAspect/2], y in [-0.5, +0.5] (y up).
 *
 * Uses a "cover" crop so the video always fills the portrait viewport, matching
 * the background shader's screenToVideoUv() exactly.
 */
export class FrameMapping {
  screenAspect = 9 / 16;
  videoAspect = 9 / 16;
  mirror = false;
  private scale = 1;

  update(screenW: number, screenH: number, videoW: number, videoH: number, mirror: boolean): void {
    this.screenAspect = screenW / Math.max(1, screenH);
    this.videoAspect = videoW / Math.max(1, videoH);
    this.mirror = mirror;
    this.scale = Math.max(this.screenAspect / this.videoAspect, 1);
  }

  /** Normalized raw video landmark -> world coordinate. */
  videoToScreen(nx: number, ny: number): Vec2 {
    let x = (nx - 0.5) * this.videoAspect * this.scale;
    const y = (0.5 - ny) * this.scale;
    if (this.mirror) x = -x;
    return { x, y };
  }

  /** World coordinate -> normalized raw video coordinate. */
  screenToVideo(sx: number, sy: number): Vec2 {
    const x = this.mirror ? -sx : sx;
    return {
      x: x / (this.videoAspect * this.scale) + 0.5,
      y: 0.5 - sy / this.scale,
    };
  }
}
