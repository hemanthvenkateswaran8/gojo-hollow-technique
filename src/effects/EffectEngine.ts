import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { EyeState } from '../eyes';
import { clamp, lerp, lerpVec, smoothstep, type FrameMapping, type Vec2 } from '../geometry';
import type { SequenceSnapshot } from '../sequence';
import type { HandState } from '../tracking';
import { Ribbon } from './ribbon';
import {
  BACKGROUND_FRAG,
  BURST_FRAG,
  COMPOSITE_SHADER,
  DEBRIS_FRAG,
  DEBRIS_VERT,
  DISC_FRAG,
  EYE_AURA_FRAG,
  FLASH_FRAG,
  FINGER_FRAG,
  ORB_FRAG,
  QUAD_VERT,
  RING_FRAG,
  SIX_EYES_FRAG,
  SPARK_FRAG,
  SPARK_VERT,
  VORTEX_FRAG,
} from './shaders';

// The three major technique colours: Reversal Red, Lapse Blue, Hollow Purple,
// plus the ice-blue Six Eyes palette.
const RED = new THREE.Color(1.0, 0.10, 0.16);
const BLUE = new THREE.Color(0.12, 0.44, 1.0);
const VIOLET = new THREE.Color(0.66, 0.24, 1.0);
const WHITE_VIOLET = new THREE.Color(0.93, 0.82, 1.0);
const ICE_BLUE = new THREE.Color(0.30, 0.82, 1.0);
const WHITE_BLUE = new THREE.Color(0.90, 0.98, 1.0);

const TAU = Math.PI * 2;
const MAX_SPARKS = 280;
const MAX_DEBRIS = 72;
const MAX_EYE_PARTICLES = 80;

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: THREE.Color;
}

interface Debris {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  size: number;
  life: number;
  maxLife: number;
}

interface EyeParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
}

function createQuad(
  fragmentShader: string,
  uniforms: Record<string, THREE.IUniform>,
  renderOrder: number,
): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: QUAD_VERT,
    fragmentShader,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.renderOrder = renderOrder;
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
}

function u(v: number | THREE.Vector2 | THREE.Vector3 | THREE.Color | THREE.Texture): THREE.IUniform {
  return { value: v };
}

export class EffectEngine {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.OrthographicCamera;
  private readonly bgScene = new THREE.Scene();
  private readonly fxScene = new THREE.Scene();
  private readonly fxGroup = new THREE.Group();
  private readonly videoTexture: THREE.VideoTexture;

  private readonly fxComposer: EffectComposer;
  private readonly mainComposer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly compositePass: ShaderPass;

  private readonly bgMaterial: THREE.ShaderMaterial;
  private readonly bgMesh: THREE.Mesh;

  // Charge / form orbs & finger tint (red + blue only)
  private readonly orbRed: THREE.Mesh;
  private readonly orbBlue: THREE.Mesh;
  private readonly fingerRed: THREE.Mesh;
  private readonly fingerBlue: THREE.Mesh;
  private readonly orbitTrailRed = new Ribbon(72, 4);
  private readonly orbitTrailBlue = new Ribbon(72, 4);

  // Hollow Purple: form / hold / launch / blast
  private readonly flash: THREE.Mesh;
  private readonly vortex: THREE.Mesh;
  private readonly sphereCore: THREE.Mesh;
  private readonly disc: THREE.Mesh;
  private readonly lightningGlow = new Ribbon(76, 8);
  private readonly lightningCore = new Ribbon(76, 9);
  private readonly launchTrail = new Ribbon(48, 7);
  private readonly impactLightning = new Ribbon(90, 9);
  private readonly shockwaves: THREE.Mesh[] = [];
  private readonly burst: THREE.Mesh;

  // Particles & debris
  private readonly sparkPositions = new Float32Array(MAX_SPARKS * 3);
  private readonly sparkSizes = new Float32Array(MAX_SPARKS);
  private readonly sparkAlphas = new Float32Array(MAX_SPARKS);
  private readonly sparkColors = new Float32Array(MAX_SPARKS * 3);
  private readonly sparks: Spark[] = [];
  private sparkCursor = 0;
  private readonly sparkGeometry: THREE.BufferGeometry;
  private readonly sparkPoints: THREE.Points;

  private readonly debrisPositions = new Float32Array(MAX_DEBRIS * 3 * 3);
  private readonly debrisColors = new Float32Array(MAX_DEBRIS * 3 * 3);
  private readonly debris: Debris[] = [];
  private readonly debrisGeometry: THREE.BufferGeometry;
  private readonly debrisMesh: THREE.Mesh;

  // Six Eyes: crystalline ice-blue irises, face aura & cursed-energy particles
  private readonly eyeMeshes: THREE.Mesh[] = [];
  private readonly faceAura: THREE.Mesh;
  private readonly eyeParticles: EyeParticle[] = [];
  private readonly eyeParticlePositions = new Float32Array(MAX_EYE_PARTICLES * 3);
  private readonly eyeParticleSizes = new Float32Array(MAX_EYE_PARTICLES);
  private readonly eyeParticleAlphas = new Float32Array(MAX_EYE_PARTICLES);
  private readonly eyeParticleColors = new Float32Array(MAX_EYE_PARTICLES * 3);
  private readonly eyeParticleGeometry: THREE.BufferGeometry;
  private readonly eyeParticlePoints: THREE.Points;
  private eyeEmitTimer = 0;
  private eyeEmitCursor = 0;

  // Procedural lightning regeneration
  private lightningSeedTime = -1;
  private lightningOffsets: number[] = [];
  private impactSeedTime = -1;
  private impactOffsets: number[] = [];
  private lastPhase: SequenceSnapshot['phase'] = 'charge';

  private width = 1;
  private height = 1;
  private time = 0;

  constructor(canvas: HTMLCanvasElement, video: HTMLVideoElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: false,
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    // No tone mapping on the camera: the video feed stays normal so every
    // object in the room remains visible with its true colour and exposure.
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);

    this.camera = new THREE.OrthographicCamera(-0.28, 0.28, 0.5, -0.5, -10, 10);
    this.camera.position.z = 2;

    // Video frames are already display-referred sRGB; pass them through as-is so
    // the camera feed is reproduced exactly (no extra tone map or gamma pass).
    this.videoTexture = new THREE.VideoTexture(video);
    this.videoTexture.colorSpace = THREE.NoColorSpace;
    this.videoTexture.minFilter = THREE.LinearFilter;
    this.videoTexture.magFilter = THREE.LinearFilter;
    this.videoTexture.generateMipmaps = false;

    this.bgMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uVideo: u(this.videoTexture),
        uResolution: u(new THREE.Vector2(1, 1)),
        uVideoAspect: u(9 / 16),
        uScreenAspect: u(9 / 16),
        uMirror: u(0),
        uShake: u(new THREE.Vector2()),
      },
      vertexShader: QUAD_VERT,
      fragmentShader: BACKGROUND_FRAG,
      depthWrite: false,
      depthTest: false,
    });
    this.bgMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.bgMaterial);
    this.bgMesh.scale.set(2, 2, 1);
    this.bgMesh.position.z = -2;
    this.bgMesh.renderOrder = -10;
    this.bgMesh.frustumCulled = false;
    this.bgScene.add(this.bgMesh);
    this.fxScene.add(this.fxGroup);

    // Orbs and finger glows (only the two major colours before fusion)
    this.orbRed = createQuad(
      ORB_FRAG,
      { uColor: u(RED), uTime: u(0), uIntensity: u(0), uSeed: u(0.7), uCoreSize: u(0.21) },
      6,
    );
    this.orbBlue = createQuad(
      ORB_FRAG,
      { uColor: u(BLUE), uTime: u(0), uIntensity: u(0), uSeed: u(4.3), uCoreSize: u(0.21) },
      6,
    );
    this.fingerRed = createQuad(
      FINGER_FRAG,
      { uColor: u(RED), uTime: u(0), uIntensity: u(0), uSeed: u(1.1) },
      3,
    );
    this.fingerBlue = createQuad(
      FINGER_FRAG,
      { uColor: u(BLUE), uTime: u(0), uIntensity: u(0), uSeed: u(3.9) },
      3,
    );

    // Hollow Purple
    this.flash = createQuad(
      FLASH_FRAG,
      { uIntensity: u(0), uRadius: u(1.6) },
      10,
    );
    this.vortex = createQuad(
      VORTEX_FRAG,
      { uTime: u(0), uIntensity: u(0), uProgress: u(0) },
      5,
    );
    this.sphereCore = createQuad(
      ORB_FRAG,
      { uColor: u(VIOLET), uTime: u(0), uIntensity: u(0), uSeed: u(2.2), uCoreSize: u(0.24) },
      7,
    );
    this.disc = createQuad(
      DISC_FRAG,
      { uTime: u(0), uIntensity: u(0) },
      5,
    );
    this.burst = createQuad(
      BURST_FRAG,
      { uTime: u(0), uIntensity: u(0), uProgress: u(0) },
      7,
    );

    for (let i = 0; i < 3; i++) {
      const ring = createQuad(
        RING_FRAG,
        {
          uColor: u(WHITE_VIOLET),
          uRadius: u(0.5),
          uWidth: u(0.02),
          uIntensity: u(0),
          uTime: u(0),
        },
        6,
      );
      this.shockwaves.push(ring);
      this.fxGroup.add(ring);
    }

    // Sparks
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({
        x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 1, size: 0, color: new THREE.Color(),
      });
      this.sparkAlphas[i] = 0;
      this.sparkSizes[i] = 0;
    }
    this.sparkGeometry = new THREE.BufferGeometry();
    this.sparkGeometry.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    this.sparkGeometry.setAttribute('aSize', new THREE.BufferAttribute(this.sparkSizes, 1));
    this.sparkGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.sparkAlphas, 1));
    this.sparkGeometry.setAttribute('aColor', new THREE.BufferAttribute(this.sparkColors, 3));
    const sparkMaterial = new THREE.ShaderMaterial({
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    this.sparkPoints = new THREE.Points(this.sparkGeometry, sparkMaterial);
    this.sparkPoints.frustumCulled = false;
    this.sparkPoints.renderOrder = 8;

    // Dark debris (normal blending so it occludes the camera image)
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debris.push({ x: 0, y: 0, vx: 0, vy: 0, angle: 0, spin: 0, size: 0, life: 0, maxLife: 1 });
    }
    this.debrisGeometry = new THREE.BufferGeometry();
    this.debrisGeometry.setAttribute('position', new THREE.BufferAttribute(this.debrisPositions, 3));
    this.debrisGeometry.setAttribute('aColor', new THREE.BufferAttribute(this.debrisColors, 3));
    this.debrisGeometry.setDrawRange(0, 0);
    const debrisMaterial = new THREE.ShaderMaterial({
      vertexShader: DEBRIS_VERT,
      fragmentShader: DEBRIS_FRAG,
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
      depthTest: false,
    });
    this.debrisMesh = new THREE.Mesh(this.debrisGeometry, debrisMaterial);
    this.debrisMesh.frustumCulled = false;
    this.debrisMesh.renderOrder = 2;
    this.debrisMesh.visible = false;

    // Six Eyes: two glowing crystalline irises + electric-blue face aura.
    for (let i = 0; i < 2; i++) {
      const eye = createQuad(
        SIX_EYES_FRAG,
        {
          uTime: u(0),
          uIntensity: u(0),
          uOpenness: u(0.5),
          uEyeWidth: u(0.05),
          uEyeHeight: u(0.022),
          uIrisOffset: u(new THREE.Vector2()),
          uIrisRadius: u(0.012),
        },
        9,
      );
      this.eyeMeshes.push(eye);
    }
    this.faceAura = createQuad(EYE_AURA_FRAG, { uTime: u(0), uIntensity: u(0) }, 4);

    for (let i = 0; i < MAX_EYE_PARTICLES; i++) {
      this.eyeParticles.push({ x: 0, y: 0, vx: 0, vy: 0, size: 0, life: 0, maxLife: 1 });
      this.eyeParticleAlphas[i] = 0;
      this.eyeParticleSizes[i] = 0;
    }
    this.eyeParticleGeometry = new THREE.BufferGeometry();
    this.eyeParticleGeometry.setAttribute('position', new THREE.BufferAttribute(this.eyeParticlePositions, 3));
    this.eyeParticleGeometry.setAttribute('aSize', new THREE.BufferAttribute(this.eyeParticleSizes, 1));
    this.eyeParticleGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.eyeParticleAlphas, 1));
    this.eyeParticleGeometry.setAttribute('aColor', new THREE.BufferAttribute(this.eyeParticleColors, 3));
    const eyeParticleMaterial = new THREE.ShaderMaterial({
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    this.eyeParticlePoints = new THREE.Points(this.eyeParticleGeometry, eyeParticleMaterial);
    this.eyeParticlePoints.frustumCulled = false;
    this.eyeParticlePoints.renderOrder = 9;
    this.eyeParticlePoints.visible = false;

    for (const obj of [
      this.orbRed, this.orbBlue, this.fingerRed, this.fingerBlue,
      this.flash, this.vortex, this.sphereCore, this.disc, this.burst,
      this.sparkPoints, this.debrisMesh,
      ...this.eyeMeshes, this.faceAura, this.eyeParticlePoints,
      this.orbitTrailRed.mesh, this.orbitTrailBlue.mesh,
      this.lightningGlow.mesh, this.lightningCore.mesh,
      this.launchTrail.mesh, this.impactLightning.mesh,
    ]) {
      this.fxGroup.add(obj);
    }

    // Selective bloom: only FX (red / blue / purple) are rendered into this
    // composer, so the camera background never receives shine or glow.
    const hdrTarget = () => new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: 0,
    });
    this.fxComposer = new EffectComposer(this.renderer, hdrTarget());
    this.fxComposer.renderToScreen = false;
    const fxPass = new RenderPass(this.fxScene, this.camera);
    fxPass.clearColor = new THREE.Color(0x000000);
    fxPass.clearAlpha = 1;
    this.fxComposer.addPass(fxPass);
    // Tight, local bloom on the FX layer only — never a full-frame shine.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.25, 0.05, 1.0);
    this.bloom.compositeMaterial.uniforms.bloomFactors.value = [1.0, 0.35, 0.0, 0.0, 0.0];
    this.fxComposer.addPass(this.bloom);

    // Normal camera + highlighted FX layer, written directly to screen.
    this.mainComposer = new EffectComposer(this.renderer, hdrTarget());
    this.mainComposer.addPass(new RenderPass(this.bgScene, this.camera));
    this.compositePass = new ShaderPass(COMPOSITE_SHADER);
    this.mainComposer.addPass(this.compositePass);
  }

  private uniforms(mesh: THREE.Mesh): Record<string, THREE.IUniform> {
    return (mesh.material as THREE.ShaderMaterial).uniforms;
  }

  resize(cssW: number, cssH: number, dpr: number): void {
    this.width = Math.max(1, cssW);
    this.height = Math.max(1, cssH);
    const aspect = this.width / this.height;
    this.camera.left = -aspect / 2;
    this.camera.right = aspect / 2;
    this.camera.top = 0.5;
    this.camera.bottom = -0.5;
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.fxComposer.setPixelRatio(dpr);
    this.fxComposer.setSize(this.width, this.height);
    this.mainComposer.setPixelRatio(dpr);
    this.mainComposer.setSize(this.width, this.height);
    this.bloom.setSize(this.width * dpr, this.height * dpr);
  }

  render(
    dt: number,
    seq: SequenceSnapshot,
    hand: HandState,
    eyes: EyeState,
    mapping: FrameMapping,
  ): void {
    this.time += dt;
    const t = this.time;
    const bg = this.bgMaterial.uniforms;

    bg.uVideoAspect.value = mapping.videoAspect;
    bg.uScreenAspect.value = mapping.screenAspect;
    bg.uMirror.value = mapping.mirror ? 1 : 0;
    bg.uResolution.value.set(
      this.width * this.renderer.getPixelRatio(),
      this.height * this.renderer.getPixelRatio(),
    );

    const shake = new THREE.Vector2();
    this.hideAllTransient();

    if (seq.phase !== this.lastPhase) {
      this.onPhaseEnter(seq);
      this.lastPhase = seq.phase;
    }
    this.refreshProceduralDetail(this.time);

    switch (seq.phase) {
      case 'charge':
        this.updateCharge(hand, t);
        break;
      case 'form':
        this.updateForm(seq, t);
        break;
      case 'hold':
        this.updateHold(seq, t);
        break;
      case 'launch':
        this.updateLaunch(seq, t);
        break;
      case 'blast':
        this.updateBlast(seq, t, shake);
        break;
      case 'fade':
        this.updateFade(seq);
        break;
    }

    this.updateSparks(dt);
    this.updateDebris(dt);
    this.updateSixEyes(dt, eyes);
    bg.uShake.value.copy(shake);
    this.fxGroup.position.set(shake.x, shake.y, 0);

    this.fxComposer.render(dt);
    this.compositePass.uniforms.tFx.value = this.fxComposer.readBuffer.texture;
    this.mainComposer.render(dt);
  }

  private hideAllTransient(): void {
    for (const mesh of [this.orbRed, this.orbBlue, this.fingerRed, this.fingerBlue,
      this.flash, this.vortex, this.sphereCore, this.disc, this.burst, ...this.shockwaves]) {
      mesh.visible = false;
    }
    this.orbitTrailRed.mesh.visible = false;
    this.orbitTrailBlue.mesh.visible = false;
    this.launchTrail.mesh.visible = false;
    this.lightningGlow.mesh.visible = false;
    this.lightningCore.mesh.visible = false;
    this.impactLightning.mesh.visible = false;
  }

  private onPhaseEnter(seq: SequenceSnapshot): void {
    if (seq.phase === 'hold') {
      this.emitSparks(seq.anchor, 26, 0.22, VIOLET, 0.7);
    } else if (seq.phase === 'launch') {
      this.emitSparks(seq.launchPoint, 28, 0.26, VIOLET, 0.45);
    } else if (seq.phase === 'blast') {
      this.spawnDebris(seq.impactPoint);
      this.emitSparks(seq.impactPoint, 95, 0.55, VIOLET, 0.95);
      this.emitSparks(seq.impactPoint, 32, 0.62, WHITE_VIOLET, 0.85);
    }
  }

  // ---------- 1. Charge: Reversal Red + Lapse Blue on the two fingers ----------
  private updateCharge(hand: HandState, t: number): void {
    if (!hand.present) return;
    const pulse = 0.9 + 0.1 * Math.sin(t * 11.0);
    const fingerLift = 0.042 + Math.sin(t * 3.2) * 0.003;

    const setFinger = (mesh: THREE.Mesh, base: Vec2, tip: Vec2, intensity: number) => {
      const dx = tip.x - base.x;
      const dy = tip.y - base.y;
      const len = Math.max(0.03, Math.hypot(dx, dy));
      mesh.visible = true;
      mesh.position.set((base.x + tip.x) * 0.5, (base.y + tip.y) * 0.5, 0);
      mesh.rotation.z = Math.atan2(dy, dx) - Math.PI / 2;
      mesh.scale.set(0.062, len * 1.25, 1);
      this.uniforms(mesh).uTime.value = t;
      this.uniforms(mesh).uIntensity.value = intensity;
    };
    setFinger(this.fingerRed, hand.indexBase, hand.indexTip, 0.48 * pulse);
    setFinger(this.fingerBlue, hand.middleBase, hand.middleTip, 0.48 * pulse);

    const redTip = this.aboveTip(hand.indexBase, hand.indexTip, fingerLift, t, 0.0);
    const blueTip = this.aboveTip(hand.middleBase, hand.middleTip, fingerLift, t, 1.7);
    // Slightly bigger, bright-shining red and blue orbs; everything else stays as-is.
    this.placeOrb(this.orbRed, redTip, 0.14, 1.45 * pulse, t);
    this.placeOrb(this.orbBlue, blueTip, 0.14, 1.45 * pulse, t);
  }

  private aboveTip(base: Vec2, tip: Vec2, lift: number, t: number, phase: number): Vec2 {
    const dx = tip.x - base.x;
    const dy = tip.y - base.y;
    const len = Math.hypot(dx, dy) || 1;
    const sway = Math.sin(t * 2.5 + phase) * 0.004;
    return {
      x: tip.x + (dx / len) * lift + sway,
      y: tip.y + (dy / len) * lift + Math.sin(t * 4.0 + phase) * 0.003,
    };
  }

  private placeOrb(mesh: THREE.Mesh, pos: Vec2, size: number, intensity: number, t: number): void {
    mesh.visible = true;
    mesh.position.set(pos.x, pos.y, 0);
    mesh.scale.set(size, size, 1);
    const u = this.uniforms(mesh);
    u.uTime.value = t;
    u.uIntensity.value = intensity;
  }

  // ---------- 2. Form: two colours fuse into purple AT the fingers ----------
  private formPos(p: number, anchor: Vec2, indexSide: boolean): Vec2 {
    const radius = 0.052 * (1 - smoothstep(0, 1, p)) + 0.002;
    const angle = p * TAU * 1.2 + (indexSide ? 0 : Math.PI);
    return {
      x: anchor.x + Math.cos(angle) * radius,
      y: anchor.y + Math.sin(angle) * radius * 0.82,
    };
  }

  private updateForm(seq: SequenceSnapshot, t: number): void {
    const p = seq.formT;
    const anchor = seq.anchor;

    this.drawFormTrail(this.orbitTrailRed, p, anchor, true, RED, t);
    this.drawFormTrail(this.orbitTrailBlue, p, anchor, false, BLUE, t);

    const redPos = this.formPos(p, anchor, true);
    const bluePos = this.formPos(p, anchor, false);
    const orbSize = lerp(0.125, 0.045, p);
    const orbFade = 1 - smoothstep(0.65, 1.0, p);
    if (orbFade > 0.01) {
      this.placeOrb(this.orbRed, redPos, orbSize, (1.3 + 0.25 * p) * orbFade, t);
      this.placeOrb(this.orbBlue, bluePos, orbSize, (1.3 + 0.25 * p) * orbFade, t);
    }

    // The two colours condense into purple at the fingertip midpoint.
    const purpleEnv = smoothstep(0.5, 1.0, p);
    if (purpleEnv > 0.01) {
      const vortexEnv = purpleEnv * (1 - 0.25 * smoothstep(0.85, 1.0, p));
      this.vortex.visible = true;
      this.vortex.position.set(anchor.x, anchor.y, 0);
      this.vortex.scale.set(lerp(0.13, 0.3, purpleEnv), lerp(0.13, 0.3, purpleEnv), 1);
      this.uniforms(this.vortex).uTime.value = t;
      this.uniforms(this.vortex).uProgress.value = p;
      this.uniforms(this.vortex).uIntensity.value = vortexEnv * 0.85;

      this.placeOrb(this.sphereCore, anchor, lerp(0.055, 0.115, purpleEnv),
        purpleEnv * 1.0, t);

      const flashEnv = Math.exp(-Math.pow((p - 0.92) / 0.09, 2));
      if (flashEnv > 0.01) {
        this.flash.visible = true;
        this.flash.position.set(anchor.x, anchor.y, 0);
        this.flash.scale.set(0.6, 0.6, 1);
        this.uniforms(this.flash).uIntensity.value = flashEnv * 1.0;
        this.uniforms(this.flash).uRadius.value = 0.85;
      }
    }

    if (p > 0.72 && Math.random() < 0.65) {
      this.emitSparks(anchor, 2, 0.15, VIOLET, 0.45);
    }
  }

  private drawFormTrail(
    ribbon: Ribbon,
    p: number,
    anchor: Vec2,
    indexSide: boolean,
    color: THREE.Color,
    t: number,
  ): void {
    const samples = 48;
    const span = 0.55;
    const points: Vec2[] = [];
    const widths: number[] = [];
    const colors: THREE.Color[] = [];
    const alphas: number[] = [];
    for (let i = 0; i < samples; i++) {
      const f = i / (samples - 1);
      const local = Math.max(0, p - span * (1 - f));
      points.push(this.formPos(local, anchor, indexSide));
      widths.push(lerp(0.002, 0.019, Math.pow(f, 1.5)));
      colors.push(f > 0.86 ? WHITE_VIOLET : color);
      alphas.push(Math.pow(f, 1.4) * (0.7 + 0.3 * Math.sin(t * 20 + f * 6)));
    }
    ribbon.update(points, widths, colors, alphas);
  }

  // ---------- 3. Hold: purple stays at the finger position until thrown ----------
  private updateHold(seq: SequenceSnapshot, t: number): void {
    const center = seq.anchor;
    const power = 0.95 + 0.28 * smoothstep(0, 1.2, seq.holdTime);
    const pulse = 1 + 0.035 * Math.sin(t * 19);

    this.placeOrb(this.sphereCore, center, 0.12 * pulse, 1.05 * power, t);

    this.vortex.visible = true;
    this.vortex.position.set(center.x, center.y, 0);
    this.vortex.scale.set(0.28, 0.28, 1);
    this.uniforms(this.vortex).uTime.value = t;
    this.uniforms(this.vortex).uProgress.value = 1;
    this.uniforms(this.vortex).uIntensity.value = 0.45 * power;

    this.disc.visible = true;
    this.disc.position.set(center.x, center.y, 0);
    this.disc.rotation.set(1.02 + Math.sin(t * 1.7) * 0.28, 0, t * 0.55);
    this.disc.scale.set(0.3, 0.3, 1);
    this.uniforms(this.disc).uTime.value = t;
    this.uniforms(this.disc).uIntensity.value = 0.6 * power;

    const ringRadius = 0.095 * (1 + 0.04 * Math.sin(t * 21));
    this.drawLightningRing(center, ringRadius, t, 0.02, this.lightningGlow, VIOLET, 0.05, 0.75);
    this.drawLightningRing(center, ringRadius, t, 0.008, this.lightningCore, WHITE_VIOLET, 0.011, 1.1);

    this.setShockwave(0, center, 0.13 + 0.022 * Math.sin(t * 4.2), 0.012, 0.18 * power, t);

    if (Math.random() < 0.55) {
      const a = Math.random() * TAU;
      const r = ringRadius * (0.85 + Math.random() * 0.45);
      this.emitSparks({ x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r },
        1, 0.13, Math.random() < 0.4 ? WHITE_VIOLET : VIOLET, 0.5);
    }
  }

  private drawLightningRing(
    center: Vec2,
    radius: number,
    t: number,
    width: number,
    ribbon: Ribbon,
    color: THREE.Color,
    jitter: number,
    intensity: number,
  ): void {
    const points: Vec2[] = [];
    const widths: number[] = [];
    const colors: THREE.Color[] = [];
    const alphas: number[] = [];
    const n = 64;
    for (let i = 0; i <= n; i++) {
      const idx = i % n;
      const a = (idx / n) * TAU + t * 0.7;
      const off = this.lightningOffsets[idx] ?? 0;
      const r = radius + off * jitter;
      points.push({ x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r });
      widths.push(width * (0.7 + 0.6 * Math.abs(off)));
      colors.push(Math.abs(off) > 0.75 ? WHITE_VIOLET : color);
      alphas.push(intensity * (0.65 + 0.35 * Math.random()));
    }
    ribbon.update(points, widths, colors, alphas);
  }

  private setShockwave(
    index: number,
    center: Vec2,
    radius: number,
    width: number,
    intensity: number,
    t: number,
  ): void {
    if (intensity <= 0.005) return;
    const ring = this.shockwaves[index];
    ring.visible = true;
    const size = Math.max(0.4, radius * 2.4);
    ring.position.set(center.x, center.y, 0);
    ring.scale.set(size, size, 1);
    const u = this.uniforms(ring);
    u.uRadius.value = clamp(radius / (size * 0.5), 0.02, 0.98);
    u.uWidth.value = width / (size * 0.5);
    u.uIntensity.value = intensity;
    u.uTime.value = t;
  }

  // ---------- 4. Launch: only purple streaks along the detected throw ----------
  private updateLaunch(seq: SequenceSnapshot, t: number): void {
    const p = seq.phaseT;
    const ease = Math.pow(p, 1.35);
    const pos = lerpVec(seq.launchPoint, seq.impactPoint, ease);
    const shrink = 1 - smoothstep(0.1, 1.0, p) * 0.4;

    this.placeOrb(this.sphereCore, pos, 0.125 * shrink, 1.2, t);
    this.disc.visible = true;
    this.disc.position.set(pos.x, pos.y, 0);
    this.disc.rotation.set(1.02, 0, t * 1.2);
    this.disc.scale.set(0.26 * shrink, 0.26 * shrink, 1);
    this.uniforms(this.disc).uTime.value = t;
    this.uniforms(this.disc).uIntensity.value = 0.65 * (1 - p * 0.35);

    this.drawLightningRing(pos, 0.075 * shrink, t, 0.008 * shrink, this.lightningCore,
      WHITE_VIOLET, 0.011 * shrink, 0.9 * (1 - p * 0.3));

    // Purple trail tracing the exact detected throw path.
    const points: Vec2[] = [];
    const widths: number[] = [];
    const colors: THREE.Color[] = [];
    const alphas: number[] = [];
    const tailT = Math.max(0, p - 0.55);
    for (let i = 0; i < 28; i++) {
      const f = i / 27;
      const lp = lerp(tailT, p, f);
      points.push(lerpVec(seq.launchPoint, seq.impactPoint, Math.pow(lp, 1.35)));
      widths.push(lerp(0.001, 0.016 * shrink, Math.pow(f, 1.5)));
      colors.push(f > 0.82 ? WHITE_VIOLET : VIOLET);
      alphas.push(Math.pow(f, 1.3) * 0.8 * (1 - p * 0.25));
    }
    this.launchTrail.update(points, widths, colors, alphas);

    if (Math.random() < 0.8) {
      this.emitSparks(pos, 2, 0.12, VIOLET, 0.4);
    }
  }

  // ---------- 5. Blast: purple detonates and stays at the detected place ----------
  private updateBlast(
    seq: SequenceSnapshot,
    t: number,
    shake: THREE.Vector2,
  ): void {
    const p = seq.phaseT;
    const impact = seq.impactPoint;
    const power = 0.85 + 0.45 * seq.throwPower;
    const tail = smoothstep(0.72, 1.0, p);

    // Brief white-violet detonation flash at the detected place.
    const flashEnv = 1 - smoothstep(0.0, 0.16, p);
    if (flashEnv > 0.01) {
      this.flash.visible = true;
      this.flash.position.set(impact.x, impact.y, 0);
      this.flash.scale.set(0.75 * power, 0.75 * power, 1);
      this.uniforms(this.flash).uIntensity.value = flashEnv * 1.1;
      this.uniforms(this.flash).uRadius.value = lerp(0.55, 0.9, p);
    }

    // Purple blast rays and cloud, lingering at the impact point.
    const burstEnv = smoothstep(0.04, 0.16, p) * (1 - smoothstep(0.58, 1.0, p));
    if (burstEnv > 0.01) {
      this.burst.visible = true;
      this.burst.position.set(impact.x, impact.y, 0);
      const size = lerp(0.42, 1.05, smoothstep(0.04, 0.5, p)) * power;
      this.burst.scale.set(size, size, 1);
      this.uniforms(this.burst).uTime.value = t;
      this.uniforms(this.burst).uProgress.value = clamp((p - 0.04) / 0.96, 0, 1);
      this.uniforms(this.burst).uIntensity.value = burstEnv * 0.85;
    }

    // Purple core stays anchored at the detected throw place until fade.
    this.placeOrb(this.sphereCore, impact,
      lerp(0.12, 0.18, smoothstep(0, 0.2, p)) * (1 - 0.5 * tail) * power,
      1.15 * (1 - 0.65 * tail), t);

    const swirlEnv = smoothstep(0.05, 0.2, p) * (1 - smoothstep(0.35, 0.75, p));
    if (swirlEnv > 0.01) {
      this.vortex.visible = true;
      this.vortex.position.set(impact.x, impact.y, 0);
      this.vortex.scale.set(0.5 * power, 0.5 * power, 1);
      this.uniforms(this.vortex).uTime.value = t;
      this.uniforms(this.vortex).uProgress.value = p;
      this.uniforms(this.vortex).uIntensity.value = swirlEnv * 0.65;
    }

    // Jagged purple lightning ring and expanding shockwaves at the impact.
    if (p > 0.05 && p < 0.88) {
      const env = smoothstep(0.05, 0.14, p) * (1 - smoothstep(0.55, 0.88, p));
      const r = lerp(0.07, 0.36, clamp((p - 0.05) / 0.75, 0, 1)) * power;
      this.drawImpactLightning(impact, r, t, 0.024, VIOLET, 0.95 * env);
      this.drawImpactLightning(impact, r, t, 0.008, WHITE_VIOLET, 1.3 * env);
      this.setShockwave(0, impact, r * 1.45, 0.02, env * 0.55, t);
      this.setShockwave(1, impact, r * 1.9, 0.012, env * 0.35, t);
    }

    if (p > 0.08 && p < 0.55 && Math.random() < 0.85) {
      this.emitSparks(impact, 6, 0.52, Math.random() < 0.35 ? WHITE_VIOLET : VIOLET, 0.85);
    }

    // Small physical camera shake (no colour change to the camera feed).
    const shakeEnv = smoothstep(0.04, 0.14, p) * (1 - smoothstep(0.22, 0.75, p));
    const amp = 0.02 * shakeEnv * power;
    shake.set((Math.random() * 2 - 1) * amp, (Math.random() * 2 - 1) * amp);
  }

  private drawImpactLightning(
    center: Vec2,
    radius: number,
    t: number,
    width: number,
    color: THREE.Color,
    intensity: number,
  ): void {
    const points: Vec2[] = [];
    const widths: number[] = [];
    const colors: THREE.Color[] = [];
    const alphas: number[] = [];
    const n = 72;
    for (let i = 0; i <= n; i++) {
      const idx = i % n;
      const a = (idx / n) * TAU - t * 0.4;
      const off = this.impactOffsets[idx] ?? 0;
      const r = radius * (1 + off * 0.38);
      points.push({ x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r });
      widths.push(width * (0.6 + Math.abs(off)));
      colors.push(Math.abs(off) > 0.65 ? WHITE_VIOLET : color);
      alphas.push(intensity * (0.5 + 0.5 * Math.random()));
    }
    this.impactLightning.update(points, widths, colors, alphas);
  }

  // ---------- 6. Fade: afterglow settles at the throw place, clean camera returns ----------
  private updateFade(seq: SequenceSnapshot): void {
    const fade = 1 - smoothstep(0, 1, seq.phaseT);
    if (fade <= 0.01) return;
    this.placeOrb(this.sphereCore, seq.impactPoint, 0.09 * fade, 0.6 * fade, this.time);
    this.burst.visible = true;
    this.burst.position.set(seq.impactPoint.x, seq.impactPoint.y, 0);
    this.burst.scale.set(0.5 * fade, 0.5 * fade, 1);
    this.uniforms(this.burst).uTime.value = this.time;
    this.uniforms(this.burst).uProgress.value = 1 - fade;
    this.uniforms(this.burst).uIntensity.value = 0.25 * fade;
  }

  // ---------- Procedural particles & debris ----------
  private emitSparks(center: Vec2, count: number, speed: number, color: THREE.Color, life: number): void {
    for (let k = 0; k < count; k++) {
      const i = this.sparkCursor % MAX_SPARKS;
      this.sparkCursor++;
      const a = Math.random() * TAU;
      const v = speed * (0.25 + Math.random() * 0.95);
      const s = this.sparks[i];
      s.x = center.x + (Math.random() - 0.5) * 0.015;
      s.y = center.y + (Math.random() - 0.5) * 0.015;
      s.vx = Math.cos(a) * v;
      s.vy = Math.sin(a) * v;
      s.maxLife = life * (0.45 + Math.random() * 0.9);
      s.life = s.maxLife;
      s.size = 2.5 + Math.random() * 5.5;
      s.color.copy(color).lerp(WHITE_VIOLET, Math.random() * 0.35);
    }
  }

  private updateSparks(dt: number): void {
    let anyAlive = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const s = this.sparks[i];
      if (s.life > 0) {
        anyAlive = true;
        s.life -= dt;
        const drag = Math.exp(-2.2 * dt);
        s.vx *= drag;
        s.vy = s.vy * drag - 0.08 * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        const f = clamp(s.life / s.maxLife, 0, 1);
        this.sparkPositions[i * 3] = s.x;
        this.sparkPositions[i * 3 + 1] = s.y;
        this.sparkPositions[i * 3 + 2] = 0;
        this.sparkSizes[i] = s.size * (0.35 + 0.65 * f);
        this.sparkAlphas[i] = Math.pow(f, 0.8) * 1.0;
        this.sparkColors[i * 3] = s.color.r;
        this.sparkColors[i * 3 + 1] = s.color.g;
        this.sparkColors[i * 3 + 2] = s.color.b;
      } else {
        this.sparkAlphas[i] = 0;
        this.sparkSizes[i] = 0;
      }
    }
    this.sparkPoints.visible = anyAlive;
    if (anyAlive) {
      (this.sparkGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.sparkGeometry.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
      (this.sparkGeometry.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
      (this.sparkGeometry.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  private spawnDebris(center: Vec2): void {
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const d = this.debris[i];
      const a = Math.random() * TAU;
      const v = 0.22 + Math.random() * 0.85;
      d.x = center.x + Math.cos(a) * 0.03;
      d.y = center.y + Math.sin(a) * 0.03;
      d.vx = Math.cos(a) * v;
      d.vy = Math.sin(a) * v;
      d.angle = Math.random() * TAU;
      d.spin = (Math.random() - 0.5) * 9;
      d.size = 0.006 + Math.random() * 0.02;
      d.maxLife = 0.55 + Math.random() * 0.55;
      d.life = d.maxLife;
    }
    this.debrisMesh.visible = true;
  }

  private updateDebris(dt: number): void {
    let alive = 0;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const d = this.debris[i];
      if (d.life <= 0) continue;
      d.life -= dt;
      if (d.life <= 0) continue;
      alive++;
      const drag = Math.exp(-1.4 * dt);
      d.vx *= drag;
      d.vy = d.vy * drag - 0.22 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.angle += d.spin * dt;

      const s = d.size;
      const c = Math.cos(d.angle);
      const sn = Math.sin(d.angle);
      const corners: Vec2[] = [
        { x: 0, y: s * 1.5 },
        { x: -s * 0.85, y: -s * 0.7 },
        { x: s * 0.95, y: -s * 0.45 },
      ];
      const shade = 0.035 + 0.025 * (i % 3);
      for (let j = 0; j < 3; j++) {
        const vi = i * 3 + j;
        this.debrisPositions[vi * 3] = d.x + corners[j].x * c - corners[j].y * sn;
        this.debrisPositions[vi * 3 + 1] = d.y + corners[j].x * sn + corners[j].y * c;
        this.debrisPositions[vi * 3 + 2] = 0;
        const glint = j === 0 ? 0.16 : 0.0;
        this.debrisColors[vi * 3] = shade + glint * 0.65;
        this.debrisColors[vi * 3 + 1] = shade * 0.4;
        this.debrisColors[vi * 3 + 2] = shade + glint * 0.95;
      }
    }
    this.debrisMesh.visible = alive > 0;
    this.debrisGeometry.setDrawRange(0, alive * 3);
    if (alive > 0) {
      (this.debrisGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.debrisGeometry.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  // ---------- Six Eyes: ice-blue crystalline irises, aura & floating particles ----------
  private updateSixEyes(dt: number, eyes: EyeState): void {
    const conf = eyes.confidence;
    for (let i = 0; i < 2; i++) {
      const mesh = this.eyeMeshes[i];
      const e = eyes.eyes[i];
      const blink = smoothstep(0.06, 0.24, e.openness);
      mesh.visible = conf > 0.01 && blink > 0.01;
      if (!mesh.visible) continue;
      mesh.position.set(e.center.x, e.center.y, 0);
      mesh.rotation.z = e.angle;
      mesh.scale.set(e.width * 1.65, e.height * 2.6, 1);
      const u = this.uniforms(mesh);
      u.uTime.value = this.time;
      u.uIntensity.value = 1.55 * conf;
      u.uOpenness.value = e.openness;
      u.uEyeWidth.value = e.width;
      u.uEyeHeight.value = e.height;
      // Transform the world-space iris offset into the eye quad's local space.
      const dx = e.irisCenter.x - e.center.x;
      const dy = e.irisCenter.y - e.center.y;
      const c = Math.cos(-e.angle);
      const s = Math.sin(-e.angle);
      (u.uIrisOffset.value as THREE.Vector2).set(dx * c - dy * s, dx * s + dy * c);
      u.uIrisRadius.value = e.irisRadius;
    }

    this.faceAura.visible = conf > 0.01;
    if (this.faceAura.visible) {
      const size = eyes.faceRadius * 3.4;
      this.faceAura.position.set(eyes.faceCenter.x, eyes.faceCenter.y, 0);
      this.faceAura.scale.set(size, size, 1);
      this.uniforms(this.faceAura).uTime.value = this.time;
      this.uniforms(this.faceAura).uIntensity.value = 0.55 * conf;
    }

    if (conf > 0.1) {
      this.eyeEmitTimer += dt;
      while (this.eyeEmitTimer >= 0.045) {
        this.eyeEmitTimer -= 0.045;
        this.emitEyeParticle(eyes);
      }
    }
    this.updateEyeParticles(dt);
  }

  private emitEyeParticle(eyes: EyeState): void {
    const i = this.eyeEmitCursor++ % MAX_EYE_PARTICLES;
    const p = this.eyeParticles[i];
    const a = Math.random() * TAU;
    const r = eyes.faceRadius * (0.45 + Math.random() * 0.85);
    p.x = eyes.faceCenter.x + Math.cos(a) * r;
    p.y = eyes.faceCenter.y + Math.sin(a) * r * 1.15;
    p.vx = (Math.random() - 0.5) * 0.022;
    p.vy = 0.012 + Math.random() * 0.032;
    p.size = 2.0 + Math.random() * 4.0;
    p.maxLife = 0.9 + Math.random() * 1.2;
    p.life = p.maxLife;
    const col = ICE_BLUE.clone().lerp(WHITE_BLUE, Math.random() * 0.6);
    this.eyeParticleColors[i * 3] = col.r;
    this.eyeParticleColors[i * 3 + 1] = col.g;
    this.eyeParticleColors[i * 3 + 2] = col.b;
  }

  private updateEyeParticles(dt: number): void {
    let alive = 0;
    for (let i = 0; i < MAX_EYE_PARTICLES; i++) {
      const p = this.eyeParticles[i];
      if (p.life <= 0) {
        this.eyeParticleAlphas[i] = 0;
        this.eyeParticleSizes[i] = 0;
        continue;
      }
      p.life -= dt;
      if (p.life <= 0) {
        this.eyeParticleAlphas[i] = 0;
        this.eyeParticleSizes[i] = 0;
        continue;
      }
      alive++;
      const drag = Math.exp(-0.7 * dt);
      p.vx = p.vx * drag + Math.sin(this.time * 2.3 + i) * 0.004 * dt;
      p.vy = p.vy * drag + 0.002 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const f = clamp(p.life / p.maxLife, 0, 1);
      this.eyeParticlePositions[i * 3] = p.x;
      this.eyeParticlePositions[i * 3 + 1] = p.y;
      this.eyeParticlePositions[i * 3 + 2] = 0;
      this.eyeParticleSizes[i] = p.size * (0.4 + 0.6 * f);
      this.eyeParticleAlphas[i] = Math.sin(Math.PI * f) * 0.85;
    }
    this.eyeParticlePoints.visible = alive > 0;
    if (alive > 0) {
      (this.eyeParticleGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.eyeParticleGeometry.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
      (this.eyeParticleGeometry.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
      (this.eyeParticleGeometry.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  /** Regenerates jagged lightning offsets using fresh randomness (never looped). */
  refreshProceduralDetail(t: number): void {
    if (t - this.lightningSeedTime > 0.045) {
      this.lightningSeedTime = t;
      this.lightningOffsets = Array.from({ length: 64 }, () => (Math.random() * 2 - 1));
    }
    if (t - this.impactSeedTime > 0.055) {
      this.impactSeedTime = t;
      this.impactOffsets = Array.from({ length: 72 }, () => (Math.random() * 2 - 1));
    }
  }

  dispose(): void {
    this.fxComposer.dispose();
    this.mainComposer.dispose();
    this.renderer.dispose();
    this.videoTexture.dispose();
  }
}
