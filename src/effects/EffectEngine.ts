import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { clamp, lerp, smoothstep, type FrameMapping, type Vec2 } from '../geometry';
import type { SequenceSnapshot } from '../sequence';
import type { HandState } from '../tracking';
import { Ribbon } from './ribbon';
import {
  BACKGROUND_FRAG,
  BURST_FRAG,
  DEBRIS_FRAG,
  DEBRIS_VERT,
  DISC_FRAG,
  FINAL_PASS_SHADER,
  FINGER_FRAG,
  FLASH_FRAG,
  ORB_FRAG,
  QUAD_VERT,
  RING_FRAG,
  SPARK_FRAG,
  SPARK_VERT,
  VORTEX_FRAG,
} from './shaders';

const RED = new THREE.Color(1.0, 0.11, 0.18);
const BLUE = new THREE.Color(0.15, 0.48, 1.0);
const VIOLET = new THREE.Color(0.68, 0.28, 1.0);
const WHITE_VIOLET = new THREE.Color(0.93, 0.84, 1.0);

const TAU = Math.PI * 2;
const MAX_SPARKS = 280;
const MAX_DEBRIS = 72;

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
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly finalPass: ShaderPass;
  private readonly fxGroup = new THREE.Group();
  private readonly videoTexture: THREE.VideoTexture;

  private readonly bgMaterial: THREE.ShaderMaterial;
  private readonly bgMesh: THREE.Mesh;

  // Charge / orbit orbs & finger tint
  private readonly orbRed: THREE.Mesh;
  private readonly orbBlue: THREE.Mesh;
  private readonly fingerRed: THREE.Mesh;
  private readonly fingerBlue: THREE.Mesh;
  private readonly orbitTrailRed = new Ribbon(72, 4);
  private readonly orbitTrailBlue = new Ribbon(72, 4);

  // Fusion / sphere / launch / impact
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
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x05020a, 1);

    this.camera = new THREE.OrthographicCamera(-0.28, 0.28, 0.5, -0.5, -10, 10);
    this.camera.position.z = 2;

    this.videoTexture = new THREE.VideoTexture(video);
    this.videoTexture.colorSpace = THREE.SRGBColorSpace;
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
        uPurpleTint: u(0),
        uPurpleSpill: u(0),
        uPurpleCenter: u(new THREE.Vector2()),
        uPurpleRadius: u(0.4),
        uDesaturate: u(0),
        uMotionBlur: u(0),
        uBlurDir: u(new THREE.Vector2(-0.7, 0.7)),
        uHeatCenter: u(new THREE.Vector2()),
        uHeatRadius: u(0.22),
        uHeatStrength: u(0),
        uTime: u(0),
        uExposure: u(1),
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
    this.scene.add(this.bgMesh);
    this.scene.add(this.fxGroup);

    // Orbs and finger glows
    this.orbRed = createQuad(
      ORB_FRAG,
      { uColor: u(RED), uTime: u(0), uIntensity: u(0), uSeed: u(0.7), uCoreSize: u(0.18) },
      6,
    );
    this.orbBlue = createQuad(
      ORB_FRAG,
      { uColor: u(BLUE), uTime: u(0), uIntensity: u(0), uSeed: u(4.3), uCoreSize: u(0.18) },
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

    // Fusion flash, vortex, sphere and burst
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
      { uColor: u(VIOLET), uTime: u(0), uIntensity: u(0), uSeed: u(2.2), uCoreSize: u(0.26) },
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

    for (const obj of [
      this.orbRed, this.orbBlue, this.fingerRed, this.fingerBlue,
      this.flash, this.vortex, this.sphereCore, this.disc, this.burst,
      this.sparkPoints, this.debrisMesh,
      this.orbitTrailRed.mesh, this.orbitTrailBlue.mesh,
      this.lightningGlow.mesh, this.lightningCore.mesh,
      this.launchTrail.mesh, this.impactLightning.mesh,
    ]) {
      this.fxGroup.add(obj);
    }

    // Post-processing: HDR bloom -> grain/chroma/vignette -> tone mapping + sRGB
    const renderTarget = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: 0,
    });
    this.composer = new EffectComposer(this.renderer, renderTarget);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.85, 0.55, 0.92);
    this.composer.addPass(this.bloom);
    this.finalPass = new ShaderPass(FINAL_PASS_SHADER);
    this.composer.addPass(this.finalPass);
    this.composer.addPass(new OutputPass());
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
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.width, this.height);
    this.bloom.setSize(this.width * dpr, this.height * dpr);
    this.finalPass.uniforms.uResolution.value.set(this.width * dpr, this.height * dpr);
  }

  render(dt: number, seq: SequenceSnapshot, hand: HandState, mapping: FrameMapping): void {
    this.time += dt;
    const t = this.time;
    const bg = this.bgMaterial.uniforms;

    bg.uTime.value = t;
    bg.uVideoAspect.value = mapping.videoAspect;
    bg.uScreenAspect.value = mapping.screenAspect;
    bg.uMirror.value = mapping.mirror ? 1 : 0;
    bg.uResolution.value.set(this.width * this.renderer.getPixelRatio(), this.height * this.renderer.getPixelRatio());
    this.finalPass.uniforms.uTime.value = t;
    this.finalPass.uniforms.uGrain.value = 0.042;

    // Reset per-frame uniforms; the active phase sets them below.
    bg.uPurpleTint.value = 0;
    bg.uPurpleSpill.value = 0;
    bg.uPurpleCenter.value.set(seq.anchor.x, seq.anchor.y);
    bg.uPurpleRadius.value = 0.38;
    bg.uDesaturate.value = 0;
    bg.uMotionBlur.value = 0;
    bg.uHeatStrength.value = 0;
    bg.uHeatCenter.value.set(seq.anchor.x, seq.anchor.y);
    bg.uExposure.value = 1;
    const shake = new THREE.Vector2();

    this.hideAllTransient();

    // Phase entry hooks (regenerate procedural bursts so nothing loops).
    if (seq.phase !== this.lastPhase) {
      this.onPhaseEnter(seq);
      this.lastPhase = seq.phase;
    }
    this.refreshProceduralDetail(this.time);

    switch (seq.phase) {
      case 'charge':
        this.updateCharge(seq, hand, t);
        break;
      case 'orbit':
        this.updateOrbit(seq, t);
        break;
      case 'fusion':
        this.updateFusion(seq, t, bg);
        break;
      case 'sphere':
        this.updateSphere(seq, t, bg);
        break;
      case 'launch':
        this.updateLaunch(seq, t, bg);
        break;
      case 'impact':
        this.updateImpact(seq, t, bg, shake);
        break;
      case 'fade':
        this.updateFade(seq, bg, shake);
        break;
    }

    this.updateSparks(dt);
    this.updateDebris(dt);
    bg.uShake.value.copy(shake);
    this.fxGroup.position.set(shake.x, shake.y, 0);

    this.composer.render(dt);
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
    if (seq.phase === 'fusion') {
      this.emitSparks(seq.anchor, 90, 0.42, VIOLET, 0.9);
      this.emitSparks(seq.anchor, 30, 0.55, WHITE_VIOLET, 1.1);
    } else if (seq.phase === 'sphere') {
      this.emitSparks(seq.anchor, 40, 0.28, WHITE_VIOLET, 0.7);
    } else if (seq.phase === 'impact') {
      this.spawnDebris(seq.anchor);
    }
  }

  // ---------- 1. Charge ----------
  private updateCharge(seq: SequenceSnapshot, hand: HandState, t: number): void {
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
    setFinger(this.fingerRed, hand.indexBase, hand.indexTip, 0.65 * pulse);
    setFinger(this.fingerBlue, hand.middleBase, hand.middleTip, 0.65 * pulse);

    const redTip = this.aboveTip(hand.indexBase, hand.indexTip, fingerLift, t, 0.0);
    const blueTip = this.aboveTip(hand.middleBase, hand.middleTip, fingerLift, t, 1.7);
    this.placeOrb(this.orbRed, redTip, 0.135, pulse, t);
    this.placeOrb(this.orbBlue, blueTip, 0.135, pulse, t);

    // Small room tint under the orbs.
    const bg = this.bgMaterial.uniforms;
    bg.uPurpleCenter.value.set(seq.anchor.x, seq.anchor.y);
    bg.uPurpleSpill.value = 0.10;
    bg.uPurpleRadius.value = 0.28;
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

  // ---------- 2. Orbit (0.65 s) ----------
  private orbitPos(localT: number, startSep: number, anchor: Vec2, indexSide: boolean): Vec2 {
    const e = smoothstep(0, 1, localT);
    const radius = startSep * (1 + 0.28 * Math.sin(Math.PI * e)) * (1 - e) + 0.002;
    const angle = localT * TAU * 1.85 + (indexSide ? 0 : Math.PI);
    return {
      x: anchor.x + Math.cos(angle) * radius,
      y: anchor.y + Math.sin(angle) * radius * 0.82,
    };
  }

  private updateOrbit(seq: SequenceSnapshot, t: number): void {
    const p = seq.phaseT;
    const startSep = Math.max(0.028, Math.min(0.12,
      Math.hypot(seq.startIndex.x - seq.startMiddle.x, seq.startIndex.y - seq.startMiddle.y) * 0.5));

    this.drawOrbitTrail(this.orbitTrailRed, p, startSep, seq.anchor, true, RED, t);
    this.drawOrbitTrail(this.orbitTrailBlue, p, startSep, seq.anchor, false, BLUE, t);

    const redPos = this.orbitPos(p, startSep, seq.anchor, true);
    const bluePos = this.orbitPos(p, startSep, seq.anchor, false);
    const orbSize = lerp(0.13, 0.085, p);
    this.placeOrb(this.orbRed, redPos, orbSize, 1.2 + 0.5 * p, t);
    this.placeOrb(this.orbBlue, bluePos, orbSize, 1.2 + 0.5 * p, t);

    if (Math.random() < 0.9) {
      this.emitSparks(redPos, 1, 0.11, RED, 0.5);
      this.emitSparks(bluePos, 1, 0.11, BLUE, 0.5);
    }

    const bg = this.bgMaterial.uniforms;
    bg.uPurpleTint.value = 0.12 * p * p;
    bg.uPurpleSpill.value = 0.14 * p;
    bg.uPurpleCenter.value.set(seq.anchor.x, seq.anchor.y);
  }

  private drawOrbitTrail(
    ribbon: Ribbon,
    p: number,
    startSep: number,
    anchor: Vec2,
    indexSide: boolean,
    color: THREE.Color,
    t: number,
  ): void {
    const samples = 64;
    const trailSpan = 0.48;
    const points: Vec2[] = [];
    const widths: number[] = [];
    const colors: THREE.Color[] = [];
    const alphas: number[] = [];
    for (let i = 0; i < samples; i++) {
      const f = i / (samples - 1);
      const local = Math.max(0, p - trailSpan * (1 - f));
      points.push(this.orbitPos(local, startSep, anchor, indexSide));
      widths.push(lerp(0.002, 0.024, Math.pow(f, 1.6)));
      colors.push(f > 0.85 ? WHITE_VIOLET : color);
      alphas.push(Math.pow(f, 1.4) * (0.65 + 0.35 * Math.sin(t * 20 + f * 6)));
    }
    ribbon.update(points, widths, colors, alphas);
  }

  // ---------- 3. Fusion (0.65 s) ----------
  private updateFusion(seq: SequenceSnapshot, t: number, bg: Record<string, THREE.IUniform>): void {
    const p = seq.phaseT;
    const flashEnv = Math.exp(-Math.pow((p - 0.09) / 0.11, 2));
    if (flashEnv > 0.01) {
      this.flash.visible = true;
      this.flash.position.set(seq.anchor.x, seq.anchor.y, 0);
      this.flash.scale.set(1.4, 1.4, 1);
      this.uniforms(this.flash).uIntensity.value = flashEnv * 3.6;
      this.uniforms(this.flash).uRadius.value = lerp(0.7, 1.7, p);
    }

    const vortexEnv = smoothstep(0.05, 0.28, p) * (1 - smoothstep(0.68, 1.0, p));
    if (vortexEnv > 0.01) {
      const size = lerp(0.22, 0.62, smoothstep(0.05, 0.75, p));
      this.vortex.visible = true;
      this.vortex.position.set(seq.anchor.x, seq.anchor.y, 0);
      this.vortex.scale.set(size, size, 1);
      this.uniforms(this.vortex).uTime.value = t;
      this.uniforms(this.vortex).uProgress.value = p;
      this.uniforms(this.vortex).uIntensity.value = vortexEnv * 1.75;
    }

    this.setShockwave(0, seq.anchor, lerp(0.08, 0.75, clamp((p - 0.18) / 0.82, 0, 1)),
      0.02, (1 - p) * 0.55 * smoothstep(0.18, 0.3, p), t);

    bg.uPurpleTint.value = lerp(0.15, 0.62, smoothstep(0.05, 0.95, p));
    bg.uPurpleSpill.value = 0.42 * p;
    bg.uPurpleCenter.value.set(seq.anchor.x, seq.anchor.y);
    bg.uPurpleRadius.value = lerp(0.3, 0.7, p);
    bg.uHeatCenter.value.set(seq.anchor.x, seq.anchor.y);
    bg.uHeatRadius.value = 0.18;
    bg.uHeatStrength.value = 0.5 * smoothstep(0.4, 1.0, p);
  }

  // ---------- 4. Sphere (1.0 s) ----------
  private updateSphere(seq: SequenceSnapshot, t: number, bg: Record<string, THREE.IUniform>): void {
    const p = seq.phaseT;
    const center = seq.anchor;
    const grow = smoothstep(0, 0.28, p);
    const coreSize = lerp(0.09, 0.195, grow) * (1 + 0.03 * Math.sin(t * 24));

    this.placeOrb(this.sphereCore, center, coreSize, 1.45 + 0.25 * Math.sin(t * 17), t);

    this.disc.visible = true;
    this.disc.position.set(center.x, center.y, 0);
    this.disc.rotation.set(1.02 + Math.sin(t * 1.7) * 0.28, 0, t * 0.55);
    const discSize = lerp(0.12, 0.44, grow);
    this.disc.scale.set(discSize, discSize, 1);
    this.uniforms(this.disc).uTime.value = t;
    this.uniforms(this.disc).uIntensity.value = 1.15 * grow;

    // Crackling lightning ring, regenerated every ~45 ms.
    const ringRadius = lerp(0.07, 0.135, grow) * (1 + 0.04 * Math.sin(t * 21));
    this.drawLightningRing(center, ringRadius, t, 0.03, this.lightningGlow, VIOLET, 0.055, 1.4);
    this.drawLightningRing(center, ringRadius, t, 0.009, this.lightningCore, WHITE_VIOLET, 0.011, 2.1);

    // Expanding faint shockwave rings (staggered).
    for (let i = 0; i < 3; i++) {
      const local = (p * 1.4 - i * 0.28);
      if (local > 0 && local < 1) {
        this.setShockwave(i, center, lerp(0.12, 0.62, local), 0.016,
          (1 - local) * 0.42, t);
      }
    }

    if (Math.random() < 0.85) {
      const a = Math.random() * TAU;
      const r = ringRadius * (0.8 + Math.random() * 0.5);
      this.emitSparks({ x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r },
        2, 0.16, Math.random() < 0.4 ? WHITE_VIOLET : VIOLET, 0.65);
    }

    bg.uPurpleTint.value = 0.52;
    bg.uPurpleSpill.value = 0.55;
    bg.uPurpleCenter.value.set(center.x, center.y);
    bg.uPurpleRadius.value = 0.48;
    bg.uHeatCenter.value.set(center.x, center.y);
    bg.uHeatRadius.value = 0.22;
    bg.uHeatStrength.value = grow;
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

  // ---------- 5. Launch (0.55 s) ----------
  private updateLaunch(seq: SequenceSnapshot, t: number, bg: Record<string, THREE.IUniform>): void {
    const p = seq.phaseT;
    const dir: Vec2 = { x: -0.62, y: 0.78 };
    const travel = Math.pow(p, 2.1) * 0.82;
    const pos: Vec2 = { x: seq.anchor.x + dir.x * travel, y: seq.anchor.y + dir.y * travel };
    const shrink = 1 - smoothstep(0.05, 1.0, p) * 0.9;

    this.placeOrb(this.sphereCore, pos, 0.19 * shrink, 1.7 * (1 - p * 0.5), t);
    this.disc.visible = true;
    this.disc.position.set(pos.x, pos.y, 0);
    this.disc.rotation.set(1.02, 0, t * 1.2);
    this.disc.scale.set(0.44 * shrink, 0.44 * shrink, 1);
    this.uniforms(this.disc).uTime.value = t;
    this.uniforms(this.disc).uIntensity.value = 1.0 * (1 - p);

    const ringRadius = 0.13 * shrink;
    this.drawLightningRing(pos, ringRadius, t, 0.009 * shrink, this.lightningCore,
      WHITE_VIOLET, 0.011 * shrink, 1.6 * (1 - p));

    // Thin tapering streak back toward the launch point.
    const points: Vec2[] = [];
    const widths: number[] = [];
    const colors: THREE.Color[] = [];
    const alphas: number[] = [];
    const tailT = Math.max(0, p - 0.42);
    for (let i = 0; i < 28; i++) {
      const f = i / 27;
      const lp = lerp(tailT, p, f);
      const d = Math.pow(lp, 2.1) * 0.82;
      points.push({ x: seq.anchor.x + dir.x * d, y: seq.anchor.y + dir.y * d });
      widths.push(lerp(0.001, 0.016 * shrink, Math.pow(f, 1.7)));
      colors.push(f > 0.8 ? WHITE_VIOLET : VIOLET);
      alphas.push(Math.pow(f, 1.3) * (1 - p * 0.45));
    }
    this.launchTrail.update(points, widths, colors, alphas);

    if (Math.random() < 0.8) {
      this.emitSparks(pos, 2, 0.12, WHITE_VIOLET, 0.4);
    }

    bg.uPurpleTint.value = 0.52 * (1 - smoothstep(0.0, 0.85, p));
    bg.uPurpleSpill.value = 0.45 * (1 - p);
    bg.uPurpleCenter.value.set(pos.x, pos.y);
    bg.uHeatCenter.value.set(pos.x, pos.y);
    bg.uHeatStrength.value = 0.8 * (1 - p);
  }

  // ---------- 6. Impact (1.05 s) ----------
  private updateImpact(
    seq: SequenceSnapshot,
    t: number,
    bg: Record<string, THREE.IUniform>,
    shake: THREE.Vector2,
  ): void {
    const p = seq.phaseT;
    const impact: Vec2 = {
      x: clamp(seq.anchor.x - 0.42, -0.18, 0.18),
      y: clamp(seq.anchor.y + 0.46, -0.05, 0.34),
    };

    // Brief desaturation + directional motion blur, then the burst.
    const pre = 1 - smoothstep(0.12, 0.30, p);
    bg.uDesaturate.value = pre * 0.82;
    bg.uMotionBlur.value = pre * 0.055;
    bg.uBlurDir.value.set(-0.62, 0.78);
    bg.uExposure.value = 1 - pre * 0.16;

    const burstEnv = smoothstep(0.12, 0.24, p) * (1 - smoothstep(0.45, 1.0, p));
    if (burstEnv > 0.01) {
      this.burst.visible = true;
      this.burst.position.set(impact.x, impact.y, 0);
      const size = lerp(0.6, 2.3, smoothstep(0.12, 0.6, p));
      this.burst.scale.set(size, size, 1);
      this.uniforms(this.burst).uTime.value = t;
      this.uniforms(this.burst).uProgress.value = clamp((p - 0.12) / 0.88, 0, 1);
      this.uniforms(this.burst).uIntensity.value = burstEnv * 2.1;
    }

    // Jagged lightning ring at the impact point.
    if (p > 0.14 && p < 0.85) {
      const env = smoothstep(0.14, 0.22, p) * (1 - smoothstep(0.55, 0.85, p));
      const r = lerp(0.06, 0.42, clamp((p - 0.14) / 0.71, 0, 1));
      this.drawImpactLightning(impact, r, t, 0.028, VIOLET, 1.6 * env);
      this.drawImpactLightning(impact, r, t, 0.008, WHITE_VIOLET, 2.2 * env);
      this.setShockwave(0, impact, r * 1.5, 0.02, env * 0.9, t);
      this.setShockwave(1, impact, r * 2.0, 0.012, env * 0.55, t);
    }

    if (p > 0.16 && p < 0.5 && Math.random() < 0.85) {
      this.emitSparks(impact, 6, 0.55, Math.random() < 0.35 ? WHITE_VIOLET : VIOLET, 0.85);
    }

    // Camera shake decaying from the blast.
    const shakeEnv = smoothstep(0.1, 0.2, p) * (1 - smoothstep(0.25, 0.95, p));
    const amp = 0.032 * shakeEnv;
    shake.set((Math.random() * 2 - 1) * amp, (Math.random() * 2 - 1) * amp);

    bg.uPurpleTint.value = burstEnv * 0.45;
    bg.uPurpleSpill.value = burstEnv * 0.4;
    bg.uPurpleCenter.value.set(impact.x, impact.y);
    bg.uPurpleRadius.value = 0.65;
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

  // ---------- 7. Fade back to clean camera ----------
  private updateFade(
    seq: SequenceSnapshot,
    bg: Record<string, THREE.IUniform>,
    shake: THREE.Vector2,
  ): void {
    const fade = 1 - smoothstep(0, 1, seq.phaseT);
    bg.uPurpleTint.value = 0.12 * fade;
    bg.uPurpleSpill.value = 0.1 * fade;
    bg.uPurpleCenter.value.set(seq.anchor.x, seq.anchor.y);
    bg.uDesaturate.value = 0.12 * fade;
    const amp = 0.006 * fade;
    shake.set((Math.random() * 2 - 1) * amp, (Math.random() * 2 - 1) * amp);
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
        this.sparkAlphas[i] = Math.pow(f, 0.8) * 1.4;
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
    this.composer.dispose();
    this.renderer.dispose();
    this.videoTexture.dispose();
  }
}
