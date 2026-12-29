import * as THREE from 'three';
import type { Vec2 } from '../geometry';
import { RIBBON_FRAG, RIBBON_VERT } from './shaders';

/** Reusable triangle-strip ribbon for light trails and procedural lightning. */
export class Ribbon {
  readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly alphas: Float32Array;
  private readonly uvs: Float32Array;
  private readonly maxPoints: number;

  constructor(maxPoints = 96, renderOrder = 4) {
    this.maxPoints = maxPoints;
    const verts = maxPoints * 2;
    this.positions = new Float32Array(verts * 3);
    this.colors = new Float32Array(verts * 3);
    this.alphas = new Float32Array(verts);
    this.uvs = new Float32Array(verts * 2);
    const indices = new Uint16Array((maxPoints - 1) * 6);
    for (let i = 0; i < maxPoints - 1; i++) {
      const o = i * 6;
      const a = i * 2;
      indices[o] = a;
      indices[o + 1] = a + 1;
      indices[o + 2] = a + 2;
      indices[o + 3] = a + 1;
      indices[o + 4] = a + 3;
      indices[o + 5] = a + 2;
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    this.geometry.setAttribute('aUv', new THREE.BufferAttribute(this.uvs, 2));
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.geometry.setDrawRange(0, 0);

    const material = new THREE.ShaderMaterial({
      vertexShader: RIBBON_VERT,
      fragmentShader: RIBBON_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
  }

  update(
    points: Vec2[],
    widths: number[],
    colors: THREE.Color[],
    alphas: number[],
  ): void {
    const n = Math.min(points.length, this.maxPoints);
    if (n < 2) {
      this.geometry.setDrawRange(0, 0);
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;
    this.geometry.setDrawRange(0, (n - 1) * 6);

    for (let i = 0; i < n; i++) {
      const p = points[i];
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(n - 1, i + 1)];
      let tx = next.x - prev.x;
      let ty = next.y - prev.y;
      const len = Math.hypot(tx, ty) || 1;
      tx /= len;
      ty /= len;
      const nx = -ty * widths[i] * 0.5;
      const ny = tx * widths[i] * 0.5;
      const c = colors[i];
      const a = alphas[i];
      const v = i / (n - 1);

      for (let side = 0; side < 2; side++) {
        const vi = i * 2 + side;
        const sign = side === 0 ? 1 : -1;
        this.positions[vi * 3] = p.x + nx * sign;
        this.positions[vi * 3 + 1] = p.y + ny * sign;
        this.positions[vi * 3 + 2] = 0;
        this.colors[vi * 3] = c.r;
        this.colors[vi * 3 + 1] = c.g;
        this.colors[vi * 3 + 2] = c.b;
        this.alphas[vi] = a;
        this.uvs[vi * 2] = side;
        this.uvs[vi * 2 + 1] = v;
      }
    }

    (this.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('aUv') as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
