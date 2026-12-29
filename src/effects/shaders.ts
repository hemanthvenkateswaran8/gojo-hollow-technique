import * as THREE from 'three';

const NOISE = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = p * 2.03 + vec2(13.7, 7.3);
    a *= 0.5;
  }
  return v;
}
`;

/** Full-screen quad vertex shader (plane geometry with uv 0..1). */
export const QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** Video backdrop with purple room spill, heat distortion, desaturation & motion blur. */
export const BACKGROUND_FRAG = /* glsl */ `
${NOISE}
uniform sampler2D uVideo;
uniform vec2 uResolution;
uniform float uVideoAspect;
uniform float uScreenAspect;
uniform float uMirror;
uniform vec2 uShake;
uniform float uPurpleTint;
uniform float uPurpleSpill;
uniform vec2 uPurpleCenter;
uniform float uPurpleRadius;
uniform float uDesaturate;
uniform float uMotionBlur;
uniform vec2 uBlurDir;
uniform vec2 uHeatCenter;
uniform float uHeatRadius;
uniform float uHeatStrength;
uniform float uTime;
uniform float uExposure;

vec2 screenToVideoUv(vec2 world) {
  float s = max(uScreenAspect / uVideoAspect, 1.0);
  float x = uMirror > 0.5 ? -world.x : world.x;
  float u = x / (uVideoAspect * s) + 0.5;
  float v = 0.5 + world.y / s;
  return vec2(u, v);
}

void main() {
  vec2 world = vec2(
    (gl_FragCoord.x / uResolution.x - 0.5) * uScreenAspect,
    gl_FragCoord.y / uResolution.y - 0.5
  ) - uShake;

  // Heat refraction around the energy sphere.
  vec2 d = world - uHeatCenter;
  float r = length(d);
  float heatMask = smoothstep(uHeatRadius, 0.0, r) * uHeatStrength;
  float shimmer = fbm(world * 26.0 - vec2(0.0, uTime * 5.0)) - 0.5;
  float shimmer2 = fbm(world * 19.0 + vec2(uTime * 3.7, 0.0)) - 0.5;
  world += normalize(d + vec2(1e-5)) * shimmer * 0.032 * heatMask;
  world += vec2(-d.y, d.x) * shimmer2 * 0.09 * heatMask;

  float s = max(uScreenAspect / uVideoAspect, 1.0);
  float mirrorSign = uMirror > 0.5 ? -1.0 : 1.0;
  vec2 uv = screenToVideoUv(world);

  vec3 col = texture2D(uVideo, clamp(uv, 0.001, 0.999)).rgb;

  // Directional motion blur on impact.
  if (uMotionBlur > 0.0005) {
    vec2 stepUv = vec2(mirrorSign, 1.0) * uBlurDir / vec2(uVideoAspect * s, s) * uMotionBlur;
    vec3 acc = col;
    for (int i = 1; i <= 4; i++) {
      float w = 1.0 - float(i) / 5.0;
      acc += texture2D(uVideo, clamp(uv + stepUv * float(i), 0.001, 0.999)).rgb * w;
      acc += texture2D(uVideo, clamp(uv - stepUv * float(i), 0.001, 0.999)).rgb * w;
    }
    col = acc / 5.0;
  }

  // Purple light spilled onto the hand and room.
  float handGlow = exp(-dot(d, d) / max(1e-5, uPurpleRadius * uPurpleRadius));
  float wash = clamp(uPurpleTint + handGlow * uPurpleSpill, 0.0, 1.0);
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  vec3 lit = col * vec3(0.84, 0.56, 1.32) + vec3(0.16, 0.025, 0.30) * (0.35 + luma);
  col = mix(col, lit, wash);

  // Brief desaturation before/around the impact burst.
  col = mix(col, vec3(luma) * vec3(0.98, 0.94, 1.04), uDesaturate);
  col *= uExposure;

  gl_FragColor = vec4(col, 1.0);
}
`;

/** White-hot core, flickering saturated shell and soft halo. Additive. */
export const ORB_FRAG = /* glsl */ `
${NOISE}
uniform vec3 uColor;
uniform float uTime;
uniform float uIntensity;
uniform float uSeed;
uniform float uCoreSize;
varying vec2 vUv;

void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  float a = atan(p.y, p.x);
  if (r > 1.0) discard;

  float n = fbm(vec2(a * 2.2 + uTime * 1.8 + uSeed, r * 4.5 - uTime * 2.6 + uSeed));
  float flicker = 0.88 + 0.12 * sin(uTime * 27.0 + uSeed * 9.0);
  float edge = 0.60 + (n - 0.5) * 0.32;

  float shell = smoothstep(edge + 0.16, edge * 0.45, r) * (0.75 + 0.55 * n);
  float halo = exp(-r * 3.1) * 0.62;
  float core = exp(-pow(r / max(0.04, uCoreSize), 2.0)) * 3.2;
  float wisps = pow(max(0.0, sin(a * 7.0 + n * 8.0 - uTime * 5.0)), 3.0)
              * smoothstep(1.0, 0.25, r) * 0.85;

  vec3 col = uColor * (shell * 1.9 + halo * 0.9 + wisps * 1.1) * flicker;
  col += vec3(1.0, 0.97, 1.0) * core * 1.35;
  float fade = smoothstep(1.0, 0.7, r);
  gl_FragColor = vec4(col * uIntensity * fade, 1.0);
}
`;

/** Soft colored wash along an extended finger. Additive. */
export const FINGER_FRAG = /* glsl */ `
${NOISE}
uniform vec3 uColor;
uniform float uTime;
uniform float uIntensity;
uniform float uSeed;
varying vec2 vUv;

void main() {
  float rx = (vUv.x - 0.5) * 2.0;
  float ry = vUv.y;
  float n = vnoise(vec2(ry * 9.0 - uTime * 3.0, uSeed));
  float across = exp(-rx * rx * (3.6 + n * 1.5));
  float along = smoothstep(0.0, 0.35, ry) * (0.35 + 0.65 * smoothstep(0.2, 1.0, ry));
  // White-hot pooling near the fingertip.
  float tip = exp(-pow((ry - 0.95) / 0.28, 2.0)) * exp(-rx * rx * 2.5);
  vec3 col = uColor * across * along * 0.72 + vec3(1.0, 0.94, 1.0) * tip * 0.55;
  gl_FragColor = vec4(col * uIntensity, 1.0);
}
`;

/** Dynamic light-trail ribbon: aColor + aAlpha + aUv attributes. Additive. */
export const RIBBON_VERT = /* glsl */ `
attribute vec3 aColor;
attribute float aAlpha;
attribute vec2 aUv;
varying vec3 vColor;
varying float vAlpha;
varying vec2 vUv;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vUv = aUv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const RIBBON_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
varying vec2 vUv;
void main() {
  float x = (vUv.x - 0.5) * 2.0;
  float body = pow(max(0.0, 1.0 - abs(x)), 1.7);
  float core = exp(-x * x * 14.0);
  vec3 col = vColor * body * 1.65 + vec3(1.0, 0.95, 1.0) * core * 0.85;
  gl_FragColor = vec4(col * vAlpha, 1.0);
}
`;

/** White-violet fusion flash. Additive. */
export const FLASH_FRAG = /* glsl */ `
${NOISE}
uniform float uIntensity;
uniform float uRadius;
varying vec2 vUv;
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  float n = fbm(p * 3.5 + vec2(0.0, uIntensity * 2.0));
  float mask = smoothstep(uRadius, 0.0, r * (0.9 + 0.2 * n));
  vec3 col = mix(vec3(0.62, 0.34, 1.0), vec3(1.0, 0.98, 1.0), exp(-r * r * 7.0));
  gl_FragColor = vec4(col * mask * uIntensity, 1.0);
}
`;

/** Swirling purple vortex with spiral arms. Additive. */
export const VORTEX_FRAG = /* glsl */ `
${NOISE}
uniform float uTime;
uniform float uIntensity;
uniform float uProgress;
varying vec2 vUv;

void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  if (r > 1.0) discard;
  float a = atan(p.y, p.x);

  float twist = a + (5.5 + uProgress * 4.0) / (r + 0.22) - uTime * 5.2;
  float n = fbm(vec2(twist * 1.3, r * 5.0 - uTime * 2.4));
  float arms = sin(twist * 3.0 + n * 3.2);
  float fine = sin(twist * 7.0 - n * 4.0);
  float filaments = pow(max(0.0, arms), 3.0) + 0.35 * pow(max(0.0, fine), 5.0);
  float envelope = smoothstep(1.0, 0.16, r) * smoothstep(0.0, 0.06, r);
  float scale = mix(0.65, 1.0, uProgress);
  float core = exp(-pow(r / (0.16 * scale), 2.0)) * 3.4;

  vec3 purple = mix(vec3(0.32, 0.06, 0.85), vec3(0.90, 0.62, 1.0), filaments);
  vec3 col = purple * filaments * envelope * 2.3 + vec3(0.95, 0.82, 1.0) * core;
  gl_FragColor = vec4(col * uIntensity, 1.0);
}
`;

/** Tilting accretion-style energy disc. Additive. */
export const DISC_FRAG = /* glsl */ `
${NOISE}
uniform float uTime;
uniform float uIntensity;
varying vec2 vUv;

void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  if (r > 1.0) discard;
  float a = atan(p.y, p.x);
  float swirl = fbm(vec2(a * 2.0 + 3.0 / (r + 0.2) - uTime * 4.0, r * 7.0));
  float rim = exp(-pow((r - 0.86) / 0.10, 2.0)) * (0.7 + 0.6 * swirl);
  float bands = pow(max(0.0, sin(a * 5.0 + 7.0 / (r + 0.18) - uTime * 6.0)), 3.0)
              * smoothstep(1.0, 0.3, r) * smoothstep(0.18, 0.45, r);
  float body = smoothstep(0.95, 0.25, r) * (0.18 + 0.35 * swirl);
  vec3 col = vec3(0.58, 0.20, 1.0) * (body + bands * 1.3)
           + vec3(0.92, 0.72, 1.0) * rim * 1.8;
  gl_FragColor = vec4(col * uIntensity, 1.0);
}
`;

/** Expanding faint shockwave ring. Additive. */
export const RING_FRAG = /* glsl */ `
${NOISE}
uniform vec3 uColor;
uniform float uRadius;
uniform float uWidth;
uniform float uIntensity;
uniform float uTime;
varying vec2 vUv;

void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float a = atan(p.y, p.x);
  float wobble = (vnoise(vec2(a * 5.0, uTime * 2.0)) - 0.5) * 0.012;
  float r = length(p) + wobble;
  float ring = exp(-pow((r - uRadius) / max(0.004, uWidth), 2.0));
  float halo = exp(-pow((r - uRadius) / max(0.02, uWidth * 4.0), 2.0)) * 0.25;
  gl_FragColor = vec4(uColor * (ring + halo) * uIntensity, 1.0);
}
`;

/** Huge purple impact burst with light rays. Additive. */
export const BURST_FRAG = /* glsl */ `
${NOISE}
uniform float uTime;
uniform float uIntensity;
uniform float uProgress;
varying vec2 vUv;

void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  float a = atan(p.y, p.x);
  float rays = pow(max(0.0, sin(a * 14.0 + fbm(vec2(a * 3.0, uTime)) * 5.0)), 5.0);
  float spikes = pow(max(0.0, sin(a * 29.0 - uTime * 1.4)), 11.0);
  float reach = mix(0.45, 1.25, smoothstep(0.0, 0.35, uProgress));
  float rayMask = (rays * 1.3 + spikes * 0.9) * exp(-r / reach) * smoothstep(0.02, 0.12, r);
  float core = exp(-pow(r / mix(0.18, 0.55, uProgress), 2.0)) * 2.4;
  float cloud = fbm(p * 4.0 - vec2(0.0, uTime * 1.5)) * exp(-r * 2.0) * 0.9;
  vec3 col = vec3(0.55, 0.22, 1.0) * (rayMask * 2.2 + cloud)
           + vec3(0.88, 0.66, 1.0) * core;
  col += vec3(1.0, 0.94, 1.0) * exp(-r * r * 20.0) * 1.6;
  gl_FragColor = vec4(col * uIntensity, 1.0);
}
`;

/** Soft additive spark particles (Points). */
export const SPARK_VERT = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize;
}
`;

export const SPARK_FRAG = /* glsl */ `
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float r = length(p) * 2.0;
  if (r > 1.0) discard;
  float core = exp(-r * r * 6.0);
  float halo = pow(1.0 - r, 2.0) * 0.45;
  gl_FragColor = vec4((vColor * halo + vec3(1.0) * core * 0.7) * vAlpha, 1.0);
}
`;

/** Dark flying debris shards (normal blending, over video, under glows). */
export const DEBRIS_VERT = /* glsl */ `
attribute vec3 aColor;
varying vec3 vColor;
void main() {
  vColor = aColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const DEBRIS_FRAG = /* glsl */ `
varying vec3 vColor;
void main() {
  gl_FragColor = vec4(vColor, 0.92);
}
`;

/** Final film grain + subtle chromatic aberration + vignette pass. */
export const FINAL_PASS_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uGrain: { value: 0.045 },
    uVignette: { value: 0.28 },
    uChroma: { value: 0.0015 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    ${NOISE}
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform vec2 uResolution;
    uniform float uGrain;
    uniform float uVignette;
    uniform float uChroma;
    varying vec2 vUv;
    void main() {
      vec2 fromCenter = vUv - 0.5;
      float edge = dot(fromCenter, fromCenter);
      vec2 shift = fromCenter * uChroma * (0.4 + edge * 3.0);
      vec3 col;
      col.r = texture2D(tDiffuse, clamp(vUv + shift, 0.0, 1.0)).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, clamp(vUv - shift, 0.0, 1.0)).b;

      float grain = hash21(vUv * uResolution + fract(uTime * 31.7) * 137.0) - 0.5;
      col += grain * uGrain;
      col *= 1.0 - uVignette * edge * 1.6;
      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
};
