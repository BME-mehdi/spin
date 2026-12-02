// Visual primitives. Every scene works in physics coordinates (z along B0) inside physicsRoot().
import * as THREE from 'three';
import { COLORS, type CameraRig, type Stage } from '../contracts';
import type { Ensemble } from '../physics/bloch';

const linear = (hex: string) => new THREE.Color(hex);

/** Group whose local axes are the physics axes: +z (B0) renders up. Handedness is preserved. */
export function physicsRoot(stage: Stage): THREE.Group {
  const g = stage.group();
  g.rotation.x = -Math.PI / 2;
  return g;
}

/** Camera rig given in physics coordinates. */
export function rig(pos: [number, number, number], tgt: [number, number, number] = [0, 0, 0], fov?: number): CameraRig {
  return { position: [pos[0], pos[2], -pos[1]], target: [tgt[0], tgt[2], -tgt[1]], fov };
}

/** Rate limit for equation flashes while a slider is being dragged. */
export function throttled(fn: () => void, ms: number): () => void {
  let last = -Infinity;
  return () => {
    const now = performance.now();
    if (now - last >= ms) {
      last = now;
      fn();
    }
  };
}

// ------------------------------------------------------------------ arrows

/** Unit arrow: z in 0..1 along the axis, aHead picks shaft or head. Radii are unit, scaled in the shader. */
function arrowGeometry(segShaft: number, segHead: number): THREE.InstancedBufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const head: number[] = [];
  const idx: number[] = [];
  const vert = (x: number, y: number, z: number, nx: number, ny: number, nz: number, h: number) => {
    pos.push(x, y, z);
    nor.push(nx, ny, nz);
    head.push(h);
    return pos.length / 3 - 1;
  };
  for (let i = 0; i < segShaft; i++) {
    const a = (i / segShaft) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    vert(c, s, 0, c, s, 0, 0);
    vert(c, s, 1, c, s, 0, 0);
    const j = (i + 1) % segShaft;
    idx.push(2 * i, 2 * j, 2 * i + 1, 2 * j, 2 * j + 1, 2 * i + 1);
  }
  const ringStart = pos.length / 3;
  const slope = 0.45; // cone normal tilt towards the tip
  for (let i = 0; i < segHead; i++) {
    const a = (i / segHead) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    vert(c, s, 0, c, s, slope, 1);
    const am = ((i + 0.5) / segHead) * Math.PI * 2;
    vert(0, 0, 1, Math.cos(am), Math.sin(am), slope, 1);
    const j = (i + 1) % segHead;
    idx.push(ringStart + 2 * i, ringStart + 2 * j, ringStart + 2 * i + 1);
  }
  const capStart = pos.length / 3;
  for (let i = 0; i < segHead; i++) {
    const a = (i / segHead) * Math.PI * 2;
    vert(Math.cos(a), Math.sin(a), 0, 0, 0, -1, 1);
    if (i > 1) idx.push(capStart, capStart + i, capStart + i - 1);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aHead', new THREE.Float32BufferAttribute(head, 1));
  g.setIndex(idx);
  return g;
}

/**
 * The colour code: z^2 of the unit vector is the longitudinal share. A straight RGB mix of gold and
 * cyan passes through green, a hue the code does not use, so green is pulled down mid-way and the
 * blend runs through a neutral instead.
 */
const BLEND_GLSL = /* glsl */ `
  vec3 physColor(vec3 cyan, vec3 gold, float t){
    t = t * t * (3.0 - 2.0 * t); // monotonic in the share, and keeps a mostly-gold vector reading as gold
    vec3 c = mix(cyan, gold, t);
    float mid = 4.0 * t * (1.0 - t);
    c.g *= 1.0 - 0.25 * mid * mid;
    return c;
  }`;

const ARROW_VERT = /* glsl */ `
  attribute vec3 aPos; attribute vec3 aVec; attribute vec3 aColor; attribute float aHead;
  uniform float uRadius, uHeadLen, uHeadRadius, uPhi, uFixed, uGain, uHeadBoost, uFogNear, uFogFar;
  uniform vec3 uGold, uCyan;
  varying vec3 vCol; varying vec3 vN; varying vec3 vV; varying float vFog;
  ${BLEND_GLSL}
  void main(){
    // Lab-frame rotation Rz(-phi) applied here so a rigid precession costs no upload.
    float c = cos(uPhi), s = sin(uPhi);
    vec3 v = vec3(c * aVec.x + s * aVec.y, -s * aVec.x + c * aVec.y, aVec.z);
    float len = length(v);
    vec3 d = len > 1e-6 ? v / len : vec3(0.0, 0.0, 1.0);
    vec3 u = normalize(abs(d.z) < 0.99 ? cross(d, vec3(0.0, 0.0, 1.0)) : cross(d, vec3(1.0, 0.0, 0.0)));
    vec3 w = cross(d, u);
    float head = min(uHeadLen, 0.5 * len);
    float k = head / uHeadLen;
    float r = (aHead > 0.5 ? uHeadRadius : uRadius) * k;
    float along = aHead > 0.5 ? len - head + position.z * head : position.z * (len - head);
    vec3 p = aPos + d * along + (u * position.x + w * position.y) * r;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vN = normalMatrix * (u * normal.x + w * normal.y + d * normal.z);
    vV = -mv.xyz;
    vec3 phys = physColor(uCyan, uGold, d.z * d.z);
    vCol = mix(phys, vec3(1.0), uFixed) * aColor * uGain * (aHead > 0.5 ? uHeadBoost : 1.0);
    vFog = uFogFar > 0.0 ? smoothstep(uFogNear, uFogFar, -mv.z) : 0.0;
    gl_Position = projectionMatrix * mv;
  }`;

const ARROW_FRAG = /* glsl */ `
  uniform vec3 uBg;
  varying vec3 vCol; varying vec3 vN; varying vec3 vV; varying float vFog;
  void main(){
    vec3 n = normalize(vN);
    vec3 v = normalize(vV);
    float ndv = abs(dot(n, v));
    float key = max(dot(n, normalize(vec3(0.35, 0.75, 0.55))), 0.0);
    vec3 c = vCol * (0.5 + 0.45 * key + 0.35 * pow(1.0 - ndv, 3.0));
    gl_FragColor = vec4(mix(c, uBg, vFog), 1.0);
  }`;

/**
 * Written every frame. Its own class gives V8 a double field that is updated in place; a plain
 * { value } shares its shape with colour uniforms, so every write would box a new number.
 */
class PhaseUniform {
  value = 0.5; // a non-integer first, so the field is a double
  constructor() { this.value = 0; }
}

export interface SpinFieldOpts {
  radius?: number; headLength?: number; headRadius?: number;
  segShaft?: number; segHead?: number;
  gain?: number; headBoost?: number;
  fog?: [number, number];
  /** Set to paint one fixed colour instead of the longitudinal/transverse blend. */
  fixedColor?: string;
  depthTest?: boolean;
}

/**
 * N arrows in one draw call. pos and vec (tail and tail-to-tip) and col (colour multiplier)
 * are 3N Float32Arrays; write them, then call commit().
 * Default 5/5 segments is 18 triangles per arrow.
 */
export class SpinField {
  readonly mesh: THREE.Mesh;
  readonly pos: Float32Array;
  readonly vec: Float32Array;
  readonly col: Float32Array;
  readonly n: number;
  private readonly aPos: THREE.InstancedBufferAttribute;
  private readonly aVec: THREE.InstancedBufferAttribute;
  private readonly aCol: THREE.InstancedBufferAttribute;
  private readonly mat: THREE.ShaderMaterial;

  constructor(n: number, o: SpinFieldOpts = {}) {
    this.n = n;
    this.pos = new Float32Array(3 * n);
    this.vec = new Float32Array(3 * n);
    this.col = new Float32Array(3 * n).fill(1);
    const g = arrowGeometry(o.segShaft ?? 5, o.segHead ?? 5);
    g.instanceCount = n;
    this.aPos = new THREE.InstancedBufferAttribute(this.pos, 3);
    this.aVec = new THREE.InstancedBufferAttribute(this.vec, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.InstancedBufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aPos', this.aPos);
    g.setAttribute('aVec', this.aVec);
    g.setAttribute('aColor', this.aCol);
    const fixed = o.fixedColor ? linear(o.fixedColor) : null;
    if (fixed) for (let i = 0; i < 3 * n; i += 3) fixed.toArray(this.col, i);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: ARROW_VERT,
      fragmentShader: ARROW_FRAG,
      depthTest: o.depthTest ?? true,
      uniforms: {
        uRadius: { value: o.radius ?? 0.05 },
        uHeadLen: { value: o.headLength ?? 0.3 },
        uHeadRadius: { value: o.headRadius ?? 0.13 },
        uPhi: new PhaseUniform(),
        uFixed: { value: fixed ? 1 : 0 },
        uGain: { value: o.gain ?? 1 },
        uHeadBoost: { value: o.headBoost ?? 1.5 },
        uFogNear: { value: o.fog?.[0] ?? 0 },
        uFogFar: { value: o.fog?.[1] ?? 0 },
        uGold: { value: linear(COLORS.mz) },
        uCyan: { value: linear(COLORS.mxy) },
        uBg: { value: linear(COLORS.bg) },
      },
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
  }

  /** Precession phase; every arrow renders as Rz(-phi) * vec. */
  set phi(v: number) { this.mat.uniforms.uPhi.value = v; }
  set gain(v: number) { this.mat.uniforms.uGain.value = v; }

  commit(): void { this.aVec.needsUpdate = true; }
  commitColors(): void { this.aCol.needsUpdate = true; }
  commitPositions(): void { this.aPos.needsUpdate = true; }
}

/** One emissive arrow: same shader as the crowd, more facets. */
export class Arrow extends SpinField {
  constructor(o: SpinFieldOpts = {}) {
    super(1, { segShaft: 16, segHead: 24, gain: 1.05, headBoost: 1.15, ...o });
  }
  set(x: number, y: number, z: number): void {
    this.vec[0] = x;
    this.vec[1] = y;
    this.vec[2] = z;
    this.commit();
  }
  at(x: number, y: number, z: number): this {
    this.pos[0] = x;
    this.pos[1] = y;
    this.pos[2] = z;
    this.commitPositions();
    return this;
  }
}

// ------------------------------------------------------------------ trail / ribbon

/** Screen-space ribbon over the last `capacity` points; oldest fades out. */
export class Trail {
  readonly mesh: THREE.Mesh;
  readonly points: Float32Array;
  private count = 0;
  private readonly buf: THREE.InstancedInterleavedBuffer;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly cap: number;

  constructor(capacity: number, o: { width?: number; gain?: number; fixedColor?: string; fadePow?: number } = {}) {
    this.cap = capacity;
    this.points = new Float32Array(3 * capacity);
    const g = new THREE.InstancedBufferGeometry();
    // x: 0 at segment start, 1 at segment end. y: ribbon side.
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.buf = new THREE.InstancedInterleavedBuffer(this.points, 3, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aA', new THREE.InterleavedBufferAttribute(this.buf, 3, 0));
    g.setAttribute('aB', new THREE.InterleavedBufferAttribute(this.buf, 3, 3));
    g.instanceCount = 0;
    this.geo = g;
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      // Max, not add: a path that retraces itself stays one path instead of blowing out into a ring.
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      side: THREE.DoubleSide,
      uniforms: {
        uWidth: { value: o.width ?? 0.006 },
        uCount: { value: 1 },
        uGain: { value: o.gain ?? 1.6 },
        uFadePow: { value: o.fadePow ?? 1.5 },
        uFixed: { value: o.fixedColor ? 1 : 0 },
        uColor: { value: linear(o.fixedColor ?? COLORS.text) },
        uGold: { value: linear(COLORS.mz) },
        uCyan: { value: linear(COLORS.mxy) },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aA; attribute vec3 aB;
        uniform float uWidth, uCount, uGain, uFadePow, uFixed; uniform vec3 uColor, uGold, uCyan;
        varying vec3 vCol; varying float vS;
        ${BLEND_GLSL}
        void main(){
          vec4 a = projectionMatrix * modelViewMatrix * vec4(aA, 1.0);
          vec4 b = projectionMatrix * modelViewMatrix * vec4(aB, 1.0);
          float aspect = projectionMatrix[1][1] / projectionMatrix[0][0];
          vec2 sa = a.xy / a.w * vec2(aspect, 1.0);
          vec2 sb = b.xy / b.w * vec2(aspect, 1.0);
          vec2 t = sb - sa;
          float l = length(t);
          vec2 n = l > 1e-6 ? vec2(-t.y, t.x) / l : vec2(0.0, 1.0);
          vec4 p = position.x < 0.5 ? a : b;
          p.xy += n / vec2(aspect, 1.0) * position.y * uWidth * p.w;
          gl_Position = p;
          vS = position.y;
          float age = (float(gl_InstanceID) + position.x) / uCount;
          vec3 at = position.x < 0.5 ? aA : aB;
          float l2 = max(dot(at, at), 1e-8);
          vec3 phys = physColor(uCyan, uGold, at.z * at.z / l2);
          vCol = mix(phys, uColor, uFixed) * uGain * pow(age, uFadePow);
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vCol; varying float vS;
        void main(){
          float e = 1.0 - vS * vS;
          gl_FragColor = vec4(vCol * e, 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
  }

  /** Append a point, sliding older ones down. */
  push(x: number, y: number, z: number): void {
    if (this.count === this.cap) this.points.copyWithin(0, 3);
    else this.count++;
    const i = 3 * (this.count - 1);
    this.points[i] = x;
    this.points[i + 1] = y;
    this.points[i + 2] = z;
    this.flush(this.count);
  }

  /** Publish the first n points written directly into `points`. */
  flush(n: number): void {
    this.count = n;
    this.geo.instanceCount = Math.max(0, n - 1);
    this.mat.uniforms.uCount.value = Math.max(1, n - 1);
    this.buf.needsUpdate = true;
  }

  clear(): void { this.flush(0); }
  set gain(v: number) { this.mat.uniforms.uGain.value = v; }
}

// ------------------------------------------------------------------ field lines

const LINES_PER_TESLA = 7;
const MAX_LINES = Math.ceil(7 * LINES_PER_TESLA);

/**
 * Straight lines, because B0 inside the bore is uniform. Line density is proportional to B:
 * points come from a low-discrepancy sequence over a disc, so every prefix fills it evenly.
 */
export class FieldLines {
  readonly group = new THREE.Group();
  private readonly uCount = { value: 0 };

  constructor(o: { radius?: number; height?: number; hollow?: number } = {}) {
    const R = o.radius ?? 5.5;
    const H = o.height ?? 11;
    const hollow = o.hollow ?? 1.2;
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 8, 16, true);
    cyl.rotateX(Math.PI / 2);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', cyl.getAttribute('position'));
    g.setAttribute('normal', cyl.getAttribute('normal'));
    g.setIndex(cyl.getIndex());
    const xy = new Float32Array(2 * MAX_LINES);
    const order = new Float32Array(MAX_LINES);
    const plastic = 1.32471795724474602596;
    for (let i = 0; i < MAX_LINES; i++) {
      const u = (0.5 + (i + 1) / plastic) % 1;
      const v = (0.5 + (i + 1) / (plastic * plastic)) % 1;
      const r = Math.sqrt(hollow * hollow + u * (R * R - hollow * hollow));
      xy[2 * i] = r * Math.cos(v * 2 * Math.PI);
      xy[2 * i + 1] = r * Math.sin(v * 2 * Math.PI);
      order[i] = i;
    }
    g.setAttribute('aXY', new THREE.InstancedBufferAttribute(xy, 2));
    g.setAttribute('aOrder', new THREE.InstancedBufferAttribute(order, 1));
    g.instanceCount = MAX_LINES;

    const make = (radius: number, gain: number, shell: boolean) => {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uCount: this.uCount,
          uR: { value: radius },
          uH: { value: H },
          uGain: { value: gain },
          uShell: { value: shell ? 1 : 0 },
          uColor: { value: linear(COLORS.field) },
        },
        vertexShader: /* glsl */ `
          attribute vec2 aXY; attribute float aOrder;
          uniform float uCount, uR, uH;
          varying vec3 vN; varying vec3 vV; varying float vA;
          void main(){
            vec3 p = vec3(aXY + position.xy * uR, position.z * uH);
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            vN = normalMatrix * normal;
            vV = -mv.xyz;
            float ends = 1.0 - smoothstep(0.28, 0.5, abs(position.z));
            vA = ends * clamp(uCount - aOrder, 0.0, 1.0);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor; uniform float uGain, uShell;
          varying vec3 vN; varying vec3 vV; varying float vA;
          void main(){
            float ndv = abs(dot(normalize(vN), normalize(vV)));
            float k = mix(1.0, ndv * ndv * ndv, uShell);
            gl_FragColor = vec4(uColor * uGain * k * vA, 1.0);
          }`,
      });
      const m = new THREE.Mesh(g, mat);
      m.frustumCulled = false;
      this.group.add(m);
    };
    make(0.012, 0.2, false);
    make(0.11, 0.05, true);
  }

  /** Number of lines is proportional to field strength. Fractional counts fade the newest line in. */
  setField(B: number): void { this.uCount.value = LINES_PER_TESLA * B; }
}

// ------------------------------------------------------------------ surfaces

/** Unlit HDR surface with a fresnel term. rim = 0 and base > 0 is flat; base = 0 and rim > 0 is an edge glow. */
export function glowMaterial(color: string, o: { base?: number; rim?: number; pow?: number; additive?: boolean; side?: THREE.Side } = {}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: !!o.additive,
    depthWrite: !o.additive,
    blending: o.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: o.side ?? THREE.FrontSide,
    uniforms: {
      uColor: { value: linear(color) },
      uBase: { value: o.base ?? 1 },
      uRim: { value: o.rim ?? 0 },
      uPow: { value: o.pow ?? 3 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV;
      void main(){
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalMatrix * normal; vV = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uBase, uRim, uPow;
      varying vec3 vN; varying vec3 vV;
      void main(){
        float ndv = abs(dot(normalize(vN), normalize(vV)));
        gl_FragColor = vec4(uColor * (uBase + uRim * pow(1.0 - ndv, uPow)), 1.0);
      }`,
  });
}

/** The proton: a soft lit ball plus a thin halo shell. */
export function protonMesh(radius: number): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: linear('#ffe9cf') } },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV;
      void main(){
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalMatrix * normal; vV = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; varying vec3 vN; varying vec3 vV;
      void main(){
        vec3 n = normalize(vN); vec3 v = normalize(vV);
        float key = max(dot(n, normalize(vec3(0.4, 0.8, 0.45))), 0.0);
        float rim = pow(1.0 - abs(dot(n, v)), 2.5);
        gl_FragColor = vec4(uColor * (0.1 + 1.0 * key * key + 0.75 * rim), 1.0);
      }`,
  });
  g.add(new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 32), body));
  // Brightest on the axis of view and gone at the silhouette, so the halo has no visible edge.
  const halo = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: linear('#ffc98a') } },
    vertexShader: body.vertexShader,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; varying vec3 vN; varying vec3 vV;
      void main(){
        float ndv = abs(dot(normalize(vN), normalize(vV)));
        gl_FragColor = vec4(uColor * 0.2 * ndv * ndv * ndv, 1.0);
      }`,
  });
  g.add(new THREE.Mesh(new THREE.SphereGeometry(radius * 1.9, 32, 24), halo));
  return g;
}

/** Open cone with apex at the origin, around +z (sign = 1) or -z (sign = -1), as a thin additive shell. */
export function coneShell(tiltRad: number, length: number, color: string, sign = 1, rim = 0.5): THREE.Group {
  const h = Math.abs(Math.cos(tiltRad)) * length;
  const r = Math.sin(tiltRad) * length;
  const geo = new THREE.CylinderGeometry(r, 0, h, 72, 1, true);
  geo.rotateX(Math.PI / 2);
  geo.translate(0, 0, h / 2);
  const m = new THREE.Mesh(geo, glowMaterial(color, { base: 0.03, rim, pow: 2.5, additive: true, side: THREE.DoubleSide }));
  const rimRing = new THREE.Mesh(new THREE.TorusGeometry(r, 0.008, 6, 128), glowMaterial(color, { base: 0.8, additive: true }));
  rimRing.position.z = h;
  const g = new THREE.Group();
  g.add(m, rimRing);
  if (sign < 0) g.rotation.x = Math.PI;
  return g;
}

/** Thin reference sphere of radius r: equator and two meridians. M's tip lives on it when |M| = 1. */
export function blochGuide(r: number): THREE.Group {
  const g = new THREE.Group();
  const ringMat = glowMaterial(COLORS.muted, { base: 0.24, additive: true });
  const ring = () => new THREE.Mesh(new THREE.TorusGeometry(r, 0.005, 6, 160), ringMat);
  const a = ring();
  const b = ring();
  b.rotation.x = Math.PI / 2;
  const c = ring();
  c.rotation.y = Math.PI / 2;
  const shell = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 32), glowMaterial(COLORS.field, { base: 0, rim: 0.1, pow: 3, additive: true }));
  g.add(a, b, c, shell);
  return g;
}

/** Polar floor grid at height z: rings and spokes that fade with radius. Depth cue and precession reference. */
export function polarGrid(z: number, radius = 9): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: linear(COLORS.field) }, uR: { value: radius } },
    vertexShader: /* glsl */ `
      varying vec2 vP;
      void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uR; varying vec2 vP;
      const float TAU = 6.2831853;
      float line(float x, float w){ return 1.0 - smoothstep(0.0, 1.5, abs(fract(x - 0.5) - 0.5) / max(w, 1e-4)); }
      void main(){
        float r = length(vP);
        float rings = line(r, fwidth(r));
        float a = atan(vP.y, vP.x) / TAU * 24.0;
        float spokes = r > 1.0 ? line(a, fwidth(a) ) : 0.0;
        float fade = 1.0 - smoothstep(0.25 * uR, uR, r);
        gl_FragColor = vec4(uColor * (max(rings, spokes * 0.7)) * fade * fade * 0.11, 1.0);
      }`,
  });
  const m = new THREE.Mesh(new THREE.CircleGeometry(radius, 96), mat);
  m.position.z = z;
  return m;
}

/** Text that always faces the camera. Size is world height. backed keeps it readable over a busy field. */
export function label(text: string, color: string, size = 0.34, backed = false): THREE.Sprite {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const px = 64;
  const font = `500 ${px}px "Hanken Grotesk Variable", system-ui, sans-serif`;
  ctx.font = font;
  c.width = Math.ceil(ctx.measureText(text).width) + 32;
  c.height = Math.ceil(px * 1.4);
  if (backed) {
    ctx.fillStyle = COLORS.bg;
    ctx.globalAlpha = 0.82;
    ctx.beginPath();
    ctx.roundRect(0, 0, c.width, c.height, 12);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, 16, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true }));
  s.scale.set((size * c.width) / c.height, size, 1);
  s.material.color.setScalar(1.25); // ACES dims mid-tones; this keeps labels at the text colour
  s.renderOrder = 10;
  return s;
}

/** Axis arrows in a group, with primed labels when they belong to the rotating frame. */
export function frameAxes(len: number, names: [string, string]): THREE.Group {
  const g = new THREE.Group();
  const opts = { fixedColor: COLORS.muted, radius: 0.012, headRadius: 0.05, headLength: 0.16, gain: 0.8 } as const;
  const x = new Arrow(opts);
  x.set(len, 0, 0);
  const y = new Arrow(opts);
  y.set(0, len, 0);
  const lx = label(names[0], COLORS.muted, 0.3);
  lx.position.set(len + 0.28, 0, 0);
  const ly = label(names[1], COLORS.muted, 0.3);
  ly.position.set(0, len + 0.28, 0);
  g.add(x.mesh, y.mesh, lx, ly);
  return g;
}

const COPPER = linear('#a8703a');
const CYAN = linear(COLORS.mxy);

/**
 * Receive coil with its axis along +x, so it measures the x component of M (uniform B_r along x).
 * coupling sets the wire brightness, flux the sheet of light through the loop.
 */
export class RxCoil {
  readonly group = new THREE.Group();
  private readonly wire: THREE.ShaderMaterial;
  private readonly sheet: THREE.ShaderMaterial;

  constructor(radius: number) {
    this.wire = glowMaterial('#a8703a', { base: 1, rim: 0.6, pow: 2 });
    const turns = 3;
    const geo = new THREE.TorusGeometry(radius, 0.045, 12, 96);
    geo.rotateY(Math.PI / 2);
    for (let i = 0; i < turns; i++) {
      const m = new THREE.Mesh(geo, this.wire);
      m.position.x = (i - (turns - 1) / 2) * 0.14;
      this.group.add(m);
    }
    this.sheet = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uFlux: { value: 0 }, uColor: { value: linear(COLORS.mxy) } },
      vertexShader: `varying vec2 vU; void main(){ vU = uv - 0.5; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uFlux; uniform vec3 uColor; varying vec2 vU;
        void main(){
          float r = length(vU) * 2.0;
          gl_FragColor = vec4(uColor * uFlux * (0.35 + 0.65 * r * r), 1.0);
        }`,
    });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.985, 64), this.sheet);
    disc.rotation.y = Math.PI / 2;
    this.group.add(disc);
  }

  /** coupling: |Mxy|, 0..1. flux: instantaneous |Mx|, 0..1. */
  set(coupling: number, flux: number): void {
    // Copper at rest; as it couples, the coil takes on the signal's colour.
    (this.wire.uniforms.uColor.value as THREE.Color).copy(COPPER).lerp(CYAN, coupling).multiplyScalar(0.45 + 1.6 * coupling);
    this.sheet.uniforms.uFlux.value = 0.75 * flux;
  }
}

// ------------------------------------------------------------------ ensemble fan

const PULSE_RATE = (Math.PI / 2) / 0.45; // rad per wall second: a 90 degree hard pulse plays in 0.45 s

/**
 * An Ensemble drawn as a fan from one origin, with its mean as a big arrow.
 * Hard pulses are exact rotations played out in small increments with the physics clock held,
 * since they are effectively instantaneous against T2*.
 */
export class EnsembleView {
  readonly group = new THREE.Group();
  readonly fan: SpinField;
  readonly net: Arrow;
  mx = 0; my = 0; mz = 1; mxy = 0;
  private readonly b1: Arrow;
  private readonly stride: number;
  private left = 0;
  private sign = 1;
  private phase = 0;
  private done: (() => void) | null = null;

  constructor(private readonly ens: Ensemble, private readonly R: number, drawn: number) {
    this.stride = Math.max(1, Math.floor(ens.n / drawn));
    this.fan = new SpinField(Math.floor(ens.n / this.stride), { radius: 0.0065, headRadius: 0.03, headLength: 0.12, gain: 0.8, headBoost: 1.25 });
    this.net = new Arrow({ radius: 0.055, headRadius: 0.15, headLength: 0.36, gain: 1.4 });
    this.b1 = new Arrow({ fixedColor: COLORS.rf, radius: 0.04, headRadius: 0.11, headLength: 0.28, gain: 1.3 });
    this.group.add(this.fan.mesh, this.net.mesh, this.b1.mesh);
    this.refreshNet();
    this.draw();
  }

  get pulsing(): boolean { return this.left > 0; }

  /** Start a hard pulse about (cos phase, sin phase, 0). */
  pulse(flipRad: number, phaseRad: number, done?: () => void): void {
    this.left = Math.abs(flipRad);
    this.sign = Math.sign(flipRad);
    this.phase = phaseRad;
    this.done = done ?? null;
    this.b1.set(1.5 * Math.cos(phaseRad), 1.5 * Math.sin(phaseRad), 0);
  }

  /** Advance the pulse; returns true while the physics clock should stay held. */
  stepPulse(dt: number): boolean {
    if (this.left <= 0) return false;
    const a = Math.min(this.left, PULSE_RATE * dt);
    this.ens.hardPulse(this.sign * a, this.phase);
    this.left -= a;
    if (this.left <= 0) {
      this.b1.set(0, 0, 0);
      const d = this.done;
      this.done = null;
      d?.();
    }
    return true;
  }

  /** Mean over all isochromats, not only the drawn ones. */
  refreshNet(): void {
    const { mx, my, mz, n } = this.ens;
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < n; i++) { x += mx[i]; y += my[i]; z += mz[i]; }
    this.mx = x / n;
    this.my = y / n;
    this.mz = z / n;
    this.mxy = Math.hypot(this.mx, this.my);
  }

  /** Copy the ensemble into the instance buffers. Allocation free. */
  draw(): void {
    const { mx, my, mz } = this.ens;
    const v = this.fan.vec;
    const { R, stride } = this;
    for (let i = 0, k = 0; k < v.length; i += stride, k += 3) {
      v[k] = mx[i] * R;
      v[k + 1] = my[i] * R;
      v[k + 2] = mz[i] * R;
    }
    this.fan.commit();
    this.net.set(this.mx * R, this.my * R, this.mz * R);
  }

  /** Lab-frame rotation of everything shown. */
  set phi(v: number) {
    this.fan.phi = v;
    this.net.phi = v;
    this.b1.phi = v;
  }
}
