// WebGL2 stage: HDR scene -> half-res bloom -> ACES + sRGB output.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { FXAAPass } from 'three/examples/jsm/postprocessing/FXAAPass.js';
import { COLORS, type CameraRig, type Stage } from '../contracts';

// Tunable against the Intel HD 630 target. Measured at 1080p with 10k arrows: 4x MSAA on the HDR target 31 fps,
// 2x 46 fps, none 60 fps. So no MSAA; FXAA on the tone-mapped image instead.
const BLOOM = { strength: 0.32, radius: 0.55, threshold: 1.0 };
/** Portrait frames are kept as wide as a landscape frame of this aspect. */
const FRAME_ASPECT = 1.25;
/** Landscape: the right rail covers about this share of the width and the caption sits low, so the subject centres in what is left. */
const SHIFT_X = 0.15;
const SHIFT_Y = 0.03;

const smoother = (t: number) => t * t * t * (t * (6 * t - 15) + 10);

/** Full-screen radial falloff behind everything; dithered so the dark ramp does not band in 8 bit. */
function backdrop(): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { uBg: { value: new THREE.Color(COLORS.bg) } },
    vertexShader: `varying vec2 vP; void main(){ vP = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }`,
    fragmentShader: `
      uniform vec3 uBg; varying vec2 vP;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main(){
        float r2 = dot(vP, vP);
        vec3 c = uBg * mix(2.1, 1.25, smoothstep(0.0, 1.9, r2));
        c *= 1.0 + (hash(gl_FragCoord.xy) - 0.5) * 0.05;
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  quad.renderOrder = -1000;
  return quad;
}

function disposeTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) {
      (mat as THREE.SpriteMaterial).map?.dispose();
      mat.dispose();
    }
  });
}

export function createStage(canvas: HTMLCanvasElement): Stage {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.setClearColor(COLORS.bg, 1);

  const scene = new THREE.Scene();
  scene.add(backdrop());

  const camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.05, 200);
  camera.position.set(0, 3, 12);

  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  // UnrealBloomPass halves the size it is handed; resize() hands it half size, so its blur chain starts at quarter res.
  // A soft glow loses nothing visible there, and it was the largest GPU cost after the scene itself.
  const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), BLOOM.strength, BLOOM.radius, BLOOM.threshold);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  composer.addPass(new FXAAPass());

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 2;
  controls.maxDistance = 60;

  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const groups: THREE.Group[] = [];

  // Camera tween. The person's own orbit gesture always wins over it.
  const from = { pos: new THREE.Vector3(), tgt: new THREE.Vector3(), fov: 36 };
  const to = { pos: new THREE.Vector3(), tgt: new THREE.Vector3(), fov: 36 };
  let tweenT = 1;
  let tweenDur = 0;
  let lastRig: CameraRig | null = null;
  let userOrbited = false;
  controls.addEventListener('start', () => {
    tweenT = 1;
    userOrbited = true;
  });

  /** Fills `to`, pulled back along the view axis when the frame is narrower than FRAME_ASPECT. */
  function solve(rig: CameraRig): void {
    to.tgt.fromArray(rig.target);
    to.pos.fromArray(rig.position).sub(to.tgt);
    to.pos.multiplyScalar(Math.max(1, FRAME_ASPECT / camera.aspect)).add(to.tgt);
    to.fov = rig.fov ?? 36;
  }

  function applyCut(): void {
    camera.position.copy(to.pos);
    controls.target.copy(to.tgt);
    camera.fov = to.fov;
    camera.updateProjectionMatrix();
    tweenT = 1;
  }

  const stage: Stage = {
    scene,
    camera,
    renderer,
    moveCamera(rig, seconds = 2) {
      lastRig = rig;
      userOrbited = false;
      solve(rig);
      if (seconds <= 0 || reduced()) return applyCut();
      from.pos.copy(camera.position);
      from.tgt.copy(controls.target);
      from.fov = camera.fov;
      tweenDur = seconds;
      tweenT = 0;
    },
    render(wallDt) {
      if (tweenT < 1) {
        tweenT = Math.min(1, tweenT + wallDt / tweenDur);
        const e = smoother(tweenT);
        camera.position.lerpVectors(from.pos, to.pos, e);
        controls.target.lerpVectors(from.tgt, to.tgt, e);
        camera.fov = from.fov + (to.fov - from.fov) * e;
        camera.updateProjectionMatrix();
        camera.lookAt(controls.target);
      } else {
        controls.update();
      }
      composer.render(wallDt);
    },
    resize(width, height, pixelRatio) {
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      composer.setPixelRatio(pixelRatio);
      composer.setSize(width, height);
      bloom.setSize(Math.round((width * pixelRatio) / 2), Math.round((height * pixelRatio) / 2));
      camera.aspect = width / Math.max(1, height);
      const portrait = matchMedia('(max-aspect-ratio: 1/1)').matches;
      if (portrait) camera.clearViewOffset();
      else camera.setViewOffset(width, height, SHIFT_X * width, SHIFT_Y * height, width, height);
      // Portrait is a scrolling page: vertical swipes and the wheel belong to it, horizontal drags still orbit.
      canvas.style.touchAction = portrait ? 'pan-y' : 'none';
      controls.enableZoom = !portrait;
      camera.updateProjectionMatrix();
      // Keep the authored framing through a rotation unless the person has taken over.
      if (lastRig && !userOrbited && tweenT >= 1) {
        solve(lastRig);
        applyCut();
      } else if (lastRig && tweenT < 1) {
        solve(lastRig);
      }
    },
    group() {
      const g = new THREE.Group();
      scene.add(g);
      groups.push(g);
      return g;
    },
    clear() {
      for (const g of groups) {
        scene.remove(g);
        disposeTree(g);
      }
      groups.length = 0;
    },
  };
  return stage;
}
