// Renderer / scene / camera host and the render loop.
// World units are MILLIMETRES (docs/CONTRACTS-DATA.md 0.2): origin on the desk midway between the wheel contact
// points, +X = rover right, +Y = up, +Z = forward. Pip is ~150 mm long, so the near/far planes are set for a small
// object (2 mm .. 10 m) and shadows use one 1024 px map that only covers the desk around the rover.
// Draw on change: call requestRender() after a change; frame callbacks that return true keep it animating.
// WebGL context loss shows a plain message over the view and the loop pauses; on restore it redraws by itself.

import * as THREE from 'three';

export const NO_3D_MESSAGE = "Pip's 3D model needs 3D graphics, which are switched off in this browser. Open this file in Edge or Chrome, or turn on \"Use graphics acceleration\" in the browser's settings.";
export const CONTEXT_LOST_MESSAGE = 'The 3D view has paused because the graphics card reset. It should come back by itself in a few seconds. If it does not, reload this page (press F5).';

/** Camera clip planes for a ~150 mm object seen from 150-1500 mm (mm). */
export const NEAR_MM = 2;
export const FAR_MM = 10000;

/**
 * The scene graph core draws into (no WebGL needed, so node tests build the same tree):
 * scene > world (mirrored X) > roots { desk, parts, wires, overlays, lights }.
 * The data frame (+X right, +Y up, +Z forward) is left-handed and three.js is right-handed, so every data-driven
 * object lives under `world`, mirrored in X. Inside it, code works in plain data coordinates (CONTRACTS-DATA 0.2);
 * three.js handles the flipped winding (negative determinant). See views/camera-math.js "Handedness".
 */
export function createSceneRoots() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#EDE6D8');
  const world = new THREE.Group();
  world.name = 'root:world (data frame, mirrored X)';
  world.scale.set(-1, 1, 1);
  scene.add(world);
  /** Roots (all in the data frame): desk, parts (one group per part), wires, overlays (outlines), lights. */
  const roots = {
    desk: new THREE.Group(), parts: new THREE.Group(), wires: new THREE.Group(), overlays: new THREE.Group(), lights: new THREE.Group()
  };
  for (const [name, g] of Object.entries(roots)) { g.name = 'root:' + name; world.add(g); }
  scene.updateMatrixWorld(true);
  return { scene, world, roots };
}

/** True if a WebGL2 context can be made. */
export function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    const ok = !!gl;
    if (gl) { const ext = gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); }
    return ok;
  } catch { return false; }
}

/**
 * @param {HTMLElement} viewportEl  the element the canvas fills
 * @param {import('./bus.js').Bus} bus
 */
export function createRendererHost(viewportEl, bus) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'default', preserveDrawingBuffer: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); // budget: cap the pixel ratio (thin wires need 2)
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.info.autoReset = true;
  // Shadows: one shadow-casting light at 1024 px. PCFSoftShadowMap was removed in three 0.187, so PCFShadowMap.
  // The map is redrawn only when asked (refreshShadows: build, explode, step), never per camera move.
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  const canvas = renderer.domElement;
  canvas.className = 'dr-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', '3D model of Pip, the desk rover. Drag to turn it, scroll to zoom, click a part to see what it is.');
  viewportEl.appendChild(canvas);

  // Visible message for a lost WebGL context (hidden until needed).
  const lostMsg = document.createElement('div');
  lostMsg.className = 'dr-glmsg';
  lostMsg.setAttribute('role', 'status');
  lostMsg.hidden = true;
  lostMsg.textContent = CONTEXT_LOST_MESSAGE;
  viewportEl.appendChild(lostMsg);

  const { scene, world, roots } = createSceneRoots();

  // Fallback camera so something renders even before the orbit view takes over.
  let camera = new THREE.PerspectiveCamera(35, 1, NEAR_MM, FAR_MM);
  camera.position.set(260, 260, 300);
  camera.lookAt(0, 45, -35);

  let width = 1, height = 1, dirty = true, running = false, rafId = 0, last = 0, lost = false;
  const t0 = performance.now();
  const frameCallbacks = new Set();
  let lastStats = { calls: 0, triangles: 0, points: 0, lines: 0, frame: 0 };
  let frameCount = 0;

  function resize() {
    const r = viewportEl.getBoundingClientRect();
    width = Math.max(1, Math.round(r.width));
    height = Math.max(1, Math.round(r.height));
    renderer.setSize(width, height, false);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    if (camera.isPerspectiveCamera) { camera.aspect = width / height; camera.updateProjectionMatrix(); }
    bus.emit('resize', { width, height });
    dirty = true;
  }
  const ro = new ResizeObserver(resize);
  ro.observe(viewportEl);

  function onLost(e) {
    e.preventDefault(); // allows the browser to restore the context
    lost = true;
    lostMsg.hidden = false;
    console.warn('[renderer] WebGL context lost');
    bus.emit('context:lost', {});
  }
  function onRestored() {
    lost = false;
    lostMsg.hidden = true;
    renderer.shadowMap.needsUpdate = true;
    dirty = true;
    bus.emit('context:restored', {});
  }
  canvas.addEventListener('webglcontextlost', onLost, false);
  canvas.addEventListener('webglcontextrestored', onRestored, false);

  function renderNow() {
    if (lost) return false;
    renderer.render(scene, camera);
    const i = renderer.info.render;
    frameCount++;
    lastStats = { calls: i.calls, triangles: i.triangles, points: i.points, lines: i.lines, frame: frameCount };
    dirty = false;
    bus.emit('rendered', lastStats);
    return true;
  }

  function tick(now) {
    rafId = requestAnimationFrame(tick);
    const dt = Math.min(0.1, (now - (last || now)) / 1000);
    last = now;
    const info = { dt, time: (now - t0) / 1000, camera };
    let animate = false;
    for (const fn of frameCallbacks) {
      try { if (fn(info)) animate = true; } catch (e) { console.error('[renderer] frame callback failed:', e); frameCallbacks.delete(fn); }
    }
    if ((animate || dirty) && !lost) renderNow();
  }

  return {
    renderer, scene, world, roots, canvas,
    get camera() { return camera; },
    /** Use this camera from now on (the orbit view calls it once). */
    setCamera(cam) {
      camera = cam;
      if (camera.isPerspectiveCamera) { camera.aspect = width / height; camera.updateProjectionMatrix(); }
      dirty = true;
    },
    size: () => ({ width, height }),
    isContextLost: () => lost,
    requestRender() { dirty = true; },
    /** Redraw the shadow map on the next frame (call after shadow casters move, appear or disappear). */
    refreshShadows() { renderer.shadowMap.needsUpdate = true; dirty = true; },
    /** fn(frameInfo) runs before every frame; return true to keep rendering. Returns an unsubscribe function. */
    onFrame(fn) { frameCallbacks.add(fn); return () => frameCallbacks.delete(fn); },
    start() { if (!running) { running = true; resize(); rafId = requestAnimationFrame(tick); } },
    stop() { running = false; cancelAnimationFrame(rafId); },
    renderNow,
    /** Draw calls / triangles of the last frame and live GPU resource counts. */
    stats() {
      const m = renderer.info.memory;
      return { ...lastStats, geometries: m.geometries, textures: m.textures, programs: (renderer.info.programs || []).length, width, height, pixelRatio: renderer.getPixelRatio(), contextLost: lost };
    },
    /**
     * PNG data URL of the 3D view only (no panels). Renders and reads back in the same tick, so
     * preserveDrawingBuffer is not needed. Null while the WebGL context is lost.
     */
    screenshot() { if (!renderNow()) return null; return canvas.toDataURL('image/png'); },
    dispose() {
      ro.disconnect(); this.stop();
      canvas.removeEventListener('webglcontextlost', onLost); canvas.removeEventListener('webglcontextrestored', onRestored);
      renderer.dispose(); canvas.remove(); lostMsg.remove();
    }
  };
}
