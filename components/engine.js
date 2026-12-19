// Three.js interior viewer: walk mode (drag to look, WASD/arrows to move, wheel/pinch to step)
// plus an orbit "overview". Room views come from cameras exported in the GLB.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const EYE_HEIGHT = 1.6;
const WALK_SPEED = 2.2; // m/s, Shift doubles
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export class InteriorViewer {
  constructor(container, { onViews, onProgress, onError, onLoaded } = {}) {
    this.container = container;
    this.cb = { onViews, onProgress, onError, onLoaded };
    this.yaw = 0;
    this.pitch = 0;
    this.mode = 'walk';
    this.keys = new Set();
    this.views = [];
    this.fly = null;
    this.loadToken = 0;

    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.AgXToneMapping; // Blender's default view transform
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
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

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.05, 500);
    this.orbit = new OrbitControls(this.camera, r.domElement);
    this.orbit.enableDamping = true;
    this.orbit.enabled = false;

    const draco = new DRACOLoader().setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
    this.loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);

    this.#bindInput();
    this.resizeObserver = new ResizeObserver(() => this.#resize());
    this.resizeObserver.observe(container);
    this.#resize();

    this.clock = new THREE.Clock();
    this.onVisibility = () => r.setAnimationLoop(document.hidden ? null : () => this.#tick());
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
      gltf = await this.loader.loadAsync(url, (e) => e.total && this.cb.onProgress?.(e.loaded / e.total));
    } catch (e) {
      if (token === this.loadToken) this.cb.onError?.('This model could not be loaded. Check that it is a valid .glb file.');
      return;
    }
    if (token !== this.loadToken) return disposeTree(gltf.scene); // a newer load won

    if (this.model) {
      this.scene.remove(this.model);
      disposeTree(this.model);
    }
    this.model = gltf.scene;
    this.scene.add(this.model);
    this.model.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(this.model);
    this.box = box;
    const size = box.getSize(new THREE.Vector3()).length() || 10;
    this.#fixLights(box, size);
    this.camera.far = Math.max(100, size * 4);
    this.camera.updateProjectionMatrix();

    // A soft fill so models exported without lights are still readable.
    if (!this.fill) {
      this.fill = new THREE.HemisphereLight('#ffffff', '#8a7f72', 0.6);
      this.scene.add(this.fill);
    }

    this.views = this.#collectViews(gltf, box);
    this.cb.onViews?.(this.views.map((v) => v.name));
    this.cb.onLoaded?.();
    if (!keepCamera) this.goTo(0, { instant: true });
  }

  // Blender's glTF exporter writes lights in physical units (W x 683 / 4π); three.js expects
  // roughly Blender's own numbers. shortcut: assumes the exporter's default "Standard" lighting mode.
  #fixLights(box, size) {
    const center = box.getCenter(new THREE.Vector3());
    const suns = [];
    this.model.traverse((o) => {
      if (o.isMesh) o.castShadow = o.receiveShadow = true;
      if (!o.isLight) return;
      if (o.isDirectionalLight) {
        o.intensity /= 683;
        suns.push(o);
      } else {
        o.intensity *= (4 * Math.PI) / 683;
      }
    });
    // Without shadows the sun would shine straight through walls, so the sun gets a shadow map
    // covering the whole model.
    for (const sun of suns) {
      const dir = new THREE.Vector3().subVectors(sun.target.getWorldPosition(new THREE.Vector3()), sun.getWorldPosition(new THREE.Vector3())).normalize();
      this.scene.attach(sun);
      sun.position.copy(center).addScaledVector(dir, -size);
      sun.target.position.set(0, 0, -1);
      sun.updateMatrixWorld(true);
      sun.castShadow = true;
      const c = sun.shadow.camera, r = size / 2;
      Object.assign(c, { left: -r, right: r, top: r, bottom: -r, near: 0.1, far: size * 2 });
      c.updateProjectionMatrix();
      sun.shadow.mapSize.set(4096, 4096);
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.03;
    }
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

  #collectViews(gltf, box) {
    const views = [];
    for (const cam of gltf.cameras || []) {
      if (!cam.isPerspectiveCamera) continue;
      const pos = cam.getWorldPosition(new THREE.Vector3());
      const e = new THREE.Euler().setFromQuaternion(cam.getWorldQuaternion(new THREE.Quaternion()), 'YXZ');
      views.push({ name: cam.name.replace(/^cam[_ ]/i, '').replace(/_/g, ' ').trim() || `View ${views.length + 1}`, position: pos, yaw: e.y, pitch: e.x, fov: cam.fov });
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
    const r = box.getSize(new THREE.Vector3()).length() / 2 / Math.sin(THREE.MathUtils.degToRad(45 / 2)) * 0.85;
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
    // Overview slices off the ceiling (dollhouse view); walking shows everything.
    const b = this.box;
    this.renderer.clippingPlanes =
      mode === 'overview' && b
        ? [new THREE.Plane(new THREE.Vector3(0, -1, 0), b.max.y - Math.min(0.6, (b.max.y - b.min.y) * 0.2))]
        : [];
  }

  #flyTo(position, yaw, pitch, instant) {
    const toQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    if (instant || reducedMotion()) {
      this.camera.position.copy(position);
      this.camera.quaternion.copy(toQ);
      this.yaw = yaw;
      this.pitch = pitch;
      this.fly = null;
      if (this.mode === 'overview') this.orbit.update();
      return;
    }
    this.fly = {
      t: 0,
      fromP: this.camera.position.clone(),
      fromQ: this.camera.quaternion.clone(),
      toP: position.clone(),
      toQ,
      yaw,
      pitch,
    };
  }

  #tick() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    const cam = this.camera;

    if (this.fly) {
      const f = this.fly;
      f.t = Math.min(1, f.t + dt / 0.9);
      const k = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2; // ease in-out
      cam.position.lerpVectors(f.fromP, f.toP, k);
      cam.quaternion.slerpQuaternions(f.fromQ, f.toQ, k);
      if (f.t === 1) {
        this.yaw = f.yaw;
        this.pitch = f.pitch;
        this.fly = null;
      }
    } else if (this.mode === 'overview') {
      this.orbit.update();
    } else {
      const k = this.keys;
      const fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
      const side = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
      const turn = (k.has('ArrowLeft') ? 1 : 0) - (k.has('ArrowRight') ? 1 : 0);
      this.yaw += turn * 1.6 * dt;
      if (fwd || side) {
        const speed = WALK_SPEED * (k.has('ShiftLeft') || k.has('ShiftRight') ? 2 : 1) * dt;
        const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
        cam.position.x += (-sin * fwd + cos * side) * speed;
        cam.position.z += (-cos * fwd - sin * side) * speed;
      }
      cam.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    }
    this.renderer.render(this.scene, cam);
  }

  #step(amount) {
    // Move along the look direction, flattened so clients don't sink through floors.
    if (this.mode !== 'walk' || this.fly) return;
    this.camera.position.x -= Math.sin(this.yaw) * amount;
    this.camera.position.z -= Math.cos(this.yaw) * amount;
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
      if (!p || this.mode !== 'walk' || this.fly) {
        if (p) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        return;
      }
      if (pointers.size === 2) {
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) this.#step((d - pinch) * 0.01);
        pinch = d;
        return;
      }
      const s = 0.0035 * (this.camera.fov / 60);
      this.yaw += (e.clientX - p.x) * s;
      this.pitch = THREE.MathUtils.clamp(this.pitch + (e.clientY - p.y) * s, -1.45, 1.45);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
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
