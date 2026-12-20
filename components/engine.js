// Three.js interior viewer: walk mode (drag to look, WASD/arrows to move, wheel/pinch to step)
// plus an orbit "overview". Room views come from cameras exported in the GLB.
//
// Performance: frames are drawn only while something changes, the sun's shadow map is drawn
// once per model, shaders compile in the background, the number of lamps is capped, and the
// resolution drops a step on slow GPUs while moving.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const EYE_HEIGHT = 1.6;
const WALK_SPEED = 2.2; // m/s, Shift doubles
// Every light adds to every material's shader; dozens of them can freeze Windows GPUs for minutes.
const MAX_LAMPS = 11; // plus the sun
const MAX_DPR = 1.5; // sharper than this costs a lot of GPU for little visible gain
const MIN_DPR = 0.75;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (rate, dt) => 1 - Math.exp(-rate * dt); // frame-rate independent smoothing

export class InteriorViewer {
  constructor(container, { onViews, onProgress, onError, onLoaded } = {}) {
    this.container = container;
    this.cb = { onViews, onProgress, onError, onLoaded };
    this.yaw = this.pitch = 0; // where the camera looks
    this.lookYaw = this.lookPitch = 0; // where the pointer wants it to look (camera eases toward it)
    this.vel = new THREE.Vector3();
    this.mode = 'walk';
    this.keys = new Set();
    this.views = [];
    this.fly = null;
    this.loadToken = 0;
    this.dirty = true;
    this.maxDpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    this.dpr = this.maxDpr;
    this.perf = { frames: 0, time: 0 };

    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(this.dpr);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.AgXToneMapping; // Blender's default view transform
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.autoUpdate = false; // the rooms don't move: draw the sun's shadows once per model
    container.appendChild(r.domElement);
    r.domElement.style.touchAction = 'none';
    r.domElement.tabIndex = 0;
    r.domElement.setAttribute('aria-label', '3D interior. Drag to look around, use W A S D or arrow keys to walk.');

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#dde3e8'); // daylight behind the windows
    const pmrem = new THREE.PMREMGenerator(r);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.7;
    pmrem.dispose();
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#8a7f72', 0.6)); // soft fill for unlit exports

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.05, 500);
    this.orbit = new OrbitControls(this.camera, r.domElement);
    this.orbit.enableDamping = true;
    this.orbit.enabled = false;
    this.orbit.addEventListener('change', () => (this.dirty = true));

    // Decoder served from public/draco so nothing depends on Google's CDN.
    const draco = new DRACOLoader().setDecoderPath('/draco/');
    this.loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);

    this.#bindInput();
    this.resizeObserver = new ResizeObserver(() => this.#resize());
    this.resizeObserver.observe(container);
    this.#resize();

    this.timer = new THREE.Timer();
    this.onVisibility = () => {
      this.dirty = true;
      r.setAnimationLoop(document.hidden ? null : (t) => this.#tick(t));
    };
    document.addEventListener('visibilitychange', this.onVisibility);
    this.onVisibility();

    r.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.cb.onError?.('The 3D view stopped (graphics memory ran out). Reload the page to continue.');
    });
  }

  // Swap in a model. keepCamera: stay where the client is standing (used for live updates).
  async load(url, { keepCamera = false } = {}) {
    const token = ++this.loadToken;
    let gltf;
    try {
      gltf = await this.loader.loadAsync(url, (e) => e.total && this.cb.onProgress?.(Math.min(e.loaded / e.total, 0.99)));
    } catch {
      if (token === this.loadToken) this.cb.onError?.('This model could not be loaded. Check that it is a valid .glb file.');
      return;
    }
    if (token !== this.loadToken) return disposeTree(gltf.scene); // a newer load won

    this.cb.onProgress?.(1);
    this.compiling = true; // no frames while the new model is prepared
    if (this.model) {
      this.scene.remove(this.model);
      disposeTree(this.model);
    }
    this.model = gltf.scene;
    this.model.traverse((o) => {
      if (o.isMesh) o.castShadow = o.receiveShadow = true;
    });
    this.scene.add(this.model);
    this.model.updateMatrixWorld(true);

    const box = (this.box = new THREE.Box3().setFromObject(this.model));
    const size = box.getSize(new THREE.Vector3()).length() || 10;
    this.#fixLights(box, size);
    this.camera.far = Math.max(100, size * 4);
    this.camera.updateProjectionMatrix();

    this.views = this.#collectViews(gltf, box);
    if (!keepCamera) this.goTo(0, { instant: true });

    // Build the shaders in the background so the page doesn't freeze.
    try {
      await this.renderer.compileAsync(this.scene, this.camera);
    } catch {}
    if (token !== this.loadToken) return;
    this.renderer.shadowMap.needsUpdate = true;
    this.compiling = false;
    this.dirty = true;
    this.cb.onViews?.(this.views.map((v) => v.name));
    this.cb.onLoaded?.();
  }

  goTo(index, { instant = false } = {}) {
    if (index === 'overview') return this.#goOverview(instant);
    const v = this.views[index];
    if (!v) return;
    this.#setMode('walk');
    this.camera.fov = v.fov;
    this.camera.updateProjectionMatrix();
    this.#flyTo(v.position, v.yaw, v.pitch, instant);
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.resizeObserver.disconnect();
    this.unbind?.();
    this.orbit.dispose();
    if (this.model) disposeTree(this.model);
    this.scene.environment?.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // Blender's glTF exporter writes lights in physical units (W x 683 / 4π); three.js expects
  // roughly Blender's own numbers. shortcut: assumes the exporter's default "Standard" lighting mode.
  #fixLights(box, size) {
    const center = box.getCenter(new THREE.Vector3());
    const suns = [], lamps = [];
    this.model.traverse((o) => {
      if (!o.isLight) return;
      if (o.isDirectionalLight) {
        o.intensity /= 683;
        suns.push(o);
      } else {
        o.intensity *= (4 * Math.PI) / 683;
        lamps.push(o);
      }
    });
    lamps.sort((a, b) => b.intensity - a.intensity).slice(MAX_LAMPS).forEach((l) => (l.visible = false));
    // Without shadows the sun would shine straight through walls, so it gets one shadow map
    // covering the whole model.
    for (const sun of suns) {
      const dir = new THREE.Vector3()
        .subVectors(sun.target.getWorldPosition(new THREE.Vector3()), sun.getWorldPosition(new THREE.Vector3()))
        .normalize();
      this.scene.attach(sun);
      sun.position.copy(center).addScaledVector(dir, -size);
      sun.target.position.set(0, 0, -1);
      sun.updateMatrixWorld(true);
      sun.castShadow = true;
      const c = sun.shadow.camera, r = size / 2;
      Object.assign(c, { left: -r, right: r, top: r, bottom: -r, near: 0.1, far: size * 2 });
      c.updateProjectionMatrix();
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.03;
    }
  }

  #collectViews(gltf, box) {
    const views = [];
    for (const cam of gltf.cameras || []) {
      if (!cam.isPerspectiveCamera) continue;
      const pos = cam.getWorldPosition(new THREE.Vector3());
      const e = new THREE.Euler().setFromQuaternion(cam.getWorldQuaternion(new THREE.Quaternion()), 'YXZ');
      const name = cam.name.replace(/^cam[_ ]/i, '').replace(/_/g, ' ').trim() || `View ${views.length + 1}`;
      views.push({ name, position: pos, yaw: e.y, pitch: e.x, fov: cam.fov });
    }
    if (!views.length) {
      // No cameras in the file: stand in the middle at eye height.
      const c = box.getCenter(new THREE.Vector3());
      c.y = box.min.y + Math.min(EYE_HEIGHT, box.max.y - box.min.y || EYE_HEIGHT);
      views.push({ name: 'Inside', position: c, yaw: 0, pitch: 0, fov: 60 });
    }
    views.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return views;
  }

  #goOverview(instant) {
    const box = this.box;
    if (!box) return;
    const c = box.getCenter(new THREE.Vector3());
    const r = (box.getSize(new THREE.Vector3()).length() / 2 / Math.sin(THREE.MathUtils.degToRad(45 / 2))) * 0.85;
    const pos = c.clone().add(new THREE.Vector3(0.45, 0.75, 0.45).normalize().multiplyScalar(r));
    const dir = c.clone().sub(pos).normalize();
    this.camera.fov = 45;
    this.camera.updateProjectionMatrix();
    this.#setMode('overview');
    this.orbit.target.copy(c);
    this.#flyTo(pos, Math.atan2(-dir.x, -dir.z), Math.asin(dir.y), instant);
  }

  #setMode(mode) {
    this.mode = mode;
    this.orbit.enabled = mode === 'overview';
    this.vel.set(0, 0, 0);
    // Overview slices off the ceiling (dollhouse view); walking shows everything.
    const b = this.box;
    this.renderer.clippingPlanes =
      mode === 'overview' && b
        ? [new THREE.Plane(new THREE.Vector3(0, -1, 0), b.max.y - Math.min(0.6, (b.max.y - b.min.y) * 0.2))]
        : [];
    this.dirty = true;
  }

  #flyTo(position, yaw, pitch, instant) {
    const toQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    this.dirty = true;
    if (instant || reducedMotion()) {
      this.camera.position.copy(position);
      this.camera.quaternion.copy(toQ);
      this.yaw = this.lookYaw = yaw;
      this.pitch = this.lookPitch = pitch;
      this.fly = null;
      if (this.mode === 'overview') this.orbit.update();
      return;
    }
    this.fly = { t: 0, fromP: this.camera.position.clone(), fromQ: this.camera.quaternion.clone(), toP: position.clone(), toQ, yaw, pitch };
  }

  #tick(time) {
    this.timer.update(time);
    const dt = Math.min(this.timer.getDelta(), 0.1);
    if (this.compiling) return;
    const cam = this.camera;
    let moving = false;

    if (this.fly) {
      const f = this.fly;
      f.t = Math.min(1, f.t + dt / 0.9);
      const k = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2; // ease in-out
      cam.position.lerpVectors(f.fromP, f.toP, k);
      cam.quaternion.slerpQuaternions(f.fromQ, f.toQ, k);
      if (f.t === 1) {
        this.yaw = this.lookYaw = f.yaw;
        this.pitch = this.lookPitch = f.pitch;
        this.fly = null;
      }
      moving = true;
    } else if (this.mode === 'overview') {
      moving = this.orbit.update(dt);
    } else {
      // Look: ease toward where the pointer points.
      const dy = this.lookYaw - this.yaw, dp = this.lookPitch - this.pitch;
      if (Math.abs(dy) + Math.abs(dp) > 1e-5) {
        const k = reducedMotion() ? 1 : ease(18, dt);
        this.yaw += dy * k;
        this.pitch += dp * k;
        moving = true;
      }
      // Walk: accelerate and brake smoothly instead of starting and stopping dead.
      const keys = this.keys;
      const fwd = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
      const side = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      const turn = (keys.has('ArrowLeft') ? 1 : 0) - (keys.has('ArrowRight') ? 1 : 0);
      if (turn) {
        this.lookYaw += turn * 1.6 * dt;
        this.yaw = this.lookYaw;
        moving = true;
      }
      const speed = WALK_SPEED * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 2 : 1);
      const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
      const want = new THREE.Vector3((-sin * fwd + cos * side) * speed, 0, (-cos * fwd - sin * side) * speed);
      if (fwd && side) want.multiplyScalar(Math.SQRT1_2);
      this.vel.lerp(want, reducedMotion() ? 1 : ease(10, dt));
      if (this.vel.lengthSq() > 1e-6) {
        cam.position.addScaledVector(this.vel, dt);
        moving = true;
      } else this.vel.set(0, 0, 0);
      cam.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    }

    if (!moving && !this.dirty) {
      this.perf.frames = this.perf.time = 0; // idle: nothing to draw, nothing to measure
      return;
    }
    this.dirty = false;
    this.renderer.render(this.scene, cam);
    if (moving) this.#adaptResolution(dt);
  }

  // Keep motion smooth on slow GPUs: drop resolution a step when frames are slow, restore it when fast.
  #adaptResolution(dt) {
    const p = this.perf;
    p.frames++;
    p.time += dt;
    if (p.frames < 30) return;
    const avg = p.time / p.frames;
    p.frames = p.time = 0;
    let next = this.dpr;
    if (avg > 1 / 45 && this.dpr > MIN_DPR) next = Math.max(MIN_DPR, this.dpr - 0.25);
    else if (avg < 1 / 57 && this.dpr < this.maxDpr) next = Math.min(this.maxDpr, this.dpr + 0.25);
    if (next !== this.dpr) {
      this.dpr = next;
      this.renderer.setPixelRatio(next);
      this.#resize();
    }
  }

  #step(amount) {
    // Move along the look direction, flattened so clients don't sink through floors.
    if (this.mode !== 'walk' || this.fly) return;
    this.vel.x -= Math.sin(this.yaw) * amount * 8;
    this.vel.z -= Math.cos(this.yaw) * amount * 8;
  }

  #bindInput() {
    const el = this.renderer.domElement;
    const pointers = new Map();
    let pinch = 0;

    const down = (e) => {
      el.focus({ preventScroll: true });
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      el.setPointerCapture(e.pointerId);
    };
    const move = (e) => {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      const last = { ...p };
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.mode !== 'walk' || this.fly) return;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) this.#step((d - pinch) * 0.01);
        pinch = d;
        return;
      }
      const s = 0.0035 * (this.camera.fov / 60);
      this.lookYaw += (e.clientX - last.x) * s;
      this.lookPitch = THREE.MathUtils.clamp(this.lookPitch + (e.clientY - last.y) * s, -1.45, 1.45);
    };
    const up = (e) => {
      pointers.delete(e.pointerId);
      pinch = 0;
    };
    const wheel = (e) => {
      if (this.mode !== 'walk') return;
      e.preventDefault();
      this.#step(-Math.sign(e.deltaY) * 0.4);
    };
    const keydown = (e) => {
      if (document.activeElement !== el) return;
      if (e.code.startsWith('Arrow')) e.preventDefault();
      this.keys.add(e.code);
    };
    const keyup = (e) => this.keys.delete(e.code);
    const blur = () => this.keys.clear();

    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keydown', keydown);
    window.addEventListener('keyup', keyup);
    window.addEventListener('blur', blur);
    this.unbind = () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('keyup', keyup);
      window.removeEventListener('blur', blur);
    };
  }

  #resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }
}

function disposeTree(root) {
  root.traverse((o) => {
    o.geometry?.dispose();
    for (const m of [].concat(o.material || [])) {
      for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
      m.dispose();
    }
  });
}
