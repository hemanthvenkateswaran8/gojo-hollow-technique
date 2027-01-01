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

/**
 * Clean, normal camera backdrop. No tint, wash, desaturation, blur or shine —
 * every object in the room stays true to the camera feed. Only shake is applied
 * at the moment of the purple blast.
 */
export const BACKGROUND_FRAG = /* glsl */ `
uniform sampler2D uVideo;
uniform vec2 uResolution;
uniform float uVideoAspect;
uniform float uScreenAspect;
uniform float uMirror;
uniform vec2 uShake;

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
  vec2 uv = screenToVideoUv(world);
  gl_FragColor = vec4(texture2D(uVideo, clamp(uv, 0.001, 0.999)).rgb, 1.0);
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
  float core = exp(-pow(r / max(0.04, uCoreSize), 2.0)) * 2.2;
  float wisps = pow(max(0.0, sin(a * 7.0 + n * 8.0 - uTime * 5.0)), 3.0)
              * smoothstep(1.0, 0.25, r) * 0.85;

  vec3 col = uColor * (shell * 1.4 + halo * 0.6 + wisps * 0.8) * flicker;
  col += vec3(1.0, 0.97, 1.0) * core * 1.0;
  float fade = smoothstep(1.0, 0.7, r);
  gl_FragColor = vec4(col * uIntensity * fade, 1.0);
}
`;

/**
 * Six Eyes: crystalline ice-blue iris, luminous blue reflections, sharp
 * electric-blue lash rim and a tight local glow. Additive, clipped to the eye.
 */
export const SIX_EYES_FRAG = /* glsl */ `
${NOISE}
uniform float uTime;
uniform float uIntensity;
uniform float uOpenness;
uniform float uEyeWidth;
uniform float uEyeHeight;
uniform vec2 uIrisOffset;
uniform float uIrisRadius;
varying vec2 vUv;

void main() {
  // Local coordinates in world units (the quad is rotated with the eye).
  vec2 p = (vUv - 0.5) * vec2(uEyeWidth * 1.65, uEyeHeight * 2.6);
  float hw = max(0.004, uEyeWidth * 0.5);
  float hh = max(0.002, uEyeHeight * 0.5);
  float nx = p.x / hw;
  if (abs(nx) > 1.08) discard;

  // Almond eyelid opening: lids pinch toward the two corners.
  float lid = hh * pow(max(0.0, 1.0 - nx * nx), 0.72);
  float eyeMask = smoothstep(1.08, 0.84, abs(p.y) / max(lid, 1e-5))
                * smoothstep(1.04, 0.92, abs(nx));

  // Iris in eye-local space, clipped by the eyelids.
  vec2 ip = p - uIrisOffset;
  float ir = length(ip) / max(uIrisRadius, 0.001);
  float ia = atan(ip.y, ip.x);
  float n = fbm(vec2(ia * 4.5 + uTime * 0.35, ir * 5.5 - uTime * 0.5));

  // Crystalline radial facets, fine iris fibres and concentric catch-rings.
  float fibres = pow(max(0.0, sin(ia * 46.0 + n * 9.0)), 3.0);
  float crystal = pow(max(0.0, sin(ia * 22.0 + floor(ir * 5.0) * 1.4 + n * 5.0)), 6.0);
  float facets = smoothstep(0.35, 0.95, n) * (0.4 + 0.6 * fibres);
  float limbal = exp(-pow((ir - 0.94) / 0.09, 2.0));
  float corona = exp(-pow((ir - 1.02) / 0.30, 2.0));
  float pupil = smoothstep(0.32, 0.18, ir);
  float irisMask = smoothstep(1.06, 0.88, ir) * eyeMask;

  vec3 deepBlue = vec3(0.05, 0.34, 1.0);
  vec3 iceBlue = vec3(0.34, 0.86, 1.0);
  vec3 whiteBlue = vec3(0.88, 0.98, 1.0);
  vec3 irisCol = mix(deepBlue, iceBlue, clamp(fibres * 0.75 + facets * 0.85, 0.0, 1.0));
  irisCol += whiteBlue * crystal * 0.85;
  irisCol += iceBlue * (limbal * 0.9 + corona * 0.65);
  irisCol *= 1.0 - pupil * 0.68;

  // Two sharp luminous reflections on the cornea.
  vec2 g1 = ip - uIrisRadius * vec2(-0.34, 0.38);
  float glint1 = exp(-dot(g1, g1) / max(1e-6, pow(uIrisRadius * 0.22, 2.0)));
  vec2 g2 = ip - uIrisRadius * vec2(0.36, -0.28);
  float glint2 = exp(-dot(g2, g2) / max(1e-6, pow(uIrisRadius * 0.13, 2.0)));

  // Faint icy luminosity across the sclera.
  float sclera = eyeMask * (1.0 - smoothstep(0.95, 1.10, ir)) * 0.20;

  // Detailed electric-blue lash line with crackling energy.
  float lidEdge = exp(-pow((abs(p.y) - lid) / max(hh * 0.16, 0.0007), 2.0))
                * smoothstep(1.02, 0.85, abs(nx));
  float upper = lidEdge * smoothstep(-hh * 0.15, hh * 0.35, p.y);
  float lashes = pow(max(0.0, sin(nx * 34.0 + n * 4.0)), 5.0) * upper;
  float crackle = vnoise(vec2(nx * 16.0 + uTime * 3.5, p.y * 180.0));

  vec3 col = irisCol * irisMask * 1.55
           + iceBlue * sclera
           + whiteBlue * (glint1 * 1.5 + glint2 * 0.9) * irisMask
           + mix(iceBlue, whiteBlue, 0.45) * (upper * 1.25 + lashes * 1.1 + lidEdge * 0.30)
             * (0.7 + 0.5 * crackle);

  // Tight electric-blue aura just around the eye.
  float halo = exp(-dot(p, p) / max(1e-6, hw * hw * 0.85)) * 0.24;
  col += deepBlue * halo;

  float blink = smoothstep(0.07, 0.24, uOpenness);
  float flicker = 0.94 + 0.06 * sin(uTime * 13.0);
  gl_FragColor = vec4(col * uIntensity * blink * flicker, 1.0);
}
`;

/** Ethereal electric-blue cursed-energy aura swirling around the face. Additive. */
export const EYE_AURA_FRAG = /* glsl */ `
${NOISE}
uniform float uTime;
uniform float uIntensity;
varying vec2 vUv;

void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  if (r > 1.0) discard;
  float a = atan(p.y, p.x);
  float n = fbm(vec2(a * 3.0 + uTime * 0.35, r * 5.0 - uTime * 0.55));
  float wisps = pow(max(0.0, sin(a * 7.0 + n * 6.0 - uTime * 1.3)), 4.0);
  float halo = exp(-r * r * 3.4) * (0.30 + 0.45 * n);
  float arc = exp(-pow((r - 0.60 - 0.05 * sin(a * 5.0 + uTime)) / 0.10, 2.0)) * wisps;
  vec3 col = mix(vec3(0.05, 0.34, 1.0), vec3(0.42, 0.90, 1.0), wisps)
           * (halo * 0.55 + arc * 0.95);
  gl_FragColor = vec4(col * uIntensity * smoothstep(1.0, 0.75, r), 1.0);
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
  vec3 col = vColor * body * 1.2 + vec3(1.0, 0.95, 1.0) * core * 0.55;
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
  float reach = mix(0.14, 0.34, smoothstep(0.0, 0.35, uProgress));
  float rayMask = (rays * 1.25 + spikes * 0.85) * exp(-r / reach)
                * smoothstep(0.02, 0.12, r) * smoothstep(0.95, 0.2, r);
  float core = exp(-pow(r / mix(0.10, 0.24, uProgress), 2.0)) * 1.5;
  float cloud = fbm(p * 4.0 - vec2(0.0, uTime * 1.5)) * exp(-r * 7.0) * 0.6;
  vec3 col = vec3(0.55, 0.22, 1.0) * (rayMask * 1.35 + cloud * 0.65)
           + vec3(0.88, 0.66, 1.0) * core * 0.65;
  col += vec3(1.0, 0.94, 1.0) * exp(-r * r * 20.0) * 0.9;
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

/**
 * Composites the bloomed FX layer over the untouched camera feed.
 * Only the three major technique colours (red, blue and purple) get a
 * vibrance lift; the background keeps its normal colour and exposure.
 */
export const COMPOSITE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    tFx: { value: null },
    uHighlight: { value: 1.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tFx;
    uniform float uHighlight;
    varying vec2 vUv;

    // Gentle shoulder keeps bright energy saturated and stops large blasts
    // from washing out the camera feed.
    vec3 softShoulder(vec3 c) {
      return (vec3(1.0) - exp(-c * 0.9)) * 0.78;
    }

    void main() {
      vec3 camera = texture2D(tDiffuse, vUv).rgb;
      vec3 fx = max(texture2D(tFx, vUv).rgb - vec3(0.02), vec3(0.0));
      float strength = max(fx.r, max(fx.g, fx.b));

      // Red, blue and purple all have red or blue above green; white-hot cores
      // have near-zero chroma and stay neutral.
      float mx = strength;
      float mn = min(fx.r, min(fx.g, fx.b));
      float chroma = mx - mn;
      float majorHue = max(fx.r, fx.b) - fx.g;
      float majorMask = smoothstep(0.015, 0.14, majorHue) * smoothstep(0.01, 0.10, chroma);

      // Discard the faint wide halo so distant objects keep their exact camera
      // colour/exposure; only strong local red/blue/purple energy and hot cores
      // are added over the normal feed.
      float gate = smoothstep(0.05, 0.24, strength);
      float neutralCore = smoothstep(0.35, 0.85, strength);
      fx *= gate * mix(0.12 + 0.88 * neutralCore, 1.0, majorMask);

      vec3 vibrant = mix(vec3(mx), fx, 1.0 + 0.22 * uHighlight);
      fx = mix(fx, vibrant, majorMask);

      gl_FragColor = vec4(camera + softShoulder(fx), 1.0);
    }
  `,
};
