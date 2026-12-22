/* 3D Studio. The app is three files: studio.html (page), studio.css (looks), studio.js (behaviour).
   Sections of this file, in order (search for the text between the dashes):
     - three.js scene
     - image -> mask pipeline
     - procedural textures
     - build the 3D model
     - input handling
     - controls
     - export
     - text / SVG overlay layers
     - size frame around the 3D logo
     - sound track
     - media: the pictures and videos on the timeline
     - "Set up 3d shape" panel
     - lighting: light types, amount, angle pad
     - the left menu follows what you click
     - ask before leaving the page
     - the home menu: shown when you click away from everything
     - 3D objects
     - saving clips and objects
     - premade 3D elements: always spinning in the library, one click puts one on the video
     - timeline
     - playhead, play / pause
     - screens: start -> ratio -> editor
     - the cards shown after uploading
     - GIF export (own encoder, 1-bit transparency)
     - reliable frame stepping for exports
     - MOV export (ffmpeg.wasm: opaque H.264 or ProRes 422)
     - export the whole video (all frames)
     - autosave to a folder on this computer (needs server.py)
     - save / restore (localStorage) */
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import {STLExporter} from 'three/addons/exporters/STLExporter.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {toCreasedNormals, mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';

const $ = id => document.getElementById(id);
const LS = 'logo3d.studio';        // its own storage: the previous version (index.html) keeps its project
const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { return false; } diskSoon(); return true; };
const lsDel = k => { try { localStorage.removeItem(k); } catch (e) {} diskSoon(); };
// IndexedDB: keeps big files (the background video) in the browser, which localStorage can't hold
const idb = {
  _db: null,
  open(){ return this._db || (this._db = new Promise((res, rej) => {
    if (!window.indexedDB) return rej(new Error('IndexedDB not available'));
    const r = indexedDB.open('logo3d-studio', 1); r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  })); },
  async tx(mode, fn){ const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('files', mode), q = fn(t.objectStore('files'));
    t.oncomplete = () => res(q && q.result); t.onerror = t.onabort = () => rej(t.error || new Error('IndexedDB write failed')); }); },
  put(k, v){ return this.tx('readwrite', st => st.put(v, k)); },
  get(k){ return this.tx('readonly', st => st.get(k)); },
  del(k){ return this.tx('readwrite', st => st.delete(k)); },
};
const statusEl = $('status');
const setStatus = t => statusEl.textContent = t;
let model = null, sceneModels = [];                       // model = the selected / main 3D object; sceneModels = every object on screen right now (they can be layered)
let diskOn = false, diskT = null;   // autosave to a folder on this computer (when started with server.py)
let hist = [], histIdx = -1, histT = null, histMuteUntil = 0, histBusy = false; const urlList = [];   // undo history
let selKind = null;   // 'clip' or 'text': what you selected last (Delete / Backspace removes a selected clip)
let tlNow = 0, tlPlaying = false, tlPlayStart = 0;   // the playhead, in seconds
let layers = [], sel = null;   // SVG/text overlay layers (bottom -> top) and the selected one
let aud = null;   // sound track: {el, blob, name, dur, peaks, ext}
let vid = null;   // the media behind the object right now: {el, tex, url, reflect, envScene, rt, isVideo}
let clips = [], objects = [];   // timeline media and 3D objects

/* ---------- three.js scene ---------- */
const view = $('view');
let tlMulti = new Set();                  // several pictures / texts selected together (timeline or ⌘ + click on the preview)
const renderer = new THREE.WebGLRenderer({antialias:true, alpha:true, preserveDrawingBuffer:true});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
view.appendChild(renderer.domElement);
['input', 'change'].forEach(t => document.addEventListener(t, e => { if (e.target.id === 'blend3d') renderer.domElement.style.mixBlendMode = e.target.value; }, true));   // capture: restoring settings sends non-bubbling events
const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
// The key light also lives in the reflections as a bright softbox, so it visibly changes chrome / metal.
function positionKeyBox(m){
  const a = +$('keyA').value * Math.PI / 180, d = m.userData.dist;
  m.position.set(Math.sin(a) * d, +$('keyH').value * d / 9, Math.cos(a) * d);
  m.lookAt(0, 0, 0);
  m.material.color.set($('keyC').value).multiplyScalar(+$('keyI').value * 3.5);
}
function addKeyBox(s, studio){
  const m = new THREE.Mesh(new THREE.BoxGeometry(28, 28, .5), new THREE.MeshBasicMaterial());
  m.userData.dist = studio ? 2.6 : 28; if (studio) m.scale.setScalar(.07);
  positionKeyBox(m); s.add(m); s.userData.key = m;
}
function setSceneEnv(tex){
  scene.environment = tex;
  sceneModels.forEach(m => m.traverse(o => { if (o.isMesh) o.material.envMap = tex; }));   // envMapIntensity only works with an explicit envMap
}
function makeEnvScene(type, tint, amt, vtex){
  const mx = hex => '#' + new THREE.Color(hex).lerp(tint, amt).getHexString();
  if (type === 'studio' && !vtex){
    const r = new RoomEnvironment();
    r.traverse(o => { if (o.material && o.material.color) o.material.color.lerp(tint, amt * .6); });
    addKeyBox(r, true);
    return r;
  }
  const s = new THREE.Scene();
  const g = document.createElement('canvas'); g.width = 4; g.height = 256;
  const x = g.getContext('2d'), gr = x.createLinearGradient(0, 0, 0, 256);
  if (type === 'strips'){ [[0,'#ffffff'],[.3,'#d5d9e0'],[.46,'#555a66'],[.5,'#14161b'],[.54,'#8d94a0'],[.8,'#e9ebef'],[1,'#ffffff']].forEach(([o,c]) => gr.addColorStop(o, mx(c))); }
  else { [[0,'#2a2e38'],[.5,'#08090c'],[1,'#1b1e26']].forEach(([o,c]) => gr.addColorStop(o, mx(c))); }
  x.fillStyle = gr; x.fillRect(0, 0, 4, 256);
  const tex = new THREE.CanvasTexture(g); tex.colorSpace = THREE.SRGBColorSpace;
  s.add(new THREE.Mesh(new THREE.SphereGeometry(50, 48, 24), new THREE.MeshBasicMaterial({map: vtex || tex, side: THREE.BackSide})));
  const strip = (w, h, d, px, py, pz, v) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({color: new THREE.Color().setScalar(v).lerp(tint.clone().multiplyScalar(v), amt * .5)}));
    m.position.set(px, py, pz); m.lookAt(0, 0, 0); s.add(m); };
  const n = type === 'strips' ? 7 : 4;
  for (let i = 0; i < n; i++){ const a = i / n * Math.PI * 2 + .3;
    strip(3.5, 38, .5, Math.sin(a)*30, 0, Math.cos(a)*30, type === 'strips' ? 9 : 14);
    if (type === 'strips') strip(5, 38, .5, Math.sin(a + Math.PI/n)*30, 0, Math.cos(a + Math.PI/n)*30, 0.02); }
  strip(30, .5, 12, 0, 34, 0, type === 'strips' ? 8 : 12);
  strip(24, .5, 8, 0, -30, 6, 3);
  addKeyBox(s, false);
  return s;
}
let curEnvTex = null;
function setEnv(type){
  if (vid && vid.reflect){ updateVideoEnv(); return; }
  type = type || $('env').value;
  const tint = new THREE.Color($('bgc').value), amt = +$('envTint').value / 100;
  const t = pmrem.fromScene(makeEnvScene(type, tint, amt), 0.02).texture;
  if (curEnvTex) curEnvTex.dispose();
  curEnvTex = t; setSceneEnv(t);
}
let envTimer; const refreshEnv = () => { clearTimeout(envTimer); envTimer = setTimeout(() => setEnv(), 80); };
setEnv('strips');
const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
camera.position.set(0, 0, 9);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
const shine = new THREE.PointLight(0xffffff, 0, 0, 2); shine.position.set(-8, 2, 5); scene.add(shine);
const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(3, 4, 6); scene.add(key);
const rim = new THREE.DirectionalLight(0x88aaff, 1.2); rim.position.set(-4, -2, -5); scene.add(rim);

let fitLast = 0;   // camera fit distance from the previous resize
function resize(){
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  // keep the whole logo (about 4.8 units wide) inside the portrait frame
  const fitDist = Math.max(9, (4.3 / camera.aspect) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))));
  if (fitLast){ const k = fitDist / fitLast; camera.position.multiplyScalar(k); controls.target.multiplyScalar(k); }   // keep the view (zoom / pan) as set
  else camera.position.setLength(fitDist);
  fitLast = fitDist;
  layoutOverlay();
}
new ResizeObserver(resize).observe(view); resize();
const EASE = {
  linear: t => t,
  in: t => t*t*t,
  out: t => 1 - Math.pow(1-t, 3),
  inout: t => t < .5 ? 4*t*t*t : 1 - Math.pow(-2*t+2, 3)/2,
  back: t => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3*Math.pow(t-1, 3) + c1*Math.pow(t-1, 2); },
  bounce: t => { const n = 7.5625, d = 2.75;
    if (t < 1/d) return n*t*t; if (t < 2/d) return n*(t -= 1.5/d)*t + .75;
    if (t < 2.5/d) return n*(t -= 2.25/d)*t + .9375; return n*(t -= 2.625/d)*t + .984375; },
  elastic: t => t === 0 || t === 1 ? t : Math.pow(2, -10*t) * Math.sin((t*10 - .75) * (2*Math.PI)/3) + 1,
};
const noiseCv = document.createElement('canvas');
noiseCv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:3;pointer-events:none;image-rendering:pixelated;display:none';
view.appendChild(noiseCv);
let noiseLast = 0, noiseKey = '';
let phase = 0, lastT = performance.now(), rec = null, forcePhase = null, lastEnvT = 0, animProgress = 0, animShareV = 1;
let viewDirty = false, viewStable = 0; const lastCam = new THREE.Vector3(), lastTgt = new THREE.Vector3();
// blink factor 0..1 for a layer: one global config for all texts, driven by the logo's spin progress (angle for Spin, loop phase otherwise)
// one full loop = the motion (4 s at speed 1) + the pause before it repeats
const loopSeconds = () => 4 / +$('animSpeed').value + +$('animPause').value;
// Texts blink automatically in sync with the spin. One blink burst per loop, centred on the pause between spins:
// it starts during the LAST part of the spin and its final blinks happen after the NEXT spin has started (when the burst
// is longer than the pause). Burst length = number of blinks / blink speed. Between bursts the texts are steady.
function blinkTiming(){
  const motionS = 4 / +$('animSpeed').value, pauseS = +$('animPause').value, cycleS = motionS + pauseS;
  const count = Math.max(1, Math.round(+$('ovlBCount').value)), rate = Math.max(.1, +$('ovlBRate').value);
  const D = Math.min(count / rate, cycleS * .95), w0 = motionS + pauseS / 2 - D / 2;
  return {motionS, pauseS, cycleS, count, D, w0, w1: w0 + D};
}
function blinkFactor(L){
  if (!L.noBlink && L.blinkBpm && $('ovlBlinkOn').checked) return ((tlNow || 0) * L.blinkBpm / 60) % 1 < .5 ? 1 : 0;      // its own tempo: on for half a beat, off for half a beat
  if (L.noBlink || !$('ovlBlinkOn').checked || !sceneModels.length) return 1;     // this text is excluded from blinking, blinking is off, or there is no 3D object to blink with
  const T = blinkTiming(), now = phase * T.cycleS;
  for (const off of [-T.cycleS, 0, T.cycleS]){                  // the burst can wrap around the loop boundary
    const x = now + off;
    if (x >= T.w0 && x < T.w1) return (((x - T.w0) / T.D) * T.count) % 1 < .5 ? 1 : 0;   // on, off, on, off ...
  }
  return 1;                                                     // steady
}
// overlay geometry shared by the live preview and every export (ox/oy = centre as a fraction of the frame, size = % of frame width)
const rectOf = (L, W, H) => { const w = Math.min(W, H) * L.size / 100, h = w * L.nh / L.nw; return {x: L.ox * W - w / 2, y: L.oy * H - h / 2, w, h}; };
function layoutLayer(L){
  L.el.style.zIndex = L.front ? 2 : 1; L.el.style.mixBlendMode = L.blend || 'normal';
  L.el.style.filter = L.blur ? `blur(${blurPx(L, view.clientWidth, view.clientHeight)}px)` : '';
  const r = rectOf(L, view.clientWidth, view.clientHeight), st = L.el.style;
  L.texDirty = true; st.left = r.x + 'px'; st.top = r.y + 'px'; st.width = r.w + 'px'; st.height = r.h + 'px'; st.opacity = L.op / 100 * blinkFactor(L, animProgress);
}
function layoutOverlay(){ if (!layers.length) return; layers.forEach(layoutLayer); refreshBox(); }
// Is this text shown at timeline second t?  When the timeline fills a background video, everything you arranged is one cycle (as long as
// the arranged clips / the latest text end) that repeats until the video ends. A text that runs "to the end" runs to the end of its cycle,
// so e.g. [frame 1 texts][frame 2 texts] comes back again and again. Without a video there is no repeat.
const visibleAt = (L, t) => t >= (L.tFrom || 0) - 1e-9 && (L.tTo == null || t < L.tTo - 1e-9);   // is this text shown at second t?
const blurPx = (L, W, H) => (L.blur || 0) / 100 * .06 * Math.min(W, H);
// exports blur the picture themselves: Safari's canvas has no built-in blur filter
function drawBlurred(ctx, L, r, sigma){
  const k = Math.min(1, 3 / Math.max(.01, sigma)), sm = sigma * k, pad = Math.ceil(sm * 3) + 1;       // work small: it is blurred anyway
  const w = Math.max(1, Math.round(r.w * k)), h = Math.max(1, Math.round(r.h * k)), key = [w, h, sm.toFixed(2), L.url.length, L.name].join('|');
  if (!L.blurCache || L.blurCache.key !== key){
    const c = document.createElement('canvas'); c.width = w + pad * 2; c.height = h + pad * 2;
    const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(L.img, pad, pad, w, h);
    const id = x.getImageData(0, 0, c.width, c.height), d = id.data, a = new Float32Array(d.length), b = new Float32Array(d.length);
    for (let i = 0; i < d.length; i += 4){ const al = d[i + 3] / 255; a[i] = d[i] * al; a[i + 1] = d[i + 1] * al; a[i + 2] = d[i + 2] * al; a[i + 3] = d[i + 3]; }
    const rad = Math.max(1, Math.round((Math.sqrt(4 * sm * sm + 1) - 1) / 2));
    const pass = (src, dst, len, lines, step, line) => {
      for (let n = 0; n < lines; n++) for (let ch = 0; ch < 4; ch++){
        const at = i => n * line + i * step + ch; let sum = 0;
        for (let i = 0; i <= rad && i < len; i++) sum += src[at(i)];
        for (let i = 0; i < len; i++){
          dst[at(i)] = sum / (rad * 2 + 1);
          if (i + rad + 1 < len) sum += src[at(i + rad + 1)];
          if (i - rad >= 0) sum -= src[at(i - rad)];
        }
      }
    };
    for (let n = 0; n < 3; n++){ pass(a, b, c.width, c.height, 4, c.width * 4); pass(b, a, c.height, c.width, c.width * 4, 4); }
    for (let i = 0; i < d.length; i += 4){ const al = a[i + 3] / 255; d[i] = al ? a[i] / al : 0; d[i + 1] = al ? a[i + 1] / al : 0; d[i + 2] = al ? a[i + 2] / al : 0; d[i + 3] = a[i + 3]; }
    x.putImageData(id, 0, 0); L.blurCache = {key, c};
  }
  const c = L.blurCache.c, sx = r.w / w, sy = r.h / h;
  ctx.drawImage(c, r.x - pad * sx, r.y - pad * sy, c.width * sx, c.height * sy);
}
/* ---------- Texture: rough, grainy edges (like Figma's Texture effect) ---------- */
let texSeed = 1;
const GRAIN_MS = 83;                                            // one grain picture lasts this long at 100 % speed; the Speed sliders stretch it
const texMs = () => GRAIN_MS / Math.max(.1, (+$('texSpeed').value || 60) / 100), noiseMs = () => GRAIN_MS / Math.max(.1, (+$('noiseSpeed').value || 60) / 100);
const texStep = ms => Math.floor(ms / texMs()), noiseStep = ms => Math.floor(ms / noiseMs()) + 1;
const TEX_REF = 1144;                                           // sizes / radius are set for a frame about this wide (like in Figma) and scale with the real frame
const TEX_DEF = {x: 3, y: 3, r: 7, live: true};
const texGlobal = flag => $('texOn').checked && $(flag).checked ? {x: +$('texX').value, y: +$('texY').value, r: +$('texR').value, live: $('texLive').checked} : null;
const BASS_DEF = {on: false, zoom: 16, dist: 25, smooth: 52, bpm: 120, texOn: true, texX: 8, texY: 8, texR: 24, hits: []};
let bassFx = {...BASS_DEF, hits: []};                            // the Bass distortion effect: its look + the moments (seconds) where it hits
const saveBass = () => { lsSet(LS + '.bass', JSON.stringify(bassFx)); };
const setBass = b => { bassFx = {...BASS_DEF, ...(b || {}), hits: ((b && b.hits) || []).map(h => typeof h === 'number' ? {t: h, d: .4} : {t: +h.t, d: +h.d || .4, ...(h.pick ? {pick: true} : {}), ...(h.dir === 'h' || h.dir === 'v' ? {dir: h.dir} : {}), ...(h.dip > 0 ? {dip: Math.min(.95, +h.dip)} : {})}).filter(h => isFinite(h.t)).sort((a, b) => a.t - b.t)}; };
let texBoost = 0;                                                 // how strongly a bass hit is on right now (0 = no beat, 1 = full beat)
const hitKey = t => Math.round(t * 20);
const hitOkFor = (L, curT) => { if (!L || !L.bassOnly) return true; let hi = -1; const H = bassFx.hits; for (let q = 0; q < H.length && H[q].t <= curT + 1e-6; q++) hi = q; return hi >= 0 && L.bassOnly.includes(hitKey(H[hi].t)); };      // an element can answer only some of the bass hits
function bassPunch(curT, f = 1, ov, skipable){                                 // how hard the bass hits at second curT: {k 0..1, z zoom, d distortion, a direction} or null
  const B = bassFx.on ? bassFx : null; if (!B || !B.hits.length) return null;
  let hi = -1; for (let q = 0; q < B.hits.length && B.hits[q].t <= curT + 1e-6; q++) hi = q;
  if (hi < 0) return null;
  if (skipable && typeof skipable === 'object' && skipable.bassOnly && !skipable.bassOnly.includes(hitKey(B.hits[hi].t))) return null;
  if (skipable && ((bassFx.stopFrom !== undefined && B.hits[hi].t >= bassFx.stopFrom - 1e-6) || (bassFx.textsOnly && !B.hits[hi].pick))) return null;      // from the picked hit on, only the 3D logo answers the bass
  const sm = ((ov && ov.smooth) ?? B.smooth ?? 52) / 100, h = B.hits[hi], e0 = curT - h.t, rate = 14 - 12.5 * sm, attT = Math.max(.02, sm * .125);
  const kAt = x => x < attT ? (t => t * t * (3 - 2 * t))(x / attT) : 1;                 // the punch rises, stays as long as the bar is long, then eases back out
  const k = e0 <= h.d ? kAt(e0) : Math.exp(-rate * (e0 - h.d) / .5);
  if (k <= .005) return null;
  const hs = Math.sin(hi * 12.9898 + 4.1) * 43758.5453, a = h.dir === 'h' ? 0 : h.dir === 'v' ? Math.PI / 2 : (hs - Math.floor(hs)) < .5 ? 0 : Math.PI / 2;      // every hit stretches straight sideways or straight up / down (never diagonally, never tilted)
  const dm = h.dip ? 1 - h.dip * Math.sin(Math.PI * Math.min(1, e0 / h.d)) : 1;      // a dipped hit: strong at the start, softer in the middle, strong again at the end
  return {k: k * f, z: ((ov && ov.zoom) ?? B.zoom) / 100 * k * f, d: ((ov && ov.dist) ?? B.dist) / 100 * k * f * dm, a};
}
const LOST_TXT = {'Lineup top': 'RYSA\nTOLYA TEC {B2B} ADHD+\nK3RZC', 'Lineup bottom': 'MAAT {(LIVE)}\n421 KRU\nPRINGLZ {B2B} NEUTRINO', '1.01': '{1.01}', '2.01': '{2.01}'};      // these four were typed text; an old tab saved them as plain pictures, so they get their words back
const bassAmt = L => L.bass === false ? 0 : (L.bassAmt === undefined ? 1 : L.bassAmt);          // how much a picture / text answers the bass: 0 = not at all, 1 = normal, 2 = double
const bassCss = P => P ? `scale(${(1 + P.z) * Math.max(.2, 1 + P.d * 1.3 * Math.cos(P.a))}, ${(1 + P.z) * Math.max(.2, 1 + P.d * 1.3 * Math.sin(P.a))}) rotate(${P.d * .3 * Math.sin(2 * P.a)}rad)` : '';
const BG_BASS = .4, BG_TEX = .3, BEAT_TEX_PIC = .3, BEAT_TEX_3D = .6;   // how much the grain swells on the beat: pictures / texts and the background less than the 3D logo                            // the background answers the bass a little less than the elements
const bassCssBg = P => P ? `scale(${(1 + P.z) * Math.max(1, 1 + P.d * 1.3 * Math.cos(P.a))}, ${(1 + P.z) * Math.max(1, 1 + P.d * 1.3 * Math.sin(P.a))})` : '';
const boostTex = (T, f = 1, ov) => { if (!T || !bassFx.texOn) return T; const k = (ov && ov.smooth !== undefined ? ((bassPunch(tlNow || 0, 1, ov) || {}).k || 0) : texBoost) * f; if (k < .005) return T; const L = (a, b) => a + (b - a) * k, g = (v, d) => ov && ov[v] !== undefined ? ov[v] : d; return {...T, live: true, x: L(T.x, g('tx', bassFx.texX)), y: L(T.y, g('ty', bassFx.texY)), r: L(T.r, g('tr', bassFx.texR))}; };      // live: while the beat hits, the grain always moves (even if Texture is set to static)      // on a beat the Texture glides to its own "on beat" settings
const beatStopped = () => { if (bassFx.stopFrom === undefined && !bassFx.textsOnly) return false; let hi = -1; for (let q = 0; q < bassFx.hits.length && bassFx.hits[q].t <= (tlNow || 0) + 1e-6; q++) hi = q; return hi >= 0 && ((bassFx.stopFrom !== undefined && bassFx.hits[hi].t >= bassFx.stopFrom - 1e-6) || (!!bassFx.textsOnly && !bassFx.hits[hi].pick)); };
const boostBg = () => beatStopped() ? texGlobal('texAllBg') : boostTex(texGlobal('texAllBg'), BG_TEX);
const effTex = L => L.noTex ? null : (beatStopped() || !hitOkFor(L, tlNow || 0)) ? (L.tex || texGlobal('texAllPics')) : boostTex(L.tex || texGlobal('texAllPics'), bassAmt(L) * BEAT_TEX_PIC, L.bo);           // an element's own Texture wins over the global one; it swells with the bass
const effTex3 = o => boostTex(o.tex || texGlobal('texAll3d'), BEAT_TEX_3D);
function texturize(L, w, h, k, seed, out){                      // pushes every pixel by a random amount (one random push per x*y block); same maths for preview and export
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h)); const T = effTex(L);
  const key = [w, h, L.url.length, L.name].join('|');
  if (!L.texSrc || L.texSrc.key !== key){
    const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', {willReadFrequently: true});
    x.drawImage(L.img, 0, 0, w, h); L.texSrc = {key, data: x.getImageData(0, 0, w, h).data};
  }
  return texCore(L.texSrc.data, w, h, T, k, seed, out);
}
function texCore(data, w, h, T, k, seed, out){
  if (out.width !== w) out.width = w; if (out.height !== h) out.height = h;
  const ctx = out.getContext('2d'), id = ctx.createImageData(w, h), dst = new Uint32Array(id.data.buffer), src = new Uint32Array(data.buffer);
  const sx = Math.max(1, T.x * k), sy = Math.max(1, T.y * k), R = T.r * k / 2, cw = Math.ceil(w / sx), ch = Math.ceil(h / sy);
  const dx = new Int16Array(cw * ch), dy = new Int16Array(cw * ch);
  let a = ((Math.floor(seed) >>> 0) + 1) | 0;
  const rnd = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = 0; i < dx.length; i++){ dx[i] = Math.round((rnd() - .5) * 2 * R); dy[i] = Math.round((rnd() - .5) * 2 * R); }
  for (let y = 0; y < h; y++){
    const row = Math.floor(y / sy) * cw;
    for (let x = 0; x < w; x++){
      const i = row + Math.floor(x / sx), X = x + dx[i], Y = y + dy[i];
      if (X >= 0 && X < w && Y >= 0 && Y < h) dst[y * w + x] = src[Y * w + X];
    }
  }
  ctx.putImageData(id, 0, 0); return out;
}
function texFrame(L, now){                                      // keeps the preview canvas of a textured layer up to date
  const T = effTex(L);
  if (!T){ if (L.tcv){ L.tcv.remove(); L.tcv = null; L.el.style.visibility = ''; } return; }
  if (!L.tcv){ L.tcv = document.createElement('canvas'); L.tcv.dataset.texl = '1'; L.tcv.style.cssText = 'position:absolute;pointer-events:none;user-select:none'; view.insertBefore(L.tcv, L.el.nextSibling); L.texDirty = true; }
  const s = L.el.style, c = L.tcv.style;
  c.left = s.left; c.top = s.top; c.width = s.width; c.height = s.height; c.display = s.display; c.opacity = s.opacity; c.zIndex = s.zIndex; c.mixBlendMode = s.mixBlendMode;
  L.el.style.visibility = 'hidden';
  if (L.texBoostSeen !== texBoost){ L.texBoostSeen = texBoost; if (!T.live) L.texDirty = true; }      // live grain redraws on its own timer; redrawing on every frame of a beat froze slow browsers
  if (L.texDirty || (T.live && now - (L.texAt || 0) > texMs())){
    const r = rectOf(L, view.clientWidth, view.clientHeight), k = Math.min(2, window.devicePixelRatio || 1);
    if (r.w >= 1 && r.h >= 1 && L.img.complete) texturize(L, r.w * k, r.h * k, k * view.clientWidth / TEX_REF, T.live ? texStep(now) : 1, L.tcv);
    L.texAt = now; L.texDirty = false;
  }
}
const tex3dTmp = document.createElement('canvas'), tex3dOut = document.createElement('canvas'), tex3dExp = document.createElement('canvas');
function texture3d(src, w, h, k, seed, out, T){                     // the finished 3D picture with rough grainy edges
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h)); if (tex3dTmp.width !== w) tex3dTmp.width = w; if (tex3dTmp.height !== h) tex3dTmp.height = h;
  const x = tex3dTmp.getContext('2d', {willReadFrequently: true}); x.clearRect(0, 0, w, h); x.drawImage(src, 0, 0, w, h);
  return texCore(x.getImageData(0, 0, w, h).data, w, h, T, k, seed, out);
}
const texOwner = () => model ? model.userData.owner : null;
let tex3dCv = null, tex3dAt = 0;
function tex3dFrame(now){                                        // live preview of the 3D logo's texture: a canvas laid over the (hidden) 3D canvas
  const o = texOwner(), rc = renderer.domElement, T = o && effTex3(o);
  if (!o || !T){ if (tex3dCv){ tex3dCv.remove(); tex3dCv = null; rc.style.opacity = ''; } return; }
  if (!tex3dCv){ tex3dCv = document.createElement('canvas'); tex3dCv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none'; view.insertBefore(tex3dCv, rc.nextSibling); }
  tex3dCv.style.zIndex = rc.style.zIndex || ''; tex3dCv.style.mixBlendMode = rc.style.mixBlendMode || ''; rc.style.opacity = '0';
  if (now - tex3dAt < 40) return; tex3dAt = now;
  const k = Math.min(2, window.devicePixelRatio || 1), w = view.clientWidth * k, h = view.clientHeight * k;
  texture3d(rc, w, h, k * view.clientWidth / TEX_REF, T.live ? texStep(now) : 1, tex3dCv, T);
}
let back3d = false;
function paintStack(ctx, src, W, H){                   // pictures / texts and the 3D logo, in the right order
  if (back3d){ draw3d(ctx, src, W, H); paintOverlay(ctx, W, H); paintOverlay(ctx, W, H, true); }
  else { paintOverlay(ctx, W, H); draw3d(ctx, src, W, H); paintOverlay(ctx, W, H, true); }
}
const blend3d = () => $('blend3d').value || 'normal';
function draw3d(ctx, src, W, H){ ctx.save(); ctx.globalCompositeOperation = blend3d() === 'normal' ? 'source-over' : blend3d(); const o = texOwner(), T = o && effTex3(o); ctx.drawImage(T ? texture3d(src, W, H, W / TEX_REF, T.live ? texSeed : 1, tex3dExp, T) : src, 0, 0, W, H); ctx.restore(); }
function paintOverlay(ctx, W, H, front = false){
  for (const L of layers){
    if (!!L.front !== front || !visibleAt(L, tlNow || 0)) continue;
    const r = rectOf(L, W, H); ctx.save(); ctx.globalAlpha = L.op / 100 * blinkFactor(L, animProgress); { const P = bassAmt(L) ? bassPunch(tlNow || 0, bassAmt(L), L.bo, L) : null; if (P){ const cx = r.x + r.w / 2, cy = r.y + r.h / 2; ctx.translate(cx, cy); ctx.scale((1 + P.z) * Math.max(.2, 1 + P.d * 1.3 * Math.cos(P.a)), (1 + P.z) * Math.max(.2, 1 + P.d * 1.3 * Math.sin(P.a))); ctx.rotate(P.d * .3 * Math.sin(2 * P.a)); ctx.translate(-cx, -cy); } } ctx.globalCompositeOperation = L.blend && L.blend !== 'normal' ? L.blend : 'source-over';
    const TX = effTex(L);
    if (TX){ const k = W / TEX_REF; L.texOut = L.texOut || document.createElement('canvas'); ctx.drawImage(texturize(L, r.w, r.h, k, TX.live ? texSeed : 1, L.texOut), r.x, r.y, r.w, r.h); }
    else if (L.blur) drawBlurred(ctx, L, r, blurPx(L, W, H)); else ctx.drawImage(L.img, r.x, r.y, r.w, r.h); ctx.restore();
  }
}
function noiseCanvas(w, h, size, seed){        // grayscale noise, one random pixel per `size` frame pixels (seeded, so exports are repeatable)
  const nw = Math.max(2, Math.ceil(w / size)), nh = Math.max(2, Math.ceil(h / size));
  const c = document.createElement('canvas'); c.width = nw; c.height = nh;
  const x = c.getContext('2d'), im = x.createImageData(nw, nh), d = im.data;
  let a = (Math.floor(seed) >>> 0) || 1;
  const rnd = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = 0; i < d.length; i += 4){ const v = (rnd() * 255) | 0; d[i] = d[i+1] = d[i+2] = v; d[i+3] = 255; }
  x.putImageData(im, 0, 0); return c;
}
function paintNoise(ctx, W, H, seed){          // film grain on top of the finished frame (grain size follows the frame width, so it matches the preview)
  const amt = +$('noiseAmt').value / 100; if (amt <= 0) return;
  const size = Math.max(1, +$('noiseSize').value * (W / (view.clientWidth || W)));
  ctx.save(); ctx.globalAlpha = amt; ctx.imageSmoothingEnabled = false; ctx.drawImage(noiseCanvas(W, H, size, $('noiseAnim').checked ? seed : 1), 0, 0, W, H); ctx.restore();
}
function drawCover(ctx, v, w, h){
  const vw = v.videoWidth || v.naturalWidth, vh = v.videoHeight || v.naturalHeight; if (!vw) return;
  const s = Math.max(w / vw, h / vh), dw = vw * s, dh = vh * s;
  ctx.drawImage(v, (w - dw) / 2, (h - dh) / 2, dw, dh);
}
const fitRect = (f, W, H) => { const s = (f && f.s || 100) / 100, w = W * s, h = H * s; return {x: (W - w) / 2 + (f && f.x || 0) * W, y: (H - h) / 2 + (f && f.y || 0) * H, w, h}; };
function drawMedia(ctx, v, W, H, f){                          // a picture / video clip: fills the frame, or sits as a smaller / moved tile
  if (!f || (f.s || 100) === 100 && !f.x && !f.y) return drawCover(ctx, v, W, H);
  const r = fitRect(f, W, H); ctx.save(); ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip(); ctx.translate(r.x, r.y); drawCover(ctx, v, r.w, r.h); ctx.restore();
}
function applyFit(el, f){                                      // same thing for the live preview
  const key = f ? [f.s || 100, f.x || 0, f.y || 0].join() : '';
  if (el.dataset.fit === key) return; el.dataset.fit = key;
  if (!f || (f.s || 100) === 100 && !f.x && !f.y){ el.style.left = el.style.top = el.style.width = el.style.height = ''; return; }
  const r = fitRect(f, 100, 100); el.style.left = r.x + '%'; el.style.top = r.y + '%'; el.style.width = r.w + '%'; el.style.height = r.h + '%';
}
// paints whatever sits behind the logo in exports: the video if one is loaded, else the bg colour (unless transparent)
const bgPhoto = document.createElement('img'); bgPhoto.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:-1;display:none;pointer-events:none'; bgPhoto.draggable = false; view.appendChild(bgPhoto);
let bgNow = null;                                  // colour of the "+ Color" clip on screen right now
const bgTexTmp = document.createElement('canvas'), bgTexOut = document.createElement('canvas');
function drawMediaTex(ctx, el, w, h, fit, T, seed){                // the background photo / video with rough grainy edges (export and preview share this)
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h)); if (bgTexTmp.width !== w) bgTexTmp.width = w; if (bgTexTmp.height !== h) bgTexTmp.height = h;
  const x = bgTexTmp.getContext('2d', {willReadFrequently: true}); x.clearRect(0, 0, w, h); drawMedia(x, el, w, h, fit);
  ctx.drawImage(texCore(x.getImageData(0, 0, w, h).data, w, h, T, w / TEX_REF, seed, bgTexOut), 0, 0, w, h);
}
let bgTexCv = null, bgTexEl = null, bgTexAt = 0, bgPhCv = null, bgPhAt = 0;
function bgPhotoTexFrame(now){                                   // live preview: the background-row photo with the Texture (and the soft bass punch)
  const T = bgImgNow && bgPhoto.complete ? boostBg() : null;
  if (!T){ if (bgPhCv){ bgPhCv.remove(); bgPhCv = null; } bgPhoto.style.visibility = ''; return; }
  if (!bgPhCv){ bgPhCv = document.createElement('canvas'); bgPhCv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none'; view.insertBefore(bgPhCv, bgPhoto.nextSibling); }
  bgPhoto.style.visibility = 'hidden';
  if (now - bgPhAt < 70) return; bgPhAt = now;
  const k = Math.min(2, window.devicePixelRatio || 1), w = Math.round(view.clientWidth * k), h = Math.round(view.clientHeight * k), ctx = bgPhCv.getContext('2d');
  if (bgPhCv.width !== w) bgPhCv.width = w; if (bgPhCv.height !== h) bgPhCv.height = h;
  ctx.clearRect(0, 0, w, h); drawMediaTex(ctx, bgPhoto, w, h, null, T, T.live ? texStep(now) : 1);
}
function bgTexFrame(now){                                       // live preview: a textured copy laid over the hidden photo / video
  const T = vid ? boostBg() : null;
  if (bgTexEl && (bgTexEl !== (vid && vid.el) || !T)){ bgTexEl.style.visibility = ''; bgTexEl = null; }
  if (!T){ if (bgTexCv){ bgTexCv.remove(); bgTexCv = null; } return; }
  if (!bgTexCv){ bgTexCv = document.createElement('canvas'); bgTexCv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:0;pointer-events:none;mix-blend-mode:' + (vid.el.style.mixBlendMode || 'normal'); view.insertBefore(bgTexCv, vid.el.nextSibling); }
  bgTexEl = vid.el; if (bgTexCv.previousSibling !== vid.el) view.insertBefore(bgTexCv, vid.el.nextSibling);
  vid.el.style.visibility = 'hidden';
  if (now - bgTexAt < 70) return; bgTexAt = now;
  const k = Math.min(2, window.devicePixelRatio || 1), a = clipAt(tlNow || 0), w = Math.round(view.clientWidth * k), h = Math.round(view.clientHeight * k);
  const ctx = bgTexCv.getContext('2d'); if (bgTexCv.width !== w) bgTexCv.width = w; if (bgTexCv.height !== h) bgTexCv.height = h;
  ctx.clearRect(0, 0, w, h); drawMediaTex(ctx, vid.el, w, h, a && a.clip.fit, T, T.live ? texStep(now) : 1);
}
function paintBg(ctx, w, h){
  ctx.clearRect(0, 0, w, h);
  const P = bassPunch(tlNow || 0, BG_BASS, undefined, true), bgT = () => { if (!P) return; ctx.translate(w / 2, h / 2); ctx.scale((1 + P.z) * Math.max(1, 1 + P.d * 1.3 * Math.cos(P.a)), (1 + P.z) * Math.max(1, 1 + P.d * 1.3 * Math.sin(P.a))); ctx.translate(-w / 2, -h / 2); };
  if (bgNow){ ctx.fillStyle = bgNow; ctx.fillRect(0, 0, w, h); }
  else if (bgImgNow && bgImgNow.complete){ const T = boostBg(); ctx.save(); bgT(); if (T) drawMediaTex(ctx, bgImgNow, w, h, null, T, T.live ? texSeed : 1); else drawCover(ctx, bgImgNow, w, h); ctx.restore(); }
  if (vid){ const a = clipAt(tlNow || 0), T = boostBg(), bm = a && a.clip.blend; ctx.save(); bgT(); if (bm) ctx.globalCompositeOperation = bm; if (T) drawMediaTex(ctx, vid.el, w, h, a && a.clip.fit, T, T.live ? texSeed : 1); else drawMedia(ctx, vid.el, w, h, a && a.clip.fit); ctx.restore(); }
  else if (bgNow || bgImgNow){ /* the background row already filled it */ }
  else if (!$('tr').checked){ ctx.fillStyle = $('bgc').value; ctx.fillRect(0, 0, w, h); }
}
function updateVideoEnv(){
  if (!vid || !vid.reflect) return;
  vid.tex.needsUpdate = true;
  if (vid.veil) vid.veil.material.opacity = 1 - $('bgRefl').value / 100;
  if (vid.envScene.userData.key) positionKeyBox(vid.envScene.userData.key);
  const rt = pmrem.fromScene(vid.envScene, 0.03);
  if (vid.rt) vid.rt.dispose();
  vid.rt = rt; setSceneEnv(rt.texture);
}
/* ---------- shots (poses on the timeline) + holds ---------- */
function objRemap(o, t){                                        // timeline second -> animation second (holds freeze the clock)
  if (!o || !o.holds || !o.holds.length) return t;
  let ded = 0;
  for (const h of [...o.holds].sort((a, b) => a.t - b.t)){ if (t >= h.t + h.d) ded += h.d; else { if (t > h.t) return h.t - ded; break; } }
  return t - ded;
}
function objUnmap(o, r){                                        // animation second -> timeline second
  if (!o || !o.holds || !o.holds.length) return r;
  let ded = 0;
  for (const h of [...o.holds].sort((a, b) => a.t - b.t)){ if (r > h.t - ded + 1e-6) ded += h.d; else break; }
  return r + ded;
}
function shotPose(o, r, e){
  const s = o.shots; if (!s || !s.length) return null;
  const keyAt = i => { for (let k = i; k >= 0; k--) if (s[k].mat) return s[k].mat; return null; };   // a shot without a material keeps the one before it
  if (r <= s[0].t) return {...s[0], mA: keyAt(0), mB: keyAt(0), mw: 0}; const z = s[s.length - 1]; if (r >= z.t) return {...z, mA: keyAt(s.length - 1), mB: keyAt(s.length - 1), mw: 0};
  let i = 0; while (i < s.length - 2 && r >= s[i + 1].t) i++;
  const a = s[i], b = s[i + 1], u = (r - a.t) / Math.max(1e-6, b.t - a.t), w = e(u), L = k => a[k] + (b[k] - a[k]) * w;
  return {px: L('px'), py: L('py'), size: L('size'), ry: L('ry'), rx: L('rx'), rz: (a.rz || 0) + ((b.rz || 0) - (a.rz || 0)) * w, mA: keyAt(i), mB: keyAt(i + 1), mw: Math.min(1, Math.max(0, u))};
}
function keyShot(o, patch){                                     // save / update the shot at the playhead
  o.shots = o.shots || []; const r = objRemap(o, tlNow || 0), e = EASE[$('ease').value] || EASE.linear;
  let s = o.shots.find(x => Math.abs(x.t - r) < .12);
  if (!s){
    const p = shotPose(o, r, e) || {px: o.px || 0, py: o.py || 0, size: o.size || 100, ry: 0, rx: 0};
    s = {t: Math.round(r * 100) / 100, px: p.px, py: p.py, size: p.size, ry: p.ry || 0, rx: p.rx || 0, rz: p.rz || 0}; o.shots.push(s);
  }
  Object.assign(s, patch); o.shots.sort((a, b) => a.t - b.t);
  saveObjects(); renderObjects(); renderShots(); return s;
}
const mmss = t => { const m = Math.floor(t / 60), s = (t - m * 60).toFixed(1); return m + ':' + (s < 10 ? '0' : '') + s; };
function renderShots(){
  const sm = $('shotMat'); if (!sm.options.length) sm.innerHTML = '<option value="">Keep the same</option>' + Object.keys(MATS).map(k => `<option value="${k}">${MAT_NAMES[k] || k}</option>`).join('');
  const o = selectedObj(), on = !!(o && o.shotsOn);
  $('shotsOn').checked = on; $('shotsBox').hidden = !on;
  const sl = $('shotList'), hl = $('holdList'); sl.textContent = ''; hl.textContent = '';
  if (!o) return;
  (o.shots || []).forEach((s, i) => {
    const row = document.createElement('div'); row.className = 'prow'; const sp = document.createElement('span'); sp.textContent = `Shot ${i + 1} · ${mmss(objUnmap(o, s.t))}` + (s.mat ? ' · ' + (MAT_NAMES[s.mat] || s.mat) : '');
    const x = document.createElement('b'); x.textContent = '×'; x.title = 'Delete this shot';
    x.onclick = ev => { ev.stopPropagation(); o.shots.splice(i, 1); saveObjects(); renderObjects(); renderShots(); };
    row.onclick = () => tlSeek(objUnmap(o, s.t)); row.append(sp, x); sl.appendChild(row);
  });
  (o.holds || []).forEach((h, i) => {
    const row = document.createElement('div'); row.className = 'prow'; const sp = document.createElement('span'); sp.textContent = `Hold at ${mmss(h.t)} · ${h.d.toFixed(1)} s`;
    const x = document.createElement('b'); x.textContent = '×'; x.title = 'Delete this hold';
    x.onclick = ev => { ev.stopPropagation(); o.holds.splice(i, 1); saveObjects(); renderObjects(); renderShots(); };
    row.onclick = () => tlSeek(h.t); row.append(sp, x); hl.appendChild(row);
  });
}
for (const id of ['texOn', 'texAll3d', 'texAllPics', 'texAllBg', 'texX', 'texY', 'texR', 'texLive']) $(id).addEventListener('input', e => {
  layers.forEach(L => L.texDirty = true); if (e.target.type === 'range') e.target.parentElement.querySelector('output').textContent = e.target.value;
});
for (const id of ['texX', 'texY', 'texR']) $(id).dispatchEvent(new Event('input'));
/* ---------- picture / video clip: frame on the canvas to move and resize it ---------- */
const clipBox = document.createElement('div'); clipBox.id = 'clipBox'; clipBox.style.display = 'none';
for (const k of ['nw', 'ne', 'sw', 'se']){ const hd = document.createElement('i'); hd.dataset.k = k; clipBox.appendChild(hd); }
view.appendChild(clipBox);
let clipDrag = null;
function updateClipBox(){
  const c = clips[selClip], at = clips.length ? clipAt(tlNow || 0) : null;
  const show = ctxMode === 'clip' && !$('ctx').hidden && selKind === 'clip' && c && c.m && at && at.clip === c && !tlPlaying && !rec && forcePhase === null;
  if (!show){ clipBox.style.display = 'none'; return; }
  const r = fitRect(c.fit, view.clientWidth, view.clientHeight), s = clipBox.style;
  s.display = 'block'; s.left = r.x + 'px'; s.top = r.y + 'px'; s.width = r.w + 'px'; s.height = r.h + 'px';
}
clipBox.addEventListener('pointerdown', e => {                       // a corner: resize around the centre
  const k = e.target.dataset && e.target.dataset.k; const c = clips[selClip]; if (!k || !c) return;
  e.preventDefault(); e.stopPropagation(); clipBox.setPointerCapture(e.pointerId);
  const W = view.clientWidth, H = view.clientHeight, r = fitRect(c.fit, W, H), cx = r.x + r.w / 2, cy = r.y + r.h / 2, [x, y] = framePt(e);
  clipDrag = {c, cx, cy, d: Math.max(8, Math.hypot(x - cx, y - cy)), s: (c.fit && c.fit.s) || 100, kind: 'size'};
});
view.addEventListener('pointerdown', e => {                          // Shift + drag inside the frame: move it
  const c = clips[selClip]; if (!e.shiftKey || clipBox.style.display === 'none' || !c || e.button !== 0) return;
  const [x, y] = framePt(e), W = view.clientWidth, H = view.clientHeight, r = fitRect(c.fit, W, H);
  if (x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) return;
  e.preventDefault(); e.stopImmediatePropagation(); view.setPointerCapture(e.pointerId);
  clipDrag = {c, x, y, fx: (c.fit && c.fit.x) || 0, fy: (c.fit && c.fit.y) || 0, kind: 'move'};
}, true);
const clipDragMove = e => {
  if (!clipDrag) return; const d = clipDrag, [x, y] = framePt(e), W = view.clientWidth, H = view.clientHeight;
  d.c.fit = {s: 100, x: 0, y: 0, ...(d.c.fit || {})};
  if (d.kind === 'size') d.c.fit.s = clamp(Math.round(d.s * Math.hypot(x - d.cx, y - d.cy) / d.d), 10, 200);
  else { d.c.fit.x = clamp(d.fx + (x - d.x) / W, -1, 1); d.c.fit.y = clamp(d.fy + (y - d.y) / H, -1, 1); }
  syncScene(tlNow || 0); ctxSync();
};
const clipDragEnd = () => { if (!clipDrag) return; clipDrag = null; saveClips(); };
clipBox.addEventListener('pointermove', clipDragMove); view.addEventListener('pointermove', clipDragMove, true);
clipBox.addEventListener('pointerup', clipDragEnd); view.addEventListener('pointerup', clipDragEnd, true);
$('logoLayer').addEventListener('change', e => {
  const o = selectedObj(); if (!o) return;
  const clash = lane => objects.some(x => x !== o && (x.lane || 0) === lane && x.from < o.to - 1e-6 && x.to > o.from + 1e-6);
  if (e.target.checked){ let l = 1; while (clash(l)) l++; o.lane = l; }
  else if (clash(0)){ e.target.checked = true; setStatus('Another 3D object is in that spot of the main row - move this one first.'); return; }
  else o.lane = 0;
  syncScene(tlNow || 0); saveObjects(); renderObjects();
});
$('shTex').addEventListener('change', e => { const o = selectedObj(); if (!o) return; o.tex = e.target.checked ? {...TEX_DEF} : undefined; $('shTexBox').hidden = !o.tex; saveObjects(); });
for (const [id, k] of [['shTexX', 'x'], ['shTexY', 'y'], ['shTexR', 'r']]) $(id).addEventListener('input', e => { const o = selectedObj(); if (!o || !o.tex) return; o.tex[k] = +e.target.value; e.target.parentElement.querySelector('output').textContent = e.target.value; saveObjects(); });
$('shBass').addEventListener('input', e => { const o = selectedObj(); if (!o) return; const v = +e.target.value / 100; o.bassAmt = v === 1 ? undefined : v; e.target.parentElement.querySelector('output').textContent = e.target.value; saveObjects(); syncScene(tlNow || 0); });
$('shTexLive').addEventListener('change', e => { const o = selectedObj(); if (!o || !o.tex) return; o.tex.live = e.target.checked; saveObjects(); });
$('shotsOn').addEventListener('change', () => { const o = selectedObj(); if (!o) return; o.shotsOn = $('shotsOn').checked; saveObjects(); renderObjects(); renderShots(); });
{
  const sel = $('shotMat');
  sel.addEventListener('change', () => { const o = selectedObj(); if (o && o.shotsOn) keyShot(o, {mat: sel.value || undefined}); });
}
$('shotAdd').addEventListener('click', () => { const o = selectedObj(); if (o) keyShot(o, {}); });
for (const [id, k] of [['shotRy', 'ry'], ['shotRx', 'rx'], ['shotRz', 'rz']]){
  $(id).addEventListener('input', e => { e.target.parentElement.querySelector('output').textContent = e.target.value + '°'; const o = selectedObj(); if (o && o.shotsOn) keyShot(o, {[k]: +e.target.value}); });
}
$('holdLen').addEventListener('input', e => e.target.parentElement.querySelector('output').textContent = (+e.target.value).toFixed(1) + ' s');
$('holdLen').dispatchEvent(new Event('input'));
$('holdAdd').addEventListener('click', () => {
  const o = selectedObj(); if (!o) return; o.holds = o.holds || [];
  const t = Math.round((tlNow || 0) * 10) / 10, d = +$('holdLen').value;
  if (o.holds.some(h => t < h.t + h.d && t + d > h.t)){ setStatus('That spot already has a hold - pick a free moment.'); return; }
  o.holds.push({t, d}); o.holds.sort((a, b) => a.t - b.t); saveObjects(); renderObjects(); renderShots();
});

const MAT_NAMES = {plastic:'Glossy plastic', metal:'Brushed metal', shiny:'Shining metal', chrome:'Mirror chrome', matte:'Matte', gold:'Gold', glitterGold:'Glitter gold', glitterSilver:'Glitter silver', glitterRed:'Glitter red', ice:'Frosted ice', velvetRed:'Velvet red', velvetGreen:'Velvet emerald', candy:'Candy red', candyCane:'Candy cane'};
const smooth01 = x => x * x * (3 - 2 * x);
function morphMaterial(m, pose){                                // metal -> metal transition: the look melts from one material into the next with a flash of reflection
  const own = m.userData.owner; if (!own.shotsOn || !pose || !pose.mA && !pose.mB) return;
  m.traverse(o => {
    if (!o.isMesh || !o.material.userData.raw) return; const mt = o.material, U = mt.userData;
    const dA = MATS[pose.mA || U.key] || MATS[U.key], dB = MATS[pose.mB || pose.mA || U.key] || dA, w = smooth01(pose.mw || 0);
    const colOf = d => { const c = U.raw.clone(); if (d.tint) c.lerp(new THREE.Color().setRGB(d.tint[0] / 255, d.tint[1] / 255, d.tint[2] / 255, THREE.SRGBColorSpace), .85); if (d.white) c.lerp(new THREE.Color(0xffffff), d.white); return c; };
    const mix = k => (dA[k] || 0) + ((dB[k] || 0) - (dA[k] || 0)) * w;
    mt.color.copy(colOf(dA)).lerp(colOf(dB), w);
    mt.metalness = mix('metalness'); mt.roughness = mix('roughness'); mt.clearcoat = mix('clearcoat'); mt.clearcoatRoughness = mix('clearcoatRoughness');
    const flash = 1 + 1.1 * Math.sin(Math.PI * w);                 // reflections flare up while it changes
    U.envBase = ((dA.env || 1) + ((dB.env || 1) - (dA.env || 1)) * w) * flash; mt.envMapIntensity = U.envBase * (+$('envI').value);
    const sh = (w < .5 ? dA : dB).sheen; if (sh){ mt.sheen = 1; mt.sheenRoughness = .45; mt.sheenColor = new THREE.Color().setRGB(sh[0] / 255, sh[1] / 255, sh[2] / 255, THREE.SRGBColorSpace); } else mt.sheen = 0;
  });
}
function animModel(m, curT, mode, e, cycle, rank){
  if (rank === 0) texBoost = 0;              // pose one 3D object (every layered object has its own shots / holds)
  const own = m.userData.owner, aT = objRemap(own, curT), main = m === model;
  const pose = own.shotsOn && own.shots && own.shots.length ? shotPose(own, aT, e) : null;
  if (pose && !(logoDrag && logoDrag.o === own)){ own.px = pose.px; own.py = pose.py; own.size = pose.size; }
  const ph = forcePhase !== null ? forcePhase : (aT % cycle) / cycle, mp = Math.min(1, ph / animShareV), pp = mp < .5 ? mp * 2 : 2 - mp * 2;
  const base = (m.userData.base || 1) * ((own.size || 100) / 100);   // size set with the frame on the canvas
  m.position.set(0, 0, 0); m.rotation.set(0, 0, 0); m.scale.setScalar(base);
  if (mode === 'spin') m.rotation.y = e(mp) * Math.PI * 2;
  else if (mode === 'swing') m.rotation.y = (e(pp) * 2 - 1) * 0.7;
  else if (mode === 'float'){ const v = e(pp) - .5; m.position.y = v * 0.6; m.rotation.set(v * .2, v * .5, 0); }
  else if (mode === 'pulse') m.scale.setScalar(base * (1 + .14 * e(pp)));
  if (pose && own.rotDrag){ pose.ry = own.rotDrag.ry; pose.rx = own.rotDrag.rx; pose.rz = own.rotDrag.rz || 0; }
  { const T = own.rotDrag && !pose ? own.rotDrag : own.turn; if (T && !pose){ m.rotation.y += (T.ry || 0) * Math.PI / 180; m.rotation.x += (T.rx || 0) * Math.PI / 180; m.rotation.z += (T.rz || 0) * Math.PI / 180; } }
  morphMaterial(m, pose);
  if (pose){ m.rotation.y += (pose.ry || 0) * Math.PI / 180; m.rotation.x += (pose.rx || 0) * Math.PI / 180; m.rotation.z += (pose.rz || 0) * Math.PI / 180; }
  if (own.px || own.py){                                  // moved on the canvas: shift along the screen's own right / up
    camera.updateMatrixWorld();
    const h = 2 * camera.position.distanceTo(controls.target) * Math.tan(camera.fov * Math.PI / 360) / camera.zoom;
    m.position.addScaledVector(moveX.setFromMatrixColumn(camera.matrixWorld, 0), (own.px || 0) * h * camera.aspect);
    m.position.addScaledVector(moveY.setFromMatrixColumn(camera.matrixWorld, 1), -(own.py || 0) * h);
  }
  { const P = bassPunch(curT, own.bassAmt === undefined ? 1 : own.bassAmt);                              // (each 3D object has its own Bass effect slider) bass hit: a punch at every dot on the timeline that eases back out
    if (P){
      m.scale.multiplyScalar(1 + P.z);
      m.scale.x *= Math.max(.2, 1 + P.d * 1.3 * Math.cos(P.a)); m.scale.y *= Math.max(.2, 1 + P.d * 1.3 * Math.sin(P.a));
      m.rotation.z += P.d * .3 * Math.sin(2 * P.a);
      texBoost = Math.max(texBoost, Math.min(1, P.k));        // the Texture answers the same kick
    } }
  if (rank) m.position.z += rank * 0.6;                    // layered objects sit one in front of the other
  if (main && pose && !$('shape').hidden){
    for (const [id, v] of [['shotRy', pose.ry], ['shotRx', pose.rx], ['shotRz', pose.rz || 0]]) if (document.activeElement !== $(id)){ $(id).value = Math.round(v); $(id).parentElement.querySelector('output').textContent = Math.round(v) + '°'; }
  }
}
renderer.setAnimationLoop(() => {
  const now = performance.now(), dt = Math.min(.1, (now - lastT) / 1000); lastT = now;
  const mode = $('anim').value, e = EASE[$('ease').value] || EASE.linear;
  if (tlPlaying) tlTick(now);                                  // timeline preview playing
  if (rec){ tlNow = Math.min(tlTotal() - .001, (now - rec.t0) / 1000); updatePlayhead(); }   // recording follows the timeline clock
  if (document.body.dataset.screen !== 'editor') return;
  const curT = tlNow || 0;
  syncScene(curT, forcePhase !== null);
  const motionDur = 4 / +$('animSpeed').value, cycle = motionDur + +$('animPause').value;   // spin takes 4 s at speed 1, then the pause
  animShareV = motionDur / cycle;                              // part of the loop the logo moves; the rest is the pause (logo faces front)
  const aT = objRemap(model ? model.userData.owner : null, curT);   // the main object's animation clock (frozen during holds)
  phase = forcePhase !== null ? forcePhase : (aT % cycle) / cycle;
  const mp = Math.min(1, phase / animShareV);                  // motion progress: runs 0..1 over the motion part, then holds (logo faces front)
  const pp = mp < .5 ? mp * 2 : 2 - mp * 2;                    // ping-pong 0..1..0
  animProgress = mode === 'spin' ? e(mp) : mp;                 // what "during the spin" blinking is locked to
  { const P = bassPunch(curT), css = bassCss(bassPunch(curT, 1, undefined, true));               // pictures and texts get the same bass punch (with or without a 3D logo)
    if (!sceneModels.length) texBoost = P ? Math.min(1, P.k) : 0;
    const cache = {}; for (const L of layers){ const f = bassAmt(L), c = L.bassOnly ? (f ? bassCss(bassPunch(curT, f, L.bo, L)) : '') : L.bo ? (f ? bassCss(bassPunch(curT, f, L.bo, true)) : '') : f === 1 ? css : f ? (cache[f] ??= bassCss(bassPunch(curT, f, undefined, true))) : ''; L.el.style.transform = c; if (L.tcv) L.tcv.style.transform = c; } }
  for (const L of layers) L.el.style.display = visibleAt(L, curT) ? '' : 'none';   // texts only show in their seconds
  if ($('ovlBlinkOn').checked) for (const L of layers) L.el.style.opacity = L.op / 100 * blinkFactor(L);
  if (forcePhase === null) texSeed = texStep(rec ? now - rec.t0 : now); for (const L of layers) texFrame(L, now);
  { const live = new Set(layers.map(L => L.tcv)); view.querySelectorAll('canvas[data-texl]').forEach(c => { if (!live.has(c)) c.remove(); }); }      // a textured copy whose picture / text is gone (deleted, undone, reloaded) must not stay as a ghost
  sceneModels.forEach((m, rank) => animModel(m, curT, mode, e, cycle, rank));
  if ($('sweep').checked){ shine.intensity = 220; shine.position.x = -8 + 16 * e(phase); }
  else shine.intensity = 0;
  if (vid && vid.isVideo && vid.reflect && forcePhase === null && now - lastEnvT > 100){ lastEnvT = now; updateVideoEnv(); }
  controls.update(); renderer.render(scene, camera); tex3dFrame(now); bgTexFrame(now); bgPhotoTexFrame(now);
  { const css = bassCssBg(bassPunch(curT, BG_BASS, undefined, true)); for (const el of [bgPhoto, bgPhCv, vid && vid.el, bgTexCv]) if (el) el.style.transform = css; } updateClipBox(); updateLogoFrame();
  { const amt = +$('noiseAmt').value / 100;                       // grain over the preview (about 12 fps when animated)
    if (amt > 0){
      const size = +$('noiseSize').value, anim = $('noiseAnim').checked, key = size + '|' + view.clientWidth + '|' + view.clientHeight;
      if (key !== noiseKey || (anim && now - noiseLast > noiseMs())){
        const nc = noiseCanvas(view.clientWidth, view.clientHeight, size, anim ? now : 1); noiseKey = key; noiseLast = now;
        noiseCv.width = nc.width; noiseCv.height = nc.height; noiseCv.getContext('2d').drawImage(nc, 0, 0);
      }
      noiseCv.style.display = 'block'; noiseCv.style.opacity = amt;
    } else noiseCv.style.display = 'none'; }
  if (viewDirty){                                                // save the view once orbit / pan / zoom has fully settled
    const d = camera.position.distanceTo(lastCam) + controls.target.distanceTo(lastTgt);
    lastCam.copy(camera.position); lastTgt.copy(controls.target);
    if (d < 1e-4){ if (++viewStable >= 3){ saveView(); viewDirty = false; } } else viewStable = 0;
  }
  if (rec){
    const {c, ctx} = rec;
    if ((clipAt(curT) || {clip: {}}).clip.kind === 'black'){ ctx.clearRect(0, 0, c.width, c.height); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height); }   // black pause
    else { paintBg(ctx, c.width, c.height); paintStack(ctx, renderer.domElement, c.width, c.height); paintNoise(ctx, c.width, c.height, noiseStep(now - rec.t0)); }
  }
});

/* ---------- image -> mask pipeline ---------- */

function rasterize(img, res){
  const iw = img.naturalWidth || 512, ih = img.naturalHeight || 512;
  const s = res / Math.max(iw, ih);
  const w = Math.max(2, Math.round(iw * s)), h = Math.max(2, Math.round(ih * s));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', {willReadFrequently:true});
  ctx.drawImage(img, 0, 0, w, h);
  return {w, h, data: ctx.getImageData(0, 0, w, h).data};
}

function foregroundMask({w, h, data}, removeBg, tol, invert){
  const n = w * h, fg = new Uint8Array(n);
  let transparent = 0;
  for (let i = 0; i < n; i++) if (data[i*4+3] < 128) transparent++;
  if (!removeBg) { fg.fill(1); }
  else if (transparent > n * 0.005) {
    for (let i = 0; i < n; i++) fg[i] = data[i*4+3] >= 128 ? 1 : 0;
  } else {
    // background = most common colour along the border
    const counts = new Map();
    const add = (x, y) => {
      const i = (y*w + x)*4;
      const k = (data[i]>>4)<<8 | (data[i+1]>>4)<<4 | (data[i+2]>>4);
      counts.set(k, (counts.get(k)||0) + 1);
    };
    for (let x = 0; x < w; x++){ add(x,0); add(x,h-1); }
    for (let y = 0; y < h; y++){ add(0,y); add(w-1,y); }
    const kk = [...counts.entries()].sort((a,b)=>b[1]-a[1])[0][0];
    const br = ((kk>>8)&15)*16+8, bg = ((kk>>4)&15)*16+8, bb = (kk&15)*16+8;
    const t2 = tol*tol;
    const bgLike = i => { const dr = data[i*4]-br, dg = data[i*4+1]-bg, db = data[i*4+2]-bb; return (dr*dr+dg*dg+db*db) <= t2; };
    fg.fill(1);
    // flood-fill background from the border so enclosed areas of the same colour stay solid
    const stack = [];
    const push = i => { if (fg[i] && bgLike(i)){ fg[i] = 0; stack.push(i); } };
    for (let x = 0; x < w; x++){ push(x); push((h-1)*w+x); }
    for (let y = 0; y < h; y++){ push(y*w); push(y*w+w-1); }
    while (stack.length){
      const i = stack.pop(), x = i % w, y = (i / w) | 0;
      if (x > 0) push(i-1); if (x < w-1) push(i+1); if (y > 0) push(i-w); if (y < h-1) push(i+w);
    }
  }
  if (invert) for (let i = 0; i < n; i++) fg[i] ^= 1;
  return fg;
}

// k-means on foreground colours -> label per pixel (255 = background)
function quantize({w, h, data}, fg, k){
  const n = w*h, labels = new Uint8Array(n).fill(255);
  const idx = []; for (let i = 0; i < n; i++) if (fg[i]) idx.push(i);
  if (!idx.length) return {labels, colors: []};
  const px = i => [data[i*4], data[i*4+1], data[i*4+2]];
  const d2 = (a,b) => (a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2;
  const step = Math.max(1, Math.floor(idx.length / 5000));
  const sample = []; for (let j = 0; j < idx.length; j += step) sample.push(px(idx[j]));
  // farthest-point init
  const mean = sample.reduce((m,p)=>[m[0]+p[0],m[1]+p[1],m[2]+p[2]],[0,0,0]).map(v=>v/sample.length);
  let cents = [sample.reduce((b,p)=>d2(p,mean)<d2(b,mean)?p:b, sample[0])];
  while (cents.length < k){
    let best = null, bd = -1;
    for (const p of sample){ const d = Math.min(...cents.map(c=>d2(p,c))); if (d > bd){bd = d; best = p;} }
    if (bd < 100) break; // no more distinct colours
    cents.push(best);
  }
  for (let it = 0; it < 10; it++){
    const sum = cents.map(()=>[0,0,0,0]);
    for (const p of sample){
      let bi = 0, bd = 1e9;
      cents.forEach((c,i)=>{const d=d2(p,c); if(d<bd){bd=d;bi=i;}});
      const s = sum[bi]; s[0]+=p[0]; s[1]+=p[1]; s[2]+=p[2]; s[3]++;
    }
    cents = cents.map((c,i)=> sum[i][3] ? [sum[i][0]/sum[i][3], sum[i][1]/sum[i][3], sum[i][2]/sum[i][3]] : c);
  }
  for (const i of idx){
    const p = px(i); let bi = 0, bd = 1e9;
    for (let c = 0; c < cents.length; c++){ const d = d2(p, cents[c]); if (d < bd){bd = d; bi = c;} }
    labels[i] = bi;
  }
  // one majority-filter pass to clean anti-aliased edges between colours
  if (cents.length > 1){
    const out = labels.slice();
    for (let y = 1; y < h-1; y++) for (let x = 1; x < w-1; x++){
      const i = y*w+x; if (labels[i] === 255) continue;
      const cnt = new Uint8Array(cents.length);
      for (let dy=-1; dy<=1; dy++) for (let dx=-1; dx<=1; dx++){ const l = labels[i+dy*w+dx]; if (l!==255) cnt[l]++; }
      let bi = labels[i]; for (let c = 0; c < cnt.length; c++) if (cnt[c] > cnt[bi]) bi = c;
      out[i] = bi;
    }
    labels.set(out);
  }
  return {labels, colors: cents};
}

function boxBlur(f, W, H, passes){
  const tmp = new Float32Array(f.length);
  for (let p = 0; p < passes; p++){
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++){
      const i = y*W+x;
      tmp[i] = ((x>0?f[i-1]:0) + f[i] + (x<W-1?f[i+1]:0)) / 3;
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++){
      const i = y*W+x;
      f[i] = ((y>0?tmp[i-W]:0) + tmp[i] + (y<H-1?tmp[i+W]:0)) / 3;
    }
  }
  return f;
}

// marching squares -> closed oriented loops (sub-pixel)
function traceLoops(f, W, H, thr = 0.5){
  const N = W*H, next = new Map();
  for (let y = 0; y < H-1; y++) for (let x = 0; x < W-1; x++){
    const a = f[y*W+x] >= thr, b = f[y*W+x+1] >= thr, c = f[(y+1)*W+x+1] >= thr, d = f[(y+1)*W+x] >= thr;
    const idx = (a<<3)|(b<<2)|(c<<1)|(d?1:0);
    if (idx === 0 || idx === 15) continue;
    const T = y*W+x, B = (y+1)*W+x, L = N+y*W+x, R = N+y*W+x+1;
    let s;
    switch (idx){
      case 8: s=[[T,L]]; break; case 4: s=[[R,T]]; break; case 2: s=[[B,R]]; break; case 1: s=[[L,B]]; break;
      case 7: s=[[L,T]]; break; case 11: s=[[T,R]]; break; case 13: s=[[R,B]]; break; case 14: s=[[B,L]]; break;
      case 12: s=[[R,L]]; break; case 3: s=[[L,R]]; break; case 9: s=[[T,B]]; break; case 6: s=[[B,T]]; break;
      case 10: { const m=(f[y*W+x]+f[y*W+x+1]+f[(y+1)*W+x+1]+f[(y+1)*W+x])/4>=thr; s = m ? [[T,R],[B,L]] : [[T,L],[B,R]]; break; }
      case 5:  { const m=(f[y*W+x]+f[y*W+x+1]+f[(y+1)*W+x+1]+f[(y+1)*W+x])/4>=thr; s = m ? [[L,T],[R,B]] : [[R,T],[L,B]]; break; }
    }
    for (const [p,q] of s) next.set(p, q);
  }
  const posOf = id => {
    if (id < N){ const x = id % W, y = (id / W) | 0; const a = f[y*W+x], b = f[y*W+x+1]; return [x + (thr-a)/(b-a), y]; }
    id -= N; const x = id % W, y = (id / W) | 0; const a = f[y*W+x], b = f[(y+1)*W+x]; return [x, y + (thr-a)/(b-a)];
  };
  const seen = new Set(), loops = [];
  for (const start of next.keys()){
    if (seen.has(start)) continue;
    const pts = []; let cur = start, ok = true;
    while (!seen.has(cur)){
      seen.add(cur); pts.push(posOf(cur));
      const nx = next.get(cur); if (nx === undefined){ ok = false; break; }
      cur = nx;
    }
    if (ok && pts.length >= 3) loops.push(pts);
  }
  return loops;
}

const area = p => { let a = 0; for (let i = 0; i < p.length; i++){ const q = p[(i+1)%p.length]; a += p[i][0]*q[1] - q[0]*p[i][1]; } return a/2; };

function rdp(pts, eps){
  if (pts.length < 3) return pts;
  const [ax, ay] = pts[0], [bx, by] = pts[pts.length-1];
  const dx = bx-ax, dy = by-ay, len = Math.hypot(dx, dy) || 1e-9;
  let md = -1, mi = 0;
  for (let i = 1; i < pts.length-1; i++){
    const d = Math.abs(dy*(pts[i][0]-ax) - dx*(pts[i][1]-ay)) / len;
    if (d > md){ md = d; mi = i; }
  }
  if (md <= eps) return [pts[0], pts[pts.length-1]];
  return rdp(pts.slice(0, mi+1), eps).slice(0, -1).concat(rdp(pts.slice(mi), eps));
}
// corner-preserving smoothing: gently relaxes jagged/curvy stretches, leaves sharp corners alone
function smoothLoop(p, passes){
  const n = p.length; if (n < 8) return p;
  for (let k = 0; k < passes; k++){
    const q = p.map((pt, i) => {
      const a = p[(i-1+n)%n], c = p[(i+1)%n];
      const v1x = pt[0]-a[0], v1y = pt[1]-a[1], v2x = c[0]-pt[0], v2y = c[1]-pt[1];
      const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-6 || l2 < 1e-6) return pt;
      const cos = (v1x*v2x + v1y*v2y) / (l1*l2);
      if (cos < 0.8) return pt;                       // turn > ~37°: real corner, keep it
      return [a[0]*.25 + pt[0]*.5 + c[0]*.25, a[1]*.25 + pt[1]*.5 + c[1]*.25];
    });
    p = q;
  }
  return p;
}
function simplifyLoop(p, eps){
  let m = 0, md = -1;
  for (let i = 1; i < p.length; i++){ const d = (p[i][0]-p[0][0])**2 + (p[i][1]-p[0][1])**2; if (d > md){ md = d; m = i; } }
  const a = rdp(p.slice(0, m+1), eps), b = rdp(p.slice(m).concat([p[0]]), eps);
  return a.slice(0, -1).concat(b.slice(0, -1));
}
function inPoly(pt, poly){
  let c = false;
  for (let i = 0, j = poly.length-1; i < poly.length; j = i++){
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj-xi)*(pt[1]-yi)/(yj-yi) + xi) c = !c;
  }
  return c;
}

function loopsToShapes(loops, minArea){
  const info = loops.map(p => ({p, a: area(p)})).filter(o => Math.abs(o.a) >= minArea && o.p.length >= 3);
  if (!info.length) return [];
  const big = info.reduce((m, o) => Math.abs(o.a) > Math.abs(m.a) ? o : m);
  const S = Math.sign(big.a);
  const outers = info.filter(o => Math.sign(o.a) === S).map(o => ({...o, holes: []}));
  for (const h of info.filter(o => Math.sign(o.a) !== S)){
    let best = null;
    for (const o of outers) if (inPoly(h.p[0], o.p) && (!best || Math.abs(o.a) < Math.abs(best.a))) best = o;
    if (best) best.holes.push(h.p);
  }
  const v = p => p.map(([x, y]) => new THREE.Vector2(x, -y));
  return outers.map(o => {
    const s = new THREE.Shape(v(o.p));
    o.holes.forEach(h => s.holes.push(new THREE.Path(v(h))));
    // rough half-thickness of the shape (area / perimeter) – used to keep the bevel from swallowing thin parts
    const per = l => { let L = 0; for (let i = 0; i < l.length; i++){ const q = l[(i+1)%l.length]; L += Math.hypot(q[0]-l[i][0], q[1]-l[i][1]); } return L; };
    const A = Math.abs(o.a) - o.holes.reduce((a, h) => a + Math.abs(area(h)), 0);
    const P = per(o.p) + o.holes.reduce((a, h) => a + per(h), 0);
    // sharpest corner -> miter length factor (a bevel offset at a sharp tip is b / cos(turn/2) long)
    let maxTurn = 0;
    for (const l of [o.p, ...o.holes]) for (let i = 0; i < l.length; i++){
      const a = l[(i-1+l.length)%l.length], c = l[(i+1)%l.length], pt = l[i];
      const x1 = pt[0]-a[0], y1 = pt[1]-a[1], x2 = c[0]-pt[0], y2 = c[1]-pt[1];
      const l1 = Math.hypot(x1, y1), l2 = Math.hypot(x2, y2);
      if (l1 < 2 || l2 < 2) continue;
      maxTurn = Math.max(maxTurn, Math.acos(Math.max(-1, Math.min(1, (x1*x2 + y1*y2) / (l1*l2)))));
    }
    s.miter = 1 / Math.max(0.3, Math.cos(maxTurn / 2));
    s.thick = Math.max(0.2, A / Math.max(P, 1));
    return s;
  });
}

/* ---------- procedural textures ---------- */
const TS = 512;
const hash = (x, y, s) => { let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
const vnoise = (x, y, px, py, s) => {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const u = fx*fx*(3-2*fx), v = fy*fy*(3-2*fy);
  const g = (a, b) => hash(((a % px) + px) % px, ((b % py) + py) % py, s);
  return (g(ix,iy)*(1-u) + g(ix+1,iy)*u)*(1-v) + (g(ix,iy+1)*(1-u) + g(ix+1,iy+1)*u)*v;
};
const fbm = (u, v, fx, fy, oct, s) => { let a = .5, t = 0, px = fx, py = fy;
  for (let o = 0; o < oct; o++){ t += a * vnoise(u*px, v*py, px, py, s+o); a *= .5; px *= 2; py *= 2; } return t; };
const clamp01 = x => Math.max(0, Math.min(1, x));
const frac = x => x - Math.floor(x);
function worley(u, v, n, s){
  const cx = Math.floor(u*n), cy = Math.floor(v*n); let d = 9;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++){
    const gx = cx+i, gy = cy+j, wx = ((gx % n)+n)%n, wy = ((gy % n)+n)%n;
    const px = gx + hash(wx, wy, s), py = gy + hash(wx, wy, s+77);
    d = Math.min(d, Math.hypot(u*n - px, v*n - py));
  } return d;
}
const PATTERNS = {
  brushed:(u,v)=>.55 + (fbm(u,v,2,220,3,1)*.7 + fbm(u,v,8,480,1,9)*.3 - .5)*1.3,
  hammered:(u,v)=>{ const d = worley(u,v,9,3); return .35 + .6*Math.cos(clamp01(d*1.15)*Math.PI/2) + (fbm(u,v,40,40,2,4)-.5)*.1; },
  carbon:(u,v)=>{ const n = 16, cx = Math.floor(u*n), cy = Math.floor(v*n), lx = frac(u*n), ly = frac(v*n);
    const over = (cx + cy) % 2 === 0;
    const t = over ? Math.sin(ly*Math.PI) * (.75 + .25*Math.sin(lx*Math.PI)) : Math.sin(lx*Math.PI) * (.75 + .25*Math.sin(ly*Math.PI));
    return .12 + .6*t + (hash(Math.floor(u*TS), Math.floor(v*TS), 5)-.5)*.06; },
  wood:(u,v)=>{ const w = fbm(u,v,3,3,3,2); const g = frac(u*7 + w*4);
    return .38 + .45*Math.pow(g,1.4) + (fbm(u,v,2,160,2,4)-.5)*.35; },
  marble:(u,v)=>{ const n = fbm(u,v,3,3,5,5), t = Math.abs(Math.sin((u*3 + v*2 + n*4)*Math.PI));
    return .93 - .6*Math.pow(1-t, 7) - .15*Math.pow(1-Math.abs(Math.sin((u*5 - v*4 + n*6)*Math.PI)), 12) + (fbm(u,v,24,24,2,6)-.5)*.08; },
  concrete:(u,v)=>.62 + (fbm(u,v,8,8,5,6)-.5)*.9 + (hash(Math.floor(u*TS), Math.floor(v*TS), 8)-.5)*.18,
  leather:(u,v)=>{ const d = worley(u,v,26,11); return 1 - Math.pow(clamp01(d*1.9), 2.2)*.85 + (fbm(u,v,64,64,2,3)-.5)*.1; },
  glitter:(u,v)=>.3 + .7*Math.pow(hash(Math.floor(u*TS), Math.floor(v*TS), 21), 3),                       // a few bright grains among dull ones
  frost:(u,v)=>.72 + (fbm(u,v,120,120,2,3)-.5)*.5 + (hash(Math.floor(u*TS), Math.floor(v*TS), 14)-.5)*.2,   // fine icy crystals
  velvet:(u,v)=>.82 + (fbm(u,v,180,180,2,5)-.5)*.3 + (hash(Math.floor(u*TS), Math.floor(v*TS), 9)-.5)*.12, // soft pile
  fabric:(u,v)=>{ const n = 56, cx = Math.floor(u*n), cy = Math.floor(v*n);
    const over = (cx + cy) % 2 === 0, t = over ? Math.sin(frac(v*n)*Math.PI) : Math.sin(frac(u*n)*Math.PI);
    return .3 + .5*t + (fbm(u,v,200,200,1,4)-.5)*.3; },
};
const TINTS = { brushed:[225,225,232], hammered:[222,226,235], carbon:[255,255,255], wood:[205,142,84], marble:[255,255,255], concrete:[200,200,196], leather:[120,72,46], fabric:[150,165,190], glitter:[255,255,255], frost:[255,255,255], velvet:[255,255,255] };
const baseCache = {};
function baseTexture(name){
  if (baseCache[name]) return baseCache[name];
  const c = document.createElement('canvas'); c.width = c.height = TS;
  const ctx = c.getContext('2d'), im = ctx.createImageData(TS, TS), f = PATTERNS[name];
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++){
    const g = Math.round(255 * clamp01(f(x/TS, y/TS))), i = (y*TS + x)*4;
    im.data[i] = im.data[i+1] = im.data[i+2] = g; im.data[i+3] = 255;
  }
  ctx.putImageData(im, 0, 0);
  return baseCache[name] = c;
}
let customTexCanvas = null, lastMapTex = null, lastBumpTex = null;
// returns {map, bump} or null. strength 0..1 blends the colour pattern toward white.
const candyCache = {};
function candyCaneTextures(){                              // red / white diagonal stripes (colour map) + a soft round ridge (bump map); tiles seamlessly
  if (candyCache.m) return candyCache;
  const mk = fn => { const c = document.createElement('canvas'); c.width = c.height = TS; const x = c.getContext('2d'), im = x.createImageData(TS, TS);
    for (let j = 0; j < TS; j++) for (let i = 0; i < TS; i++){ const s = (((i + j) / TS * 4) % 1 + 1) % 1, o = (j * TS + i) * 4, v = fn(s); im.data[o] = v[0]; im.data[o + 1] = v[1]; im.data[o + 2] = v[2]; im.data[o + 3] = 255; }
    x.putImageData(im, 0, 0); return c; };
  const redAmt = s => { const e = .012, a = s < .5 ? Math.min(1, s / e, (.5 - s) / e) : 0; return Math.max(0, a); };
  candyCache.m = mk(s => { const r = redAmt(s); return [250 - (250 - 205) * r, 248 - (248 - 14) * r, 246 - (246 - 34) * r]; });
  candyCache.b = mk(s => { const r = redAmt(s), v = 255 * (.82 + .18 * (1 - r)); return [v, v, v]; });
  return candyCache;
}
function makeTextures(name, own, strength, tilePx){
  [lastMapTex, lastBumpTex].forEach(t => t && t.dispose()); lastMapTex = lastBumpTex = null;
  if (name === 'candycane'){
    const C = candyCaneTextures(), setup = (cv, srgb) => { const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1 / tilePx, 1 / tilePx);
      t.anisotropy = renderer.capabilities.getMaxAnisotropy(); if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
    lastMapTex = setup(C.m, true); lastBumpTex = setup(C.b, false); return {map: lastMapTex, bump: lastBumpTex};
  }
  let src;
  if (name === 'custom'){ if (!customTexCanvas) return null; src = customTexCanvas; }
  else if (PATTERNS[name]) src = baseTexture(name);
  else return null;
  const m = document.createElement('canvas'); m.width = m.height = TS;
  const ctx = m.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, TS, TS);
  ctx.globalAlpha = strength; ctx.drawImage(src, 0, 0); ctx.globalAlpha = 1;
  if (own && TINTS[name]){ ctx.globalCompositeOperation = 'multiply'; const t = TINTS[name];
    ctx.globalAlpha = strength; ctx.fillStyle = `rgb(${t[0]},${t[1]},${t[2]})`; ctx.fillRect(0, 0, TS, TS); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; }
  const setup = (cv, srgb) => { const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1/tilePx, 1/tilePx);
    t.anisotropy = renderer.capabilities.getMaxAnisotropy(); if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
  lastMapTex = setup(m, true);
  lastBumpTex = setup(src, false);
  return {map: lastMapTex, bump: lastBumpTex};
}

/* ---------- build the 3D model ---------- */
const MATS = {
  plastic:{metalness:0, roughness:.35, clearcoat:.8, clearcoatRoughness:.15},
  metal:{metalness:1, roughness:.28, clearcoat:0, clearcoatRoughness:0},
  shiny:{metalness:1, roughness:.08, clearcoat:1, clearcoatRoughness:.02, env:1.4, white:.82},
  chrome:{metalness:1, roughness:.01, clearcoat:1, clearcoatRoughness:0, env:1.6, white:.95},
  matte:{metalness:0, roughness:.9, clearcoat:0, clearcoatRoughness:0},
  gold:{metalness:1, roughness:.2, clearcoat:0, clearcoatRoughness:0, tint:[255,196,72]},
  // Christmas
  glitterGold:{metalness:1, roughness:.32, clearcoat:.4, clearcoatRoughness:.1, tint:[255,196,72], env:1.6},
  glitterSilver:{metalness:1, roughness:.32, clearcoat:.4, clearcoatRoughness:.1, tint:[222,228,240], env:1.6},
  glitterRed:{metalness:.9, roughness:.32, clearcoat:.4, clearcoatRoughness:.1, tint:[215,18,40], env:1.6},
  ice:{metalness:0, roughness:.5, clearcoat:1, clearcoatRoughness:.3, tint:[190,222,255], white:.45, env:1.3},
  velvetRed:{metalness:0, roughness:1, clearcoat:0, clearcoatRoughness:0, tint:[105,3,20], sheen:[190,50,70]},
  velvetGreen:{metalness:0, roughness:1, clearcoat:0, clearcoatRoughness:0, tint:[3,62,34], sheen:[60,150,105]},
  candy:{metalness:0, roughness:.1, clearcoat:1, clearcoatRoughness:.03, tint:[170,6,26], env:.85},
  candyCane:{metalness:0, roughness:.1, clearcoat:1, clearcoatRoughness:.03, env:.9, white:1},
};
function addSheen(m, d){                                   // velvet: a soft glowing rim
  if (!d.sheen) return; m.sheen = 1; m.sheenRoughness = .45; m.sheenColor = new THREE.Color().setRGB(d.sheen[0] / 255, d.sheen[1] / 255, d.sheen[2] / 255, THREE.SRGBColorSpace);
}

function flattenCaps(g){                         // the flat front / back faces keep their true normal: smoothing them into the bevel made long wedge-shaped streaks
  const p = g.attributes.position, n = g.attributes.normal; if (!p || !n || g.index) return g;
  for (let i = 0; i + 2 < p.count; i += 3){
    const ax = p.getX(i), ay = p.getY(i), bx = p.getX(i + 1), by = p.getY(i + 1), cx = p.getX(i + 2), cy = p.getY(i + 2);
    const az = p.getZ(i), bz = p.getZ(i + 1), cz = p.getZ(i + 2);
    if (Math.abs(az - bz) > 1e-4 || Math.abs(az - cz) > 1e-4) continue;          // not lying flat
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); if (!nz) continue;
    const s = nz > 0 ? 1 : -1; for (let k = 0; k < 3; k++) n.setXYZ(i + k, 0, 0, s);
  }
  n.needsUpdate = true; return g;
}
function build(obj){
  if (obj && obj.preset){ buildPreset(obj); return; }
  if (!obj || !obj.img) return;
  const currentImg = obj.img;
  const t0 = performance.now();
  if (!obj.bg) obj.bg = {rmbg: $('rmbg').checked, tol: +$('tol').value, invert: $('invert').checked};   // older projects: what the panel showed
  const P = {
    res:+$('res').value, depth:+$('depth').value, bevel:+$('bevel').value, smooth:+$('smooth').value,
    specks:+$('specks').value, k:+$('k').value, step:+$('step').value, tol:obj.bg.tol,
    rmbg:obj.bg.rmbg, invert:obj.bg.invert, cmode:$('cmode').value, mat:$('mat').value,
    custom:$('custom').value,
    tex:$('tex').value, texScale:+$('texScale').value, texStr:+$('texStr').value/100, texOwn:$('texOwn').checked,
  };
  const img = rasterize(currentImg, P.res);
  const {w, h} = img;
  const fg = foregroundMask(img, P.rmbg, P.tol, P.invert);
  const single = P.cmode === 'custom';
  const q = single ? {labels: fg.map(v => v ? 0 : 255), colors: [[0,0,0]]} : quantize(img, fg, P.k);
  if (!q.colors.length){ setStatus('Nothing found — try raising background tolerance or toggling Invert.'); return; }

  const maxDim = Math.max(w, h);
  const depthPx = P.depth / 100 * maxDim;
  const bevelPx = Math.min(P.bevel / 100 * maxDim, depthPx / 2.2);
  const stepPx = P.step / 100 * maxDim;
  const W = w + 2, H = h + 2;
  const matDef = MATS[P.mat];
  const inner = new THREE.Group();
  let tris = 0;
  const tex = makeTextures(P.tex, P.texOwn, P.texStr, Math.max(4, P.texScale / 100 * maxDim * (P.tex === 'candycane' ? 13 : 1)));   // candy cane: the stripes run across the whole logo (about 6 stripes at the default scale), not on every thin piece

  // order layers dark -> light so relief goes up with brightness
  const order = q.colors.map((c, i) => i).sort((a, b) => {
    const L = c => 0.3*c[0] + 0.59*c[1] + 0.11*c[2];
    return L(q.colors[a]) - L(q.colors[b]);
  });
  order.forEach((ci, rank) => {
    const f = new Float32Array(W*H);
    let any = false;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (q.labels[y*w+x] === ci){ f[(y+1)*W + x+1] = 1; any = true; }
    if (!any) return;
    boxBlur(f, W, H, 1 + P.smooth);
    let loops = traceLoops(f, W, H).map(l => simplifyLoop(smoothLoop(l, 3 + P.smooth * 2), 0.08 + P.smooth * 0.04));
    const shapes = loopsToShapes(loops, P.specks);
    if (!shapes.length) return;
    const d = depthPx + rank * stepPx;
    // one extrusion per shape so thin shapes get a proportionally smaller bevel (no self-intersections)
    const parts = shapes.map(s => {
      const bp = Math.min(bevelPx, s.thick * 0.8, s.thick * 1.4 / s.miter);
      const g = new THREE.ExtrudeGeometry([s], {
        depth: d, bevelEnabled: bp > 0.05, bevelThickness: bp, bevelSize: bp,
        bevelOffset: -bp, bevelSegments: 10, curveSegments: 8,
      });
      return flattenCaps(toCreasedNormals(g, 0.75));   // smooth shading across bevel & curves, hard edge only at real corners
    });
    const geo = parts.length === 1 ? parts[0] : mergeGeometries(parts);
    tris += geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3;
    const col = single ? new THREE.Color(P.custom) : new THREE.Color().setRGB(...q.colors[ci].map(v => v/255), THREE.SRGBColorSpace);
    const rawCol = col.clone();
    if (matDef.tint && !single) col.lerp(new THREE.Color().setRGB(...matDef.tint.map(v=>v/255), THREE.SRGBColorSpace), 0.85);
    if (matDef.tint && single) col.lerp(new THREE.Color().setRGB(...matDef.tint.map(v=>v/255), THREE.SRGBColorSpace), 0.85);
    if (matDef.white) col.lerp(new THREE.Color(0xffffff), matDef.white);
    const m = new THREE.MeshPhysicalMaterial({color: col, envMap: scene.environment, metalness: matDef.metalness, roughness: matDef.roughness,
      clearcoat: matDef.clearcoat, clearcoatRoughness: matDef.clearcoatRoughness, envMapIntensity: matDef.env || 1});
    addSheen(m, matDef);
    m.userData.envBase = matDef.env || 1; m.userData.raw = rawCol; m.userData.single = single; m.userData.key = P.mat;
    m.envMapIntensity = m.userData.envBase * (+$('envI').value);
    if (tex){
      m.map = tex.map; m.bumpMap = tex.bump; m.bumpScale = P.texStr * 4;
      if (P.texOwn) m.color.set(0xffffff);
    }
    const mesh = new THREE.Mesh(geo, m);
    mesh.name = 'layer' + rank;
    inner.add(mesh);
  });
  if (!inner.children.length){ setStatus('Nothing found — try raising background tolerance or toggling Invert.'); return; }

  const box = new THREE.Box3().setFromObject(inner);
  inner.position.sub(box.getCenter(new THREE.Vector3()));
  const holder = new THREE.Group(); holder.add(inner);
  holder.scale.setScalar(4 / maxDim);
  holder.name = 'Logo3D'; holder.userData.base = 4 / maxDim;
  const old = obj.model;
  dropModel(old);
  if (old) old.traverse(o => { if (o.isMesh){ o.geometry.dispose(); o.material.dispose(); } });
  obj.model = holder; holder.userData.owner = obj;
  holder.userData.box = new THREE.Box3().setFromObject(holder); holder.userData.box.min.divideScalar(holder.userData.base); holder.userData.box.max.divideScalar(holder.userData.base);
  holder.traverse(o => { if (o.isMesh) o.material.envMapIntensity = o.material.userData.envBase * (+$('envI').value); });
  setStatus(`${inner.children.length} colour layer(s) · ${Math.round(tris).toLocaleString()} triangles · ${Math.round(performance.now()-t0)} ms`);
}

/* ---------- input handling ---------- */
const isAud = f => f && (f.type.startsWith('audio/') || /\.(wav|mp3|m4a|aac|ogg|flac|aif|aiff)$/i.test(f.name));
['dragenter', 'dragover', 'dragleave'].forEach(ev => document.addEventListener(ev, e => e.preventDefault()));
document.addEventListener('drop', async e => {
  e.preventDefault();
  const fs = [...e.dataTransfer.files], a = fs.find(isAud); if (a) setAudio(a);
  const rest = fs.filter(f => !isAud(f));
  if (document.body.dataset.screen === 'editor' && rest.length && e.target.closest && e.target.closest('#shapeSrc') && selectedObj() && isImageFile(rest[0])){   // dropped on the picture in the side panel: swap the shape, keep the settings
    await replaceObjectImage(selectedObj(), rest[0]); return;
  }
  if (document.body.dataset.screen !== 'editor'){ addMedia(rest); return; }
  for (const f of rest) await (f.type === 'image/svg+xml' ? addObject(f) : addMedia([f]));
});
/* copy / paste a tile on the timeline (picture, text, 3D logo or photo / video clip): the copy lands right after the original */
let tileClip = null;
const LAYER_COPY = ['ox', 'oy', 'size', 'op', 'free', 'front', 'blend', 'blur', 'tex', 'noBlink', 'shotsOn', 'row'];
document.addEventListener('copy', e => {
  if (document.body.dataset.screen !== 'editor' || isTyping(e.target) || String(getSelection())) return;
  if (selKind === 'text' && sel) tileClip = {kind: 'layer', L: sel};
  else if (selKind === 'object' && selObj && objects.find(o => o.id === selObj)) tileClip = {kind: 'object', o: objects.find(o => o.id === selObj)};
  else if (selKind === 'clip' && clips[selClip]) tileClip = {kind: 'clip', c: clips[selClip]};
  else return;
  e.preventDefault(); e.clipboardData.setData('text/plain', 'tile'); setStatus('Copied - press ⌘V / Ctrl+V to paste it right after.');
});
async function pasteTile(){
  const T = tlTotal(), cp = tileClip; if (!cp) return false;
  if (cp.kind === 'layer'){
    const L = cp.L; if (!layers.includes(L)) return false;
    const from0 = L.tFrom || 0, len = (L.tTo != null ? L.tTo : T) - from0, from = L.tTo != null && L.tTo < T - .2 ? L.tTo : Math.min(tlNow || 0, Math.max(0, T - .5)), d = from - from0;
    const props = {}; for (const k of LAYER_COPY) props[k] = L[k] ? (typeof L[k] === 'object' ? JSON.parse(JSON.stringify(L[k])) : L[k]) : L[k];
    props.shots = (L.shots || []).map(s => ({...s, t: s.t + d})); props.tFrom = from; props.tTo = Math.min(T, from + len);
    const n = await addLayer(L.url, L.name, props); if (n){ saveLayers(); renderTimeline(); tlSeek(from + .05); setStatus('Pasted a copy.'); } return true;
  }
  if (cp.kind === 'object'){
    const o = cp.o; if (!objects.includes(o)) return false; const len = o.to - o.from;
    let from = o.to, to = Math.min(T, o.to + len), lane = o.lane || 0; if (to - from < .3){ from = o.from; to = o.to; lane = Math.max(0, ...objects.map(x => x.lane || 0)) + 1; }
    const n = {...JSON.parse(JSON.stringify({name: o.name, src: o.src, preset: o.preset, size: o.size, px: o.px, py: o.py, bg: o.bg, back: o.back, shotsOn: o.shotsOn, shots: o.shots || [], holds: o.holds || [], tex: o.tex, bassAmt: o.bassAmt, turn: o.turn})), id: uid(), img: o.img, model: null, from, to, lane};
    objects.push(n); objReg.set(n.id, n); selObj = n.id; selKind = 'object'; build(n); saveObjects(); renderTimeline(); tlSeek(from + .05); syncShape(); setStatus('Pasted a copy.'); return true;
  }
  if (cp.kind === 'clip'){
    const i = clips.indexOf(cp.c); if (i < 0) return false;
    clips.splice(i + 1, 0, {...cp.c, fit: cp.c.fit ? {...cp.c.fit} : undefined, tail: undefined}); selClip = i + 1; selKind = 'clip'; saveClips(); renderTimeline(); syncScene(tlNow || 0); setStatus('Pasted a copy right after it.'); return true;
  }
  return false;
}
document.addEventListener('paste', e => {
  if (document.body.dataset.screen === 'editor' && tileClip && !isTyping(e.target) && ![...e.clipboardData.items].some(i => i.type.startsWith('image/'))){ e.preventDefault(); pasteTile(); return; }
  const it = [...e.clipboardData.items].find(i => i.type.startsWith('image/')); if (!it) return;
  const f = it.getAsFile(); if (document.body.dataset.screen === 'editor') addObject(f); else addMedia([f]);
});

/* ---------- controls ---------- */
function applyLighting(rebuildEnv){
  if (rebuildEnv === true){ if (vid && vid.reflect) updateVideoEnv(); else refreshEnv(); }
  key.intensity = +$('keyI').value; key.color.set($('keyC').value);
  rim.color.set($('rimC').value); rim.intensity = +$('rimI').value;
  const a = +$('keyA').value * Math.PI / 180;
  key.position.set(Math.sin(a) * 7, +$('keyH').value, Math.cos(a) * 7);
  objects.forEach(k => k.model && k.model.traverse(o => { if (o.isMesh) o.material.envMapIntensity = (o.material.userData.envBase || 1) * (+$('envI').value); }));
}
const lightFmt = {envI:v=>(+v).toFixed(1)+'×', keyI:v=>(+v).toFixed(1), keyA:v=>v+'°', keyH:v=>v};
['envI','keyI','keyA','keyH'].forEach(id => { const el = $(id), out = el.parentElement.querySelector('output');
  el.addEventListener('input', () => { out.textContent = lightFmt[id](el.value); applyLighting(id !== 'envI'); }); out.textContent = lightFmt[id](el.value); });
$('keyC').addEventListener('input', () => applyLighting(true));
$('env').addEventListener('input', () => setEnv($('env').value));
$('envTint').addEventListener('input', e => { e.target.parentElement.querySelector('output').textContent = e.target.value; refreshEnv(); });
$('envTint').dispatchEvent(new Event('input'));
$('bgc').addEventListener('input', refreshEnv);
applyLighting();
// shiny / chrome finishes get the chrome-studio look automatically
$('mat').addEventListener('input', () => {
  const v = $('mat').value;
  if (v === 'shiny' || v === 'chrome'){
    $('env').value = 'strips'; setEnv('strips');
    if (+$('bevel').value < 3){ $('bevel').value = 3; $('bevel').dispatchEvent(new Event('input')); }
  }
});
$('animPause').addEventListener('input', e => e.target.parentElement.querySelector('output').textContent = (+e.target.value).toFixed(1) + ' s');
$('animPause').dispatchEvent(new Event('input'));
$('animSpeed').addEventListener('input', e => e.target.parentElement.querySelector('output').textContent = (+e.target.value).toFixed(1) + '×');
$('animSpeed').dispatchEvent(new Event('input'));
const sliders = ['depth','bevel','smooth','res','specks','k','step','tol','texScale','texStr'];
const pc = id => v => Math.round((v - $(id).min) / ($(id).max - $(id).min) * 100);   // the shape panel shows 0 – 100
const fmt = {texScale:pc('texScale'), texStr:pc('texStr'), depth:pc('depth'), bevel:pc('bevel'), smooth:pc('smooth'), res:pc('res'), specks:v=>v, k:v=>v, step:v=>v+'%', tol:pc('tol')};
let timer;
$('logoBack').addEventListener('change', () => { const cur = selectedObj(); if (!cur) return; cur.back = $('logoBack').checked; syncScene(tlNow || 0); saveObjects(); renderObjects(); });
function storeBg(){ const cur = selectedObj(); if (cur && !cur.preset) cur.bg = {rmbg: $('rmbg').checked, tol: +$('tol').value, invert: $('invert').checked}; }
['rmbg', 'invert', 'tol'].forEach(id => $(id).addEventListener('input', storeBg));
const rebuild = () => { clearTimeout(timer); timer = setTimeout(() => objects.forEach(build), 120); };
sliders.forEach(id => {
  const el = $(id), out = el.parentElement.querySelector('output');
  const upd = () => out.textContent = fmt[id](el.value);
  upd(); el.addEventListener('input', () => { upd(); rebuild(); });
});
['rmbg','invert','mat','custom','texOwn'].forEach(id => $(id).addEventListener('input', rebuild));
$('tex').addEventListener('input', () => {
  const v = $('tex').value;
  $('texOpts').style.display = v === 'none' ? 'none' : '';
  $('texUpRow').style.display = v === 'custom' ? '' : 'none';
  if (v === 'custom' && !customTexCanvas) $('texFile').click(); else rebuild();
});
$('texUp').onclick = () => $('texFile').click();
$('texFile').onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  const url = URL.createObjectURL(f), im = new Image();
  im.onload = () => { const c = document.createElement('canvas'); c.width = c.height = TS;
    c.getContext('2d').drawImage(im, 0, 0, TS, TS); customTexCanvas = c; URL.revokeObjectURL(url);
    lsSet(LS + '.tex', c.toDataURL('image/png')); rebuild(); };
  im.src = url;
};
$('cmode').addEventListener('input', () => {
  const c = $('cmode').value === 'custom';
  $('custRow').style.display = c ? '' : 'none';
  $('kRow').style.display = $('stepRow').style.display = c ? 'none' : '';
  rebuild();
});
$('bgc').addEventListener('input', e => { view.style.background = e.target.value; });
view.style.background = $('bgc').value;
renderer.setClearColor(0x000000, 0);

/* ---------- export ---------- */
function browserDownload(blob, name){
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
// With the local server running, an export is written straight into the exports folder on this computer (no download step);
// without it, the browser's normal download is used.
function download(blob, name){
  browserDownload(blob, name);                       // the copy you look for: in Downloads
  if (exportsOn) saveExport(blob, name).catch(() => setStatus('Downloaded. Could not keep a second copy in the exports folder.'));
}
async function saveExport(blob, name){
  const r = await fetch('/api/export', {method: 'PUT', headers: {'X-Filename': encodeURIComponent(name), 'Content-Type': blob.type || 'application/octet-stream'}, body: blob});
  if (!r.ok) throw new Error('export save failed');
  const j = await r.json();
  setTimeout(() => setStatus(`${$('status').textContent.replace(/ — saved to .*$/, '')} — in your Downloads, plus a copy at ${j.path}`), 60);   // after the exporter's own message
}
function needModel(){ if (!model){ setStatus('Move the playhead onto a 3D object first.'); return false; } return true; }
function needClips(){ if (!clips.length && !emptyLen){ setStatus('Add an image or a video first.'); return false; } return true; }
$('eGlb').onclick = () => { if (!needModel()) return;
  model.updateMatrixWorld(true);
  new GLTFExporter().parse(model, buf => download(new Blob([buf], {type:'model/gltf-binary'}), 'logo-3d.glb'), e => setStatus('GLB export failed'), {binary:true}); };
$('eStl').onclick = () => { if (!needModel()) return;
  model.updateMatrixWorld(true);
  const r = new STLExporter().parse(model, {binary:true});
  download(new Blob([r], {type:'model/stl'}), 'logo-3d.stl'); };
$('ePng').onclick = () => { if (!needClips()) return;
  renderer.render(scene, camera);
  const src = renderer.domElement, c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d'); paintBg(ctx, c.width, c.height); paintOverlay(ctx, c.width, c.height); ctx.drawImage(src, 0, 0); paintOverlay(ctx, c.width, c.height, true); paintNoise(ctx, c.width, c.height, 1);
  c.toBlob(b => download(b, 'logo-3d.png')); };
$('eVid').onclick = () => new Promise(resolve => {
  if (!needClips() || rec) return resolve();
  if (!window.MediaRecorder){ setStatus('Video recording is not supported in this browser.'); return resolve(); }
  const src = renderer.domElement, c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d', {alpha:true});
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m));
  const cstream = c.captureStream(30);
  if (aud){ try { audGraph().stream.getAudioTracks().forEach(t => cstream.addTrack(t)); } catch (e) {} }
  const mr = new MediaRecorder(cstream, {mimeType: mime, videoBitsPerSecond: 16e6}), chunks = [];
  mr.ondataavailable = e => e.data.size && chunks.push(e.data);
  mr.onstop = () => { audSync(false); rec = null; tlSeek(0); $('eVid').disabled = false; download(new Blob(chunks, {type:'video/webm'}), 'logo-3d.webm'); setStatus('Video saved.'); resolve(); };
  tlStop(); rec = {c, ctx, t0: performance.now()}; $('eVid').disabled = true;
  mr.start(); audSync(true, 0);
  setStatus(`Recording ${tlTotal().toFixed(1)} s…`); setTimeout(() => mr.stop(), tlTotal() * 1000);
});

/* ---------- text / SVG overlay layers ---------- */
const ovlBox = document.createElement('div');
ovlBox.style.cssText = 'position:absolute;z-index:3;pointer-events:none;display:none;border:1px dashed rgba(255,255,255,.8);box-shadow:0 0 0 1px rgba(0,0,0,.35)';
['nw','ne','sw','se'].forEach(k => {
  const h = document.createElement('div');
  h.style.cssText = 'position:absolute;width:12px;height:12px;background:#fff;border:2px solid #7c9cff;border-radius:3px;box-sizing:border-box;' +
    (k[0] === 'n' ? 'top:-7px;' : 'bottom:-7px;') + (k[1] === 'w' ? 'left:-7px;' : 'right:-7px;');
  ovlBox.appendChild(h);
});
view.appendChild(ovlBox);
const ovlGuide = document.createElement('div');       // shows when a dragged layer snaps to the vertical centre
ovlGuide.style.cssText = 'position:absolute;z-index:4;left:0;right:0;top:50%;height:0;border-top:1px dashed #7c9cff;pointer-events:none;display:none';
view.appendChild(ovlGuide);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const framePt = e => { const b = view.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
let ovlHover = null, ovlDrag = null, ovlResize = null, layerSeq = 0, pendingText = null;
const HANDLE = 12;
const readDataURL = f => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.onerror = () => r(null); fr.readAsDataURL(f); });

function saveLayers(){
  const ok = lsSet(LS + '.layers', JSON.stringify(layers.map(L => ({url: L.url, name: L.name, txt: L.txt, bass: L.bass, bassAmt: L.bassAmt, bo: L.bo, blinkBpm: L.blinkBpm, noTex: L.noTex || undefined, bassOnly: L.bassOnly, ox: L.ox, oy: L.oy, size: L.size, op: L.op, free: L.free, front: L.front, blend: L.blend, blur: L.blur, tex: L.tex, noBlink: L.noBlink, shotsOn: L.shotsOn, shots: L.shots, tFrom: L.tFrom, tTo: L.tTo, row: L.row}))));
  if (!ok) setStatus('Layers are too large to save in the browser — they will not persist after reload.');
  histPush();
  return ok;
}
let saveT2; const saveLayersSoon = () => { clearTimeout(saveT2); saveT2 = setTimeout(saveLayers, 300); };

function svgSize(url, nw, nh){      // prefer the SVG's own viewBox / size for a correct aspect ratio
  if (!url.startsWith('data:image/svg+xml')) return [nw, nh];
  try {
    const txt = url.includes(';base64,') ? atob(url.split(',')[1]) : decodeURIComponent(url.split(',')[1]);
    const d = new DOMParser().parseFromString(txt, 'image/svg+xml').documentElement;
    const vb = (d.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) return [vb[2], vb[3]];
    const w = parseFloat(d.getAttribute('width')), h = parseFloat(d.getAttribute('height'));
    if (w > 0 && h > 0) return [w, h];
  } catch (e) {}
  return [nw, nh];
}
function buildMask(L){              // coarse alpha mask so only the drawn parts (not empty SVG area) grab the mouse
  const mw = 160, mh = Math.max(8, Math.min(400, Math.round(mw * L.nh / L.nw)));
  const c = document.createElement('canvas'); c.width = mw; c.height = mh;
  const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(L.img, 0, 0, mw, mh);
  L.mask = {w: mw, h: mh, d: x.getImageData(0, 0, mw, mh).data};
}
function resetLayerPos(L, save = true){     // centred horizontally, snug against the top edge
  const W = view.clientWidth || 1, H = view.clientHeight || 1, w = Math.min(W, H) * L.size / 100, h = w * L.nh / L.nw;
  L.ox = .5; L.oy = Math.min(.5, (h / 2) / H);
  layoutLayer(L); refreshBox(); if (save) saveLayers();
}
function addLayer(url, name, props){
  return new Promise(res => {
    const img = new Image();
    img.style.cssText = 'position:absolute;z-index:1;pointer-events:none;user-select:none;-webkit-user-drag:none';
    img.onload = () => {
      const [nw, nh] = svgSize(url, img.naturalWidth, img.naturalHeight);
      const L = {id: ++layerSeq, el: img, img, nw: nw || 300, nh: nh || 150, url, name: name || 'layer', ox: .5, oy: .5, size: 100, op: 100, noBlink: false, tFrom: 0, tTo: null, mask: null};
      buildMask(L);
      layers.push(L); view.insertBefore(img, ovlBox);
      if (props) Object.assign(L, props);
      else if (layers.length === 1) resetLayerPos(L, false);       // first one: along the top edge
      else { L.size = 60; L.oy = Math.min(.9, .3 + .13 * (layers.length - 2)); }   // later ones: smaller, staggered down the frame
      layoutLayer(L); select(L); res(L);
    };
    img.onerror = () => { setStatus('Could not read that file.'); res(null); };
    img.src = url;
  });
}
function removeLayer(L){
  L.el.remove(); if (L.tcv) L.tcv.remove(); layers = layers.filter(l => l !== L);
  if (sel === L) sel = null;
  if (ovlHover === L) ovlHover = null;
  select(sel || layers[layers.length - 1] || null); saveLayers();
}
function moveLayer(L, dir){         // dir +1 = towards the top of the stack
  const i = layers.indexOf(L), j = i + dir; if (j < 0 || j >= layers.length) return;
  [layers[i], layers[j]] = [layers[j], layers[i]];
  layers.forEach(l => { view.insertBefore(l.el, ovlBox); if (l.tcv) view.insertBefore(l.tcv, ovlBox); }); renderList(); saveLayers();
}
function syncSliders(){
  ctxSync();
  $('ovlOpts').style.display = sel ? '' : 'none';
  if (!sel) return;
  $('ovlSize').value = sel.size; $('ovlOp').value = sel.op;
  $('ovlSize').parentElement.querySelector('output').textContent = Math.round(sel.size) + '%';
  $('ovlOp').parentElement.querySelector('output').textContent = Math.round(sel.op) + '%';
}
function select(L){
  if (L) selKind = 'text';
  sel = L; syncSliders(); renderList(); refreshBox();
}
function renderList(){
  const box = $('ovlList'); box.textContent = '';
  [...layers].reverse().forEach(L => {                 // top-most layer first
    const row = document.createElement('div'); row.className = 'lay' + (L === sel ? ' on' : '');
    const name = document.createElement('span'); name.textContent = L.name; row.appendChild(name);
    const mk = (t, title, fn) => { const b = document.createElement('button'); b.textContent = t; b.title = title;
      b.onclick = e => { e.stopPropagation(); fn(); }; row.appendChild(b); };
    const bb = document.createElement('button'); bb.textContent = '✦';       // blink on / off for just this text
    bb.title = L.noBlink ? 'This text does not blink — click to make it blink' : 'This text blinks — click to stop it blinking';
    bb.style.opacity = L.noBlink ? '.35' : '1'; bb.style.color = L.noBlink ? '' : '#ffd27a';
    bb.onclick = e => { e.stopPropagation(); L.noBlink = !L.noBlink; layoutLayer(L); renderList(); saveLayers(); };
    row.appendChild(bb);
    mk('▲', 'Bring forward', () => moveLayer(L, 1)); mk('▼', 'Send backward', () => moveLayer(L, -1)); mk('✕', 'Remove', () => removeLayer(L));
    row.onclick = () => select(L);
    box.appendChild(row);
  });
  $('ovlClear').style.display = layers.length ? '' : 'none';
  $('ovlHelp').style.display = layers.length ? '' : 'none';
  $('ovlBlinkWrap').style.display = layers.length ? '' : 'none';
  renderTracks();
}
const multiBoxes = [];
function refreshMultiBoxes(){
  const ms = tlMulti.size > 1 ? [...tlMulti].filter(L => L !== sel && layers.includes(L)) : [];
  while (multiBoxes.length < ms.length){ const d = document.createElement('div'); d.style.cssText = ovlBox.style.cssText; d.style.display = 'block'; view.appendChild(d); multiBoxes.push(d); }
  multiBoxes.forEach((d, i) => { const L = ms[i]; if (!L){ d.style.display = 'none'; return; } const r = rectOf(L, view.clientWidth, view.clientHeight); d.style.display = 'block'; d.style.left = r.x + 'px'; d.style.top = r.y + 'px'; d.style.width = r.w + 'px'; d.style.height = r.h + 'px'; });
}
function refreshBox(){
  refreshMultiBoxes();
  const T = (ovlDrag && ovlDrag.L) || (ovlResize && ovlResize.L) || sel || ovlHover;
  if (!T){ ovlBox.style.display = 'none'; return; }
  const r = rectOf(T, view.clientWidth, view.clientHeight), b = ovlBox.style;
  b.display = 'block'; b.left = r.x + 'px'; b.top = r.y + 'px'; b.width = r.w + 'px'; b.height = r.h + 'px';
}
// ---- typed text: a layer made from words you type (Helvetica bold, centred). {small} = smaller words, an empty line = a gap ----
const TXT_FONT = '700 200px Helvetica, "Helvetica Neue", Arial, sans-serif';
function textToUrl(txt, color){
  const F = 200, SM = .56, LH = .93, c = document.createElement('canvas'), g = c.getContext('2d');
  const parse = line => { const parts = []; line.replace(/\{([^}]*)\}|([^{}]+)/g, (m, a, b) => { if (a !== undefined) parts.push({t: a, sm: true}); else parts.push({t: b, sm: false}); return ''; }); return parts; };
  const lines = String(txt || ' ').split('\n').map(parse);
  const meas = (t, sm) => { g.font = TXT_FONT.replace('200px', (sm ? F * SM : F) + 'px'); if ('letterSpacing' in g) g.letterSpacing = (-0.025 * (sm ? F * SM : F)) + 'px'; return g.measureText(t).width; };
  const info = lines.map(ps => { const w = ps.reduce((a, p) => a + meas(p.t, p.sm), 0); const onlySmall = ps.length > 0 && ps.every(p => p.sm || !p.t.trim()); const empty = !ps.some(p => p.t.trim()); return {ps, w, h: empty ? F * .45 : onlySmall ? F * SM * 1.1 + F * .28 : F * LH, onlySmall}; });
  const W = Math.max(40, Math.ceil(Math.max(...info.map(i => i.w)) + 8)), H = Math.ceil(info.reduce((a, i) => a + i.h, 0) + F * .1);
  c.width = W; c.height = H; g.textBaseline = 'alphabetic'; g.fillStyle = color || '#000';
  let y = F * .02;
  for (const i of info){
    let x = (W - i.w) / 2; const base = y + (i.onlySmall ? F * SM * .82 : F * .77);
    for (const p of i.ps){ g.font = TXT_FONT.replace('200px', (p.sm ? F * SM : F) + 'px'); if ('letterSpacing' in g) g.letterSpacing = (-0.025 * (p.sm ? F * SM : F)) + 'px'; g.fillText(p.t, x, base); x += g.measureText(p.t).width; }
    y += i.h;
  }
  return c.toDataURL('image/png');
}
async function setLayerText(L, txt){
  const url = textToUrl(txt); L.txt = txt;
  await new Promise(res => {
    const img = new Image(); img.style.cssText = L.el.style.cssText; img.draggable = false;
    img.onload = () => {
      const oldW = L.nw || 1, [nw, nh] = svgSize(url, img.naturalWidth, img.naturalHeight);
      L.el.replaceWith(img); L.texSrc = null; L.texDirty = true; L.el = img; L.img = img; L.url = url; L.nw = nw || 300; L.nh = nh || 150;
      L.size = L.size * L.nw / oldW;                                      // the letters keep their size when words are added or removed
      buildMask(L); layoutLayer(L); refreshBox(); res();
    };
    img.src = url;
  });
}
async function addTypedText(txt, at){
  const L = await addLayer(textToUrl(txt), 'Text', {ox: .5, oy: .5, size: 60, op: 100, free: false, noBlink: true, txt, tFrom: at || 0, tTo: null});
  if (L){ layoutLayer(L); select(L); saveLayers(); renderTracks(); showCtx('layer'); }
  return L;
}
async function replaceLayerImage(L, f){
  const url = await readDataURL(await shrinkImage(f)); if (!url) return;
  await new Promise(res => {
    const img = new Image(); img.style.cssText = L.el.style.cssText; img.draggable = false;
    img.onload = () => {
      const [nw, nh] = svgSize(url, img.naturalWidth, img.naturalHeight);
      L.el.replaceWith(img); L.texSrc = null; L.texDirty = true; L.el = img; L.img = img; L.url = url; L.name = f.name; L.nw = nw || 300; L.nh = nh || 150;
      buildMask(L); layoutLayer(L); res();
    };
    img.onerror = () => { setStatus('Could not read that file.'); res(); };
    img.src = url;
  });
  select(L); renderList(); renderTracks(); saveLayers(); setStatus(`Replaced with “${f.name}” — its time, place and size are kept.`);
}
async function addFiles(files){
  const list = [...files].filter(f => f.type.startsWith('image/'));
  if (!list.length){ if (files.length) setStatus('Please choose SVG or image files.'); return; }
  const pend = pendingText; pendingText = null;            // set by the timeline's "+ Text": which second the new text starts at
  let j = 0;
  for (const f of list){
    const small = await shrinkImage(f), url = await readDataURL(small); if (!url) continue;
    const prev = layers[layers.length - 1], L = await addLayer(url, f.name);
    if (L && small.type === 'image/jpeg'){ L.free = true; L.noBlink = true; layoutLayer(L); }
    if (pend && L){
      const T = tlTotal(), from = Math.min(pend.from + j * pend.len, Math.max(0, T - .5)), to = from + pend.len;
      L.tFrom = from; L.tTo = to >= T - 1e-6 ? null : to;
      if (prev){ L.size = prev.size; L.oy = prev.oy; L.ox = prev.ox ?? .5; }                                   // same look / place as the previous text...
      const hf = M => (M.size / 100) * (M.nh / M.nw) * (Math.min(view.clientWidth, view.clientHeight) / Math.max(1, view.clientHeight));   // text height as a fraction of the frame
      const clash = layers.filter(M => M !== L && (L.tTo == null || (M.tFrom || 0) < L.tTo) && (M.tTo == null || L.tFrom < M.tTo));
      if (clash.length) L.oy = Math.min(.95, Math.max(...clash.map(M => M.oy + hf(M) / 2)) + hf(L) / 2 + .015);   // ...but never on top of a text shown at the same moment
      layoutLayer(L); syncSliders();
      renderTracks(); tlSeek(from + .05); j++;                  // jump the preview to the new text so you see it right away
    }
  }
  saveLayers();
  setStatus(`${layers.length} layer(s) on the frame — included in PNG / GIF / video exports.`);
}
async function restoreLayers(){
  let arr = null; try { arr = JSON.parse(lsGet(LS + '.layers') || 'null'); } catch (e) {}
  if (!Array.isArray(arr)){                    // migrate the old single-overlay save
    const old = lsGet(LS + '.ovl'); arr = old ? [{url: old, name: 'text'}] : [];
    let pos = null; try { pos = JSON.parse(lsGet(LS + '.ovlpos') || 'null'); } catch (e) {}
    if (old && pos && isFinite(pos.ox) && isFinite(pos.oy)) Object.assign(arr[0], pos);
    lsDel(LS + '.ovl'); lsDel(LS + '.ovlpos');
  }
  for (const d of arr){
    if (!d || typeof d.url !== 'string') continue;
    const first = layers.length === 0 && !('ox' in d);
    const L = await addLayer(d.url, d.name, first ? null : {ox: isFinite(d.ox) ? d.ox : .5, oy: isFinite(d.oy) ? d.oy : .5,
      size: isFinite(d.size) ? d.size : 100, op: isFinite(d.op) ? d.op : 100, txt: typeof d.txt === 'string' ? d.txt : LOST_TXT[d.name], bass: d.bass === false ? false : undefined, bassAmt: isFinite(d.bassAmt) ? d.bassAmt : undefined, bo: d.bo && typeof d.bo === 'object' ? d.bo : undefined, blinkBpm: isFinite(d.blinkBpm) && d.blinkBpm > 0 ? d.blinkBpm : undefined, noTex: d.noTex ? true : undefined, bassOnly: Array.isArray(d.bassOnly) ? d.bassOnly.filter(isFinite) : undefined, noBlink: !!d.noBlink, shotsOn: !!d.shotsOn, shots: Array.isArray(d.shots) ? d.shots : undefined, free: d.free === undefined ? /\.(jpe?g|heic|heif)$/i.test(d.name || '') : !!d.free, front: !!d.front, blend: d.blend, blur: d.blur, tex: d.tex,
      tFrom: isFinite(d.tFrom) ? d.tFrom : 0, tTo: (d.tTo == null || !isFinite(d.tTo)) ? null : d.tTo, row: Number.isInteger(d.row) ? d.row : undefined});
    if (L) layoutLayer(L);
  }
  select(null);
}
$('ovlReset').onclick = () => { if (sel) resetLayerPos(sel, true); };
$('ovlUp').onclick = () => { pendingText = null; $('ovlFile').click(); };
$('ovlFile').addEventListener('cancel', () => { pendingText = null; });
$('ovlFile').onchange = e => { const f = [...e.target.files]; e.target.value = ''; addFiles(f); };
$('ovlClear').onclick = () => { layers.forEach(L => L.el.remove()); layers = []; sel = ovlHover = null; lsDel(LS + '.layers'); select(null); view.style.cursor = ''; };
$('ovlSize').addEventListener('input', e => { if (!sel) return; sel.size = +e.target.value; layoutLayer(sel); refreshBox(); syncSliders(); saveLayersSoon(); });
function updateBlinkInfo(){
  $('ovlBCount').parentElement.querySelector('output').textContent = $('ovlBCount').value + '×';
  $('ovlBRate').parentElement.querySelector('output').textContent = (+$('ovlBRate').value).toFixed(1) + '/s';
  const T = blinkTiming(), lead = T.motionS - T.w0, tail = T.w1 - T.cycleS;
  let txt = `Burst lasts ${T.D.toFixed(1)} s. `;
  if (lead > 0 && tail > 0) txt += `It starts ${lead.toFixed(1)} s before the spin ends and the last blinks come ${tail.toFixed(1)} s after the next spin starts.`;
  else txt += 'It only blinks during the pause — add blinks or lower the speed so it reaches into the spin.';
  $('ovlBInfo').textContent = txt;
}
['ovlBCount', 'ovlBRate', 'animSpeed', 'animPause'].forEach(id => $(id).addEventListener('input', updateBlinkInfo));
updateBlinkInfo();
$('ovlBlinkOn').addEventListener('input', () => layers.forEach(layoutLayer));   // back to full opacity when switched off
$('ovlOp').addEventListener('input', e => { if (!sel) return; sel.op = +e.target.value; layoutLayer(sel); syncSliders(); saveLayersSoon(); });

// --- mouse: click a layer to select, drag to move, drag a corner / scroll to resize; anywhere else the mouse orbits the 3D logo ---
function ovlHit(L, px, py){
  if (!L.mask) return false;
  const r = rectOf(L, view.clientWidth, view.clientHeight), u = (px - r.x) / r.w, v = (py - r.y) / r.h;
  if (u < 0 || u > 1 || v < 0 || v > 1) return false;
  const m = L.mask, cx = Math.min(m.w - 1, Math.floor(u * m.w)), cy = Math.min(m.h - 1, Math.floor(v * m.h));
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++){
    const x = cx + dx, y = cy + dy;
    if (x >= 0 && y >= 0 && x < m.w && y < m.h && m.d[(y * m.w + x) * 4 + 3] > 6) return true;
  }
  return false;
}
const px1 = document.createElement('canvas'); px1.width = px1.height = 1;
const px1c = px1.getContext('2d', {willReadFrequently: true});
function logoAt(x, y){                                  // is the 3D logo drawn at this point of the frame?
  const c = renderer.domElement; px1c.clearRect(0, 0, 1, 1);
  px1c.drawImage(c, Math.floor(x / view.clientWidth * c.width), Math.floor(y / view.clientHeight * c.height), 1, 1, 0, 0, 1, 1);
  return px1c.getImageData(0, 0, 1, 1).data[3] > 40;
}
const hitLayer = (x, y) => { for (let i = layers.length - 1; i >= 0; i--) if (visibleAt(layers[i], tlNow || 0) && layers[i].op > 2 && ovlHit(layers[i], x, y)) return layers[i]; return null; };
const handleAt = (x, y) => {
  if (!sel) return null;
  const r = rectOf(sel, view.clientWidth, view.clientHeight);
  for (const [cx, cy, k] of [[r.x, r.y, 'nw'], [r.x + r.w, r.y, 'ne'], [r.x, r.y + r.h, 'sw'], [r.x + r.w, r.y + r.h, 'se']])
    if (Math.abs(x - cx) <= HANDLE && Math.abs(y - cy) <= HANDLE) return k;
  return null;
};
const frontLayerAt = (x, y) => [...layers].reverse().find(L => L.front && L.op > 2 && visibleAt(L, tlNow || 0) && ovlHit(L, x, y)) || null;
const pickLayer = (x, y) => frontLayerAt(x, y) || (logoAt(x, y) ? null : hitLayer(x, y));
const curFor = k => (k === 'nw' || k === 'se') ? 'nwse-resize' : 'nesw-resize';
function setLayerSize(L, v){
  L.size = clamp(v, 5, 800); layoutLayer(L); refreshBox();
  if (L === sel) syncSliders();
  saveLayersSoon();
}
/* ---------- size frame around the 3D logo ---------- */
const logoFrame = document.createElement('div');
logoFrame.style.cssText = 'position:absolute;z-index:3;pointer-events:none;display:none;border:1px solid #fff;box-shadow:0 0 0 1px #0006';
const CORNERS = [['nw', 0, 0], ['ne', 1, 0], ['sw', 0, 1], ['se', 1, 1]];
CORNERS.forEach(([k]) => { const h = document.createElement('div');
  h.style.cssText = 'position:absolute;width:11px;height:11px;background:#fff;border-radius:2px;' + (k[0] === 'n' ? 'top:-6px;' : 'bottom:-6px;') + (k[1] === 'w' ? 'left:-6px' : 'right:-6px');
  logoFrame.appendChild(h); });
view.appendChild(logoFrame);
let logoSel = false, logoDrag = null, logoBox = null;
const corner = new THREE.Vector3(), moveX = new THREE.Vector3(), moveY = new THREE.Vector3();
const moveHint = document.createElement('div');
moveHint.style.cssText = 'position:absolute;z-index:3;pointer-events:none;display:none;white-space:nowrap;text-align:right;color:#fff;font:600 9px/1.5 -apple-system,Helvetica,Arial,sans-serif;letter-spacing:.04em;text-transform:uppercase;text-shadow:0 1px 4px #000c,0 0 2px #000';
moveHint.innerHTML = 'Shift + drag: move · ⌘ + drag: roll<br>Drag to rotate · corners resize';
view.appendChild(moveHint);
function updateLogoFrame(){
  if (!logoSel || !model || tlPlaying || rec || forcePhase !== null){ logoFrame.style.display = 'none'; moveHint.style.display = 'none'; logoBox = null; return; }
  const b = model.userData.box, W = view.clientWidth, H = view.clientHeight; camera.updateMatrixWorld(); model.updateMatrixWorld(true);
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]){
    corner.set(x, y, z).applyMatrix4(model.matrixWorld).project(camera);                 // includes the turn / tilt, so the frame hugs the logo as it really is drawn
    const px = (corner.x + 1) / 2 * W, py = (1 - corner.y) / 2 * H;
    x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  x0 = clamp(x0, 7, W - 7); x1 = clamp(x1, 7, W - 7); y0 = clamp(y0, 7, H - 7); y1 = clamp(y1, 7, H - 7);   // a big element keeps its corners on screen
  logoBox = {x: x0, y: y0, w: x1 - x0, h: y1 - y0, cx, cy};
  Object.assign(logoFrame.style, {display: 'block', left: x0 + 'px', top: y0 + 'px', width: logoBox.w + 'px', height: logoBox.h + 'px'});
  moveHint.style.display = 'block';                       // under the frame's right corner, kept inside the picture
  const hw = moveHint.offsetWidth, hh = moveHint.offsetHeight;
  moveHint.style.left = clamp(x1 - hw, 4, Math.max(4, W - hw - 4)) + 'px';
  moveHint.style.top = clamp(y1 + 10, 4, Math.max(4, H - hh - 4)) + 'px';
}
const logoHandle = (x, y) => logoBox && CORNERS.some(([, i, j]) => Math.abs(x - logoBox.x - i * logoBox.w) <= 16 && Math.abs(y - logoBox.y - j * logoBox.h) <= 16);
view.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  const [x, y] = framePt(e);
  if (e.shiftKey && model && !frontLayerAt(x, y) && (logoSel || logoAt(x, y))){                 // Shift + drag: move the 3D object
    e.preventDefault(); e.stopImmediatePropagation(); view.setPointerCapture(e.pointerId);
    const o = model.userData.owner;
    if (!logoSel){ logoSel = true; if (sel) select(null); selObj = o.id; selKind = 'object'; renderObjects(); openShape(); }
    logoDrag = {o, move: true, x, y, px: o.px || 0, py: o.py || 0}; return;
  }
  if (logoSel && model && logoHandle(x, y)){
    e.preventDefault(); e.stopImmediatePropagation(); view.setPointerCapture(e.pointerId);
    const {cx, cy} = logoBox, o = model.userData.owner;
    logoDrag = {o, cx, cy, d: Math.max(8, Math.hypot(x - cx, y - cy)), size: o.size || 100}; return;
  }
  logoSel = !!(model && !frontLayerAt(x, y) && logoAt(x, y));
  if (logoSel){ selObj = model.userData.owner.id; selKind = 'object'; if (sel) select(null); selKind = 'object'; renderObjects(); openShape(); }
  let own = logoSel && model && model.userData.owner;
  if (!own && !e.altKey && (selKind === 'object' || !selKind) && selObj && !frontLayerAt(x, y) && !hitLayer(x, y)){      // dragging empty canvas while a 3D logo is picked turns that logo (Alt + drag still orbits the shared camera)
    const so = objects.find(o => o.id === selObj); if (so && (tlNow || 0) >= so.from && (tlNow || 0) <= so.to) own = so;
  }
  if (own && own.shotsOn && own.shots && own.shots.length){          // keyframes on: dragging turns THIS logo at THIS moment (saved in the shot), not the whole scene's camera
    e.preventDefault(); e.stopImmediatePropagation(); view.setPointerCapture(e.pointerId);
    const p = shotPose(own, objRemap(own, tlNow || 0), EASE[$('ease').value] || EASE.linear) || {};
    logoDrag = {o: own, rot: true, x, y, ry: p.ry || 0, rx: p.rx || 0, rz: p.rz || 0}; if (e.metaKey || e.ctrlKey) logoDrag.roll = Math.atan2(y - (logoBox ? logoBox.cy : view.clientHeight / 2), x - (logoBox ? logoBox.cx : view.clientWidth / 2));
  } else if (own){                                                 // no keyframes: turn only THIS logo (the camera is shared by all logos)
    e.preventDefault(); e.stopImmediatePropagation(); view.setPointerCapture(e.pointerId);
    const t = own.turn || {};
    logoDrag = {o: own, rot: true, plain: true, x, y, ry: t.ry || 0, rx: t.rx || 0, rz: t.rz || 0}; if (e.metaKey || e.ctrlKey) logoDrag.roll = Math.atan2(y - (logoBox ? logoBox.cy : view.clientHeight / 2), x - (logoBox ? logoBox.cx : view.clientWidth / 2));
  }
}, true);
view.addEventListener('pointermove', e => {
  if (!logoDrag) return; e.stopPropagation();
  const [x, y] = framePt(e);
  if (logoDrag.rot){
    // like the first versions: sideways = Spin (ry), up / down = Tilt (rx), simple and predictable; Cmd / Ctrl + drag = Roll (rz) like a wheel
    let ry = logoDrag.ry, rx = logoDrag.rx, rz = logoDrag.rz || 0;
    if (logoDrag.roll !== undefined) rz = Math.round(clamp(rz - (Math.atan2(y - (logoBox ? logoBox.cy : view.clientHeight / 2), x - (logoBox ? logoBox.cx : view.clientWidth / 2)) - logoDrag.roll) * 180 / Math.PI, -720, 720));
    else { ry = Math.round(ry + (x - logoDrag.x) * .6); if (!logoDrag.hOnly) rx = Math.round(clamp(rx + (y - logoDrag.y) * .4, -90, 90)); }
    logoDrag.o.rotDrag = {ry, rx, rz}; logoDrag.moved = true; if (!logoDrag.plain){ $('shotRy').value = ry; $('shotRx').value = rx; $('shotRz').value = rz; }
    $('shotRy').parentElement.querySelector('output').textContent = ry + '°'; $('shotRx').parentElement.querySelector('output').textContent = rx + '°'; $('shotRz').parentElement.querySelector('output').textContent = rz + '°'; return;
  }
  if (logoDrag.move){
    let px = clamp(logoDrag.px + (x - logoDrag.x) / view.clientWidth, -.6, .6), py = clamp(logoDrag.py + (y - logoDrag.y) / view.clientHeight, -.6, .6);
    if (Math.abs(px) * view.clientWidth < 7) px = 0;       // gently snaps back to the middle
    if (Math.abs(py) * view.clientHeight < 7) py = 0;
    logoDrag.o.px = px; logoDrag.o.py = py; logoDrag.moved = true; return;
  }
  logoDrag.o.size = clamp(logoDrag.size * Math.hypot(x - logoDrag.cx, y - logoDrag.cy) / logoDrag.d, 20, 1500); logoDrag.moved = true;
}, true);
// Dragging on the black area left / right of the video turns the 3D logo around the vertical axis (only sideways, up / down is ignored)
$('stage').addEventListener('pointerdown', e => {
  if (e.target !== $('stage') || e.button !== 0 || tlPlaying || rec || forcePhase !== null || document.body.dataset.screen !== 'editor') return;
  let own = selObj && objects.find(o => o.id === selObj && (tlNow || 0) >= o.from && (tlNow || 0) <= o.to);
  if (!own && model) own = model.userData.owner;
  if (!own) return;
  e.preventDefault(); view.setPointerCapture(e.pointerId);
  const [x, y] = framePt(e);
  if (own.shotsOn && own.shots && own.shots.length){
    const p = shotPose(own, objRemap(own, tlNow || 0), EASE[$('ease').value] || EASE.linear) || {};
    logoDrag = {o: own, rot: true, hOnly: true, x, y, ry: p.ry || 0, rx: p.rx || 0, rz: p.rz || 0};
  } else {
    const t = own.turn || {};
    logoDrag = {o: own, rot: true, plain: true, hOnly: true, x, y, ry: t.ry || 0, rx: t.rx || 0, rz: t.rz || 0};
  }
});
const endLogoDrag = () => { if (!logoDrag) return; const d = logoDrag, o = d.o; logoDrag = null; if (d.rot){ const r = o.rotDrag; o.rotDrag = null; if (r && d.moved){ if (d.plain){ o.turn = {ry: r.ry, rx: r.rx, rz: r.rz || 0}; saveObjects(); } else keyShot(o, {ry: r.ry, rx: r.rx, rz: r.rz || 0}); } return; } if (o.shotsOn && d.moved) keyShot(o, {px: o.px || 0, py: o.py || 0, size: o.size || 100}); else saveObjects(); };
view.addEventListener('pointerup', endLogoDrag, true); view.addEventListener('pointercancel', endLogoDrag, true);

view.addEventListener('pointerdown', e => {
  if (!layers.length || e.button !== 0) return;
  const [x, y] = framePt(e);
  const k = handleAt(x, y);                                          // corner handle of the selected layer -> resize
  if (k){
    e.stopPropagation(); e.preventDefault(); view.setPointerCapture(e.pointerId);
    const r = rectOf(sel, view.clientWidth, view.clientHeight);
    ovlResize = {L: sel, cx: r.x + r.w / 2, cy: r.y + r.h / 2}; refreshBox(); return;
  }
  const hit = pickLayer(x, y);
  if (!hit){ if (sel) select(null); return; }                        // click on empty frame: deselect, let the mouse orbit
  e.stopPropagation(); e.preventDefault();
  if (e.metaKey || e.ctrlKey){                                        // ⌘ / Ctrl + click: add / remove this picture or text in the selection
    if (!tlMulti.size && sel) tlMulti.add(sel);
    if (tlMulti.has(hit)) tlMulti.delete(hit); else tlMulti.add(hit);
    selKind = 'text'; if (hit !== sel && tlMulti.has(hit)) select(hit); else if (tlMulti.size && !tlMulti.has(sel)) select([...tlMulti][0]);
    renderTracks(); refreshBox(); return;
  }
  view.setPointerCapture(e.pointerId);
  if (!tlMulti.has(hit)) tlMulti = new Set();
  if (hit !== sel) select(hit);
  ovlDrag = {L: hit, dx: x - hit.ox * view.clientWidth, dy: y - hit.oy * view.clientHeight, grp: tlMulti.size > 1 ? [...tlMulti].map(L => ({L, ox: L.ox, oy: L.oy})) : null, x0: x, y0: y};
  refreshBox(); view.style.cursor = 'grabbing';
}, true);
view.addEventListener('pointermove', e => {
  if (!layers.length) return;
  const [x, y] = framePt(e);
  if (ovlResize){                                                    // uniform scale about the centre, aspect locked
    e.stopPropagation();
    const L = ovlResize.L, wx = 2 * Math.abs(x - ovlResize.cx), wy = 2 * Math.abs(y - ovlResize.cy) * L.nw / L.nh;
    setLayerSize(L, Math.max(wx, wy) / Math.min(view.clientWidth, view.clientHeight) * 100); return;
  }
  if (ovlDrag){
    e.stopPropagation();
    const L = ovlDrag.L;
    L.ox = clamp((x - ovlDrag.dx) / view.clientWidth, 0, 1);                  // texts and pictures both move anywhere
    if (Math.abs(L.ox * view.clientWidth - view.clientWidth / 2) < 8) L.ox = .5;   // gently snaps to the horizontal middle
    L.oy = clamp((y - ovlDrag.dy) / view.clientHeight, 0, 1);
    const snap = Math.abs(L.oy * view.clientHeight - view.clientHeight / 2) < 10;   // magnetic vertical centre
    if (snap) L.oy = .5;
    ovlGuide.style.display = snap ? 'block' : 'none';
    layoutLayer(L);
    if (ovlDrag.grp) for (const g of ovlDrag.grp){ if (g.L === L) continue; g.L.ox = clamp(g.ox + (L.ox - ovlDrag.grp.find(q => q.L === L).ox), 0, 1); g.L.oy = clamp(g.oy + (L.oy - ovlDrag.grp.find(q => q.L === L).oy), 0, 1); layoutLayer(g.L); }
    refreshBox();
  } else {
    const k = handleAt(x, y), hit = k ? sel : pickLayer(x, y);
    view.style.cursor = k ? curFor(k) : (hit ? 'grab' : '');
    if (hit !== ovlHover){ ovlHover = hit; refreshBox(); }
  }
}, true);
const endDrag = e => {
  if (!ovlDrag && !ovlResize) return;
  const dL = (ovlDrag && ovlDrag.L) || (ovlResize && ovlResize.L); ovlDrag = null; ovlResize = null; ovlGuide.style.display = 'none'; saveLayers();
  if (dL && dL.shotsOn) keyLayer(dL);
  try { view.releasePointerCapture(e.pointerId); } catch (_) {}
  view.style.cursor = ''; refreshBox();
};
view.addEventListener('pointerup', endDrag, true);
view.addEventListener('pointercancel', endDrag, true);
view.addEventListener('wheel', e => {
  if (!layers.length) return; const [x, y] = framePt(e), L = pickLayer(x, y); if (!L) return;
  e.preventDefault(); e.stopPropagation();
  setLayerSize(L, L.size * (e.deltaY < 0 ? 1.06 : 1 / 1.06));
}, {capture: true, passive: false});

// --- drop one or more files straight onto the frame to add them as layers ---
const dropHint = document.createElement('div');
dropHint.textContent = 'Drop SVGs here → added as layers on the frame';
dropHint.style.cssText = 'position:absolute;inset:0;z-index:5;display:none;align-items:center;justify-content:center;text-align:center;padding:24px;background:rgba(8,9,12,.6);border:2px dashed #7c9cff;border-radius:12px;color:#fff;font-weight:600;pointer-events:none';
view.appendChild(dropHint);
['dragenter', 'dragover'].forEach(ev => view.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); dropHint.style.display = 'flex'; }));
view.addEventListener('dragleave', e => { if (!view.contains(e.relatedTarget)) dropHint.style.display = 'none'; });
view.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); dropHint.style.display = 'none'; const fl = [...e.dataTransfer.files], a = fl.find(isAud); if (a) setAudio(a); addFiles(fl.filter(f => !isAud(f))); });

/* ---------- sound track ---------- */
let audCtx = null, audDest = null;
function audGraph(){                                          // lets the sound go to the speakers AND into a recorded WebM (with the fade volume)
  if (!audCtx){ audCtx = new (window.AudioContext || window.webkitAudioContext)(); audDest = audCtx.createMediaStreamDestination(); }
  if (!aud.gain){ const src = audCtx.createMediaElementSource(aud.el); aud.gain = audCtx.createGain(); src.connect(aud.gain); aud.gain.connect(audCtx.destination); aud.gain.connect(audDest); aud.el.volume = 1; }
  if (audCtx.state === 'suspended') audCtx.resume();
  return audDest;
}
let audWatch = null;
const fadeVals = () => { const a = Math.max(0, parseFloat($('fadeIn').value) || 0), b = Math.max(0, parseFloat($('fadeOut').value) || 0); return [a, b]; };
function audGain(t){                                          // volume 0..1 at timeline second t: fade-in at the start, fade-out at the end of the video
  if (t == null) return 1;
  const T = tlTotal(), [fi, fo] = fadeVals();
  let g = 1; if (fi > 0) g = Math.min(g, t / fi); if (fo > 0) g = Math.min(g, (T - t) / fo);
  return clamp(g, 0, 1);
}
function audVol(g){ if (!aud) return; if (aud.gain) aud.gain.gain.value = g; else aud.el.volume = g; }
const audLen = () => aud ? Math.max(.2, aud.e - aud.s) : 1;
function audSync(playing, t){                                 // keep the sound in step with the timeline clock (only the trimmed part plays, and repeats)
  clearInterval(audWatch); audWatch = null;
  if (!aud) return;
  if (!playing){ aud.el.pause(); audVol(1); return; }
  const d = audLen();
  aud.el.currentTime = aud.s + (((t % d) + d) % d); aud.el.play().catch(e => setStatus('The music cannot start: ' + (e && e.name || e) + (aud.el.error ? ' (media error ' + aud.el.error.code + ': the browser cannot read this audio file)' : ' - click Play once more') + '.'));
  audVol(audGain(t)); audWatch = setInterval(() => { if (!aud) return; if (aud.el.currentTime >= aud.e - .03) aud.el.currentTime = aud.s; audVol(audGain(tlNow)); }, 30);
}
function updateTrimUI(){                                      // move the handles in place (rebuilding them while dragging would drop the drag)
  const box = $('tlTrim'); if (!box || !aud) return;
  const a = aud.s / aud.dur * 100, b = aud.e / aud.dur * 100, dims = box.querySelectorAll('.dim'), hds = box.querySelectorAll('.hd');
  if (dims[0]) dims[0].style.width = a + '%'; if (dims[1]){ dims[1].style.left = b + '%'; dims[1].style.width = (100 - b) + '%'; }
  if (hds[0]) hds[0].style.left = a + '%'; if (hds[1]) hds[1].style.left = b + '%';
  const lab = box.querySelector('.lab'); if (lab) lab.textContent = `${aud.s.toFixed(2)} – ${aud.e.toFixed(2)} s · ${(aud.e - aud.s).toFixed(2)} s kept of ${aud.dur.toFixed(2)}`;
}
function saveTrim(){ if (aud) lsSet(LS + '.audTrim', JSON.stringify({name: aud.name, s: aud.s, e: aud.e})); lsSet(LS + '.audFade', JSON.stringify(fadeVals())); }
function drawTrim(){
  const box = $('tlTrim'); if (!box) return;
  box.textContent = ''; box.style.display = aud ? '' : 'none'; $('tlFade').style.display = aud ? 'flex' : 'none'; if (!aud) return;
  const W = box.clientWidth || 600, H = 46, cv = document.createElement('canvas'); cv.width = W; cv.height = H; box.appendChild(cv);
  const x = cv.getContext('2d'); x.fillStyle = '#7fe3b6';
  for (let px = 0; px < W; px++){ const pk = aud.peaks ? aud.peaks[Math.min(aud.peaks.length - 1, Math.floor(px / W * aud.peaks.length))] : .3; const h = Math.max(1, pk * (H - 10)); x.fillRect(px, (H - h) / 2, 1, h); }
  const mk = (cls, l, w) => { const d = document.createElement('div'); d.className = cls; d.style.left = l + '%'; if (w != null) d.style.width = w + '%'; box.appendChild(d); return d; };
  const a = aud.s / aud.dur * 100, b = aud.e / aud.dur * 100;
  mk('dim', 0, a); mk('dim', b, 100 - b);
  const lab = document.createElement('div'); lab.className = 'lab'; lab.textContent = `${aud.s.toFixed(2)} – ${aud.e.toFixed(2)} s · ${(aud.e - aud.s).toFixed(2)} s kept of ${aud.dur.toFixed(2)}`; box.appendChild(lab);
  const tip = document.createElement('div'); tip.className = 'tip'; tip.textContent = '✂ drag the yellow handles to trim the music'; box.appendChild(tip);
  [['s', a], ['e', b]].forEach(([k, pos]) => {
    const h = mk('hd', pos);
    h.onpointerdown = ev => {
      ev.preventDefault(); ev.stopPropagation(); h.setPointerCapture(ev.pointerId);
      const rect = box.getBoundingClientRect();
      const mv = e2 => {
        const t = Math.round(clamp((e2.clientX - rect.left) / rect.width, 0, 1) * aud.dur * 100) / 100;
        if (k === 's') aud.s = clamp(t, 0, aud.e - .2); else aud.e = clamp(t, aud.s + .2, aud.dur);
        updateTrimUI(); drawAudio(true);
      };
      const up = () => { h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', up); saveTrim(); if (tlPlaying) audSync(true, tlNow || 0); };
      h.addEventListener('pointermove', mv); h.addEventListener('pointerup', up);
    };
  });
}
function drawAudio(keepTrim){
  const box = $('tlAudio'); if (!box) return;
  box.textContent = ''; box.classList.toggle('has', !!aud);
  if (!aud){ box.textContent = '♪ Drop a sound track here (WAV, MP3 …)'; drawTrim(); return; }
  const T = Math.max(.1, tlTotal()), cv = document.createElement('canvas'), W = box.clientWidth || 600, H = 40, dpr = 1;
  cv.width = W * dpr; cv.height = H; box.appendChild(cv);
  const x = cv.getContext('2d'); x.fillStyle = '#5fd8a4';
  const len = audLen(), per = W * (len / T);                               // width of one pass of the track; it repeats until the video ends
  for (let px = 0; px < W; px++){
    const k = (aud.s + (px % per) / per * len) / aud.dur, pk = aud.peaks ? aud.peaks[Math.min(aud.peaks.length - 1, Math.floor(k * aud.peaks.length))] : .3;
    const h = Math.max(1, pk * (H - 8)); x.globalAlpha = px >= per ? .55 : .95; x.fillRect(px, (H - h) / 2, 1, h);
  }
  { const [fi, fo] = fadeVals(), wi = Math.min(W, W * fi / T), wo = Math.min(W, W * fo / T); x.globalAlpha = 1; x.fillStyle = '#000000a0';
    if (wi > 1){ x.beginPath(); x.moveTo(0, 0); x.lineTo(wi, 0); x.lineTo(0, H); x.fill(); }
    if (wo > 1){ x.beginPath(); x.moveTo(W, 0); x.lineTo(W - wo, 0); x.lineTo(W, H); x.fill(); } }
  x.globalAlpha = 1; x.fillStyle = '#ffffff55'; for (let px = per; px < W - 1; px += per) x.fillRect(Math.round(px), 0, 1, H);
  const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = `♪ ${aud.name} · ${len.toFixed(1)} s${len < T - .05 ? ' · repeats' : (len > T + .05 ? ' · cut at the video end' : '')}`; box.appendChild(nm);
  const rm = document.createElement('button'); rm.className = 'rm'; rm.textContent = '✕ Remove'; rm.onclick = ev => { ev.stopPropagation(); clearAudio(true); }; box.appendChild(rm);
  if (!keepTrim) drawTrim();
}
function clearAudio(forget){
  clearInterval(audWatch); audWatch = null;
  if (aud){ aud.el.pause(); URL.revokeObjectURL(aud.url); aud = null; }
  if (forget) idb.del('bgaudio').catch(() => {});
  drawAudio(); if (forget) setStatus('Sound track removed.');
}
async function setAudio(file, fromStore = false){
  clearAudio(false);
  const url = URL.createObjectURL(file), el = new Audio(); el.src = url; el.loop = true; el.preload = 'auto';
  const ext = ((file.name || '').match(/\.([a-z0-9]{2,5})$/i) || [, 'wav'])[1].toLowerCase();
  try { await new Promise((ok, no) => { el.onloadedmetadata = ok; el.onerror = no; }); }
  catch (e){ URL.revokeObjectURL(url); setStatus('Could not play that audio file.'); return; }
  aud = {el, url, blob: file, name: file.name || 'audio', dur: el.duration || 1, peaks: null, ext, s: 0, e: el.duration || 1};
  el.loop = false;
  try { const tr = JSON.parse(lsGet(LS + '.audTrim') || 'null'); if (fromStore && tr && tr.name === aud.name && tr.e > tr.s) { aud.s = clamp(tr.s, 0, aud.dur - .2); aud.e = clamp(tr.e, aud.s + .2, aud.dur); } else lsSet(LS + '.audTrim', JSON.stringify({name: aud.name, s: 0, e: aud.dur})); } catch (err) {}
  if (!fromStore) diskPutMedia('bgaudio', file, aud.name).catch(() => {}); idb.put('bgaudio', {blob: file, name: aud.name, type: file.type || ''}).catch(() => setStatus('The audio is too big to keep in the browser — it will not come back after a reload.'));
  drawAudio(); setStatus(`Sound track added: ${aud.name} — it plays in the timeline preview and is included in the MOV and WebM exports.`);
  try {                                                         // waveform
    const ab = await file.arrayBuffer(), ac = new (window.AudioContext || window.webkitAudioContext)();
    const buf = await ac.decodeAudioData(ab.slice(0)); ac.close();
    const ch = buf.getChannelData(0), N = 600, step = Math.max(1, Math.floor(ch.length / N)), pk = [];
    for (let i = 0; i < N; i++){ let m = 0; for (let j = i * step; j < Math.min(ch.length, (i + 1) * step); j += 8) m = Math.max(m, Math.abs(ch[j])); pk.push(m); }
    const mx = Math.max(...pk, .001); aud.peaks = pk.map(v => Math.pow(v / mx, .7)); const full = aud.e >= aud.dur - .02; aud.dur = buf.duration || aud.dur; if (full) aud.e = aud.dur; aud.e = Math.min(aud.e, aud.dur); drawAudio();
  } catch (e) {}
}
/* ---------- media: the pictures and videos on the timeline ---------- */
// A clip is {id, kind: 'video' | 'image' | 'black', name, dur, m}. m is the loaded media: {el, tex, envScene, rt, isVideo, duration, thumbs}.
const mediaReg = new Map();                        // id -> loaded media (kept after a delete, so undo can bring it back)
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const isVideoFile = f => f && (f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(f.name || ''));
const isImageFile = f => f && f.type.startsWith('image/');
let selClip = 0, selObj = null, rIdx = 0;

function thumbOf(src){ const c = document.createElement('canvas'); c.width = 256; c.height = 192; drawCover(c.getContext('2d'), src, 256, 192); return c.toDataURL('image/jpeg', .72); }
async function makeMedia(id, blob, name){
  const url = URL.createObjectURL(blob), isVideo = isVideoFile({type: blob.type, name});
  let el, duration = 0; const thumbs = [];
  try {
    if (isVideo){
      el = document.createElement('video'); el.muted = true; el.playsInline = true; el.loop = true; el.preload = 'auto';
      const ready = waitEvt(el, 'loadeddata', 15000); el.src = url; el.className = 'media'; view.prepend(el);
      if (!await ready) throw new Error('video did not load');
      if (!isFinite(el.duration)){ const w = waitEvt(el, 'timeupdate', 4000); el.currentTime = 1e101; await w; el.currentTime = 0; }
      duration = isFinite(el.duration) ? el.duration : 5;
      const tv = document.createElement('video'); tv.muted = true; tv.preload = 'auto';
      const r2 = waitEvt(tv, 'loadeddata', 8000); tv.src = url; await r2;
      for (let k = 0; k < 6; k++){ const w = waitEvt(tv, 'seeked', 1200); tv.currentTime = duration * (k + .5) / 6; await w; thumbs.push(thumbOf(tv)); }
      tv.removeAttribute('src'); tv.load();
    } else {
      el = new Image(); await new Promise((res, rej) => { el.onload = res; el.onerror = rej; el.src = url; }); el.className = 'media'; view.prepend(el); thumbs.push(thumbOf(el));
    }
  } catch (err){ if (el) el.remove(); URL.revokeObjectURL(url); throw err; }
  const tex = isVideo ? new THREE.VideoTexture(el) : new THREE.Texture(el);
  tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = THREE.RepeatWrapping; tex.needsUpdate = true;
  const m = {id, el, url, tex, isVideo, duration, thumbs, reflect: true, envScene: makeEnvScene('strips', new THREE.Color(0xffffff), 0, tex), rt: null};
  m.veil = studioVeil(); m.envScene.add(m.veil);
  mediaReg.set(id, m); return m;
}
function setActiveMedia(m){                        // which picture / video is behind the 3D object right now
  if (vid === m) return;
  if (vid){ vid.el.classList.remove('on'); if (vid.isVideo) vid.el.pause(); }
  vid = m;
  if (m){ m.el.classList.add('on'); m.reflect = $('vidReflect').checked; }
  setEnv();
}
let emptyLen = +lsGet(LS + '.emptylen') || 0;                  // length of the timeline when every clip has been deleted
const setEmptyLen = v => { emptyLen = v; v ? lsSet(LS + '.emptylen', String(v)) : lsDel(LS + '.emptylen'); };
const clipsLen = () => clips.reduce((a, c) => a + c.dur, 0);
const tlTotal = () => Math.max(.1, clips.length ? clipsLen() + (clips[clips.length - 1].tail || 0) : emptyLen);   // tail = empty time kept after the last clip, so deleting a clip does not shrink the timeline
function clipAt(t){
  if (clips.length && (clips[clips.length - 1].tail || 0) > 0 && t >= clipsLen() - 1e-6) return null;      // the empty tail: nothing but the background
  let st = 0;
  for (let i = 0; i < clips.length; i++){ const c = clips[i]; if (t < st + c.dur - 1e-6 || i === clips.length - 1) return {i, clip: c, start: st, local: clamp(t - st, 0, c.dur)}; st += c.dur; }
  return null;
}
// a video always plays completely inside its clip: a shorter clip plays it faster, a longer clip repeats it (nothing is cut)
const usedLen = c => c.cut || (c.m && c.m.duration) || 1;       // seconds of the video that this clip shows
const clipSpeed = c => c.m && c.m.isVideo && usedLen(c) > c.dur + .05 ? usedLen(c) / c.dur : 1;
function mediaTime(c, local){
  const d = (c.m && c.m.duration) || 1, x = local * clipSpeed(c), m = x >= d - 1e-6 && x <= d + 1e-6 ? d - .001 : ((x % d) + d) % d;
  return $('vidRev').checked ? Math.max(0, usedLen(c) - m - .001) : m;
}
const vidT = t => { const a = clipAt(t); return a && a.clip.m ? mediaTime(a.clip, a.local) : 0; };

/* ---------- "Set up 3d shape" panel ---------- */
// colour stops taken from the design (value 0 – 100): filled part, far end of the track, handle
const SHADES = [
  [0,   '#2a2e4e', '#222331', '#40436a'],
  [10,  '#2b3163', '#23253b', '#41467d'],
  [44,  '#2330ae', '#373f69', '#353fa3'],
  [76,  '#0e1dd2', '#d9d9e0', '#1426f2'],
  [100, '#0614e8', '#f2f2f8', '#1024ff'],
];
function shade(v, k){
  const i = Math.max(1, SHADES.findIndex(x => x[0] >= v)), a = SHADES[i - 1], b = SHADES[i], t = (v - a[0]) / (b[0] - a[0]);
  const ch = (c, j) => parseInt(c.slice(1 + j * 2, 3 + j * 2), 16);
  return `rgb(${[0, 1, 2].map(j => Math.round(ch(a[k], j) + (ch(b[k], j) - ch(a[k], j)) * t)).join(',')})`;
}
const paintSliders = () => document.querySelectorAll('#shape input[type=range], #common input[type=range], #ctx input[type=range]').forEach(r => {
  const v = (r.value - r.min) / (r.max - r.min) * 100;
  r.style.setProperty('--p', v + '%'); r.style.setProperty('--fill', shade(v, 1)); r.style.setProperty('--end', shade(v, 2)); r.style.setProperty('--thumb', shade(v, 3));
});
$('shape').addEventListener('input', paintSliders); $('common').addEventListener('input', paintSliders);
$('mats').addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)){ e.preventDefault(); $('mats').scrollLeft += e.deltaY; } }, {passive: false});   // a mouse wheel scrolls the row sideways
const selectedObj = () => objects.find(o => o.id === selObj) || objectAt(tlNow || 0) || objects[0] || null;
function openShape(){ hideCtx(); if (sel) select(null); logoSel = true; $('libHome').hidden = true; $('shape').hidden = false; $('lib').scrollTop = 0; syncShape(); const on = document.querySelector('#mats .matbox.on'), row = $('mats'); if (on) row.scrollLeft += on.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - on.offsetWidth) / 2; }
function closeShape(){ hideCtx(); $('shape').hidden = true; $('libHome').hidden = false; }
$('shapeBack').onclick = closeShape;
$('removeEl').onclick = () => { const o = selectedObj(); if (o) removeObject(o.id); };
const setExposure = () => { renderer.toneMappingExposure = Math.pow(2, (+$('exposure').value - 50) / 25); $('exposure').parentElement.querySelector('output').textContent = $('exposure').value; };
$('exposure').addEventListener('input', setExposure);
// each material box already carries the pattern that suits it
const MAT_TILES = [
  ['Glossy plastic', 'plastic', 'none'], ['Mirror chrome', 'chrome', 'none'], ['Brushed metal', 'metal', 'brushed'],
  ['Gold', 'gold', 'none'], ['Marble', 'plastic', 'marble', true], ['Carbon fibre', 'plastic', 'carbon', true],
];
const MAT_MORE = [
  ['Glitter gold', 'glitterGold', 'glitter'], ['Glitter silver', 'glitterSilver', 'glitter'], ['Glitter red', 'glitterRed', 'glitter'], ['Frosted ice', 'ice', 'frost'],
  ['Velvet red', 'velvetRed', 'velvet'], ['Velvet emerald', 'velvetGreen', 'velvet'], ['Candy red', 'candy', 'none'], ['Candy cane', 'candyCane', 'candycane', true],
  ['Shining metal', 'shiny', 'none'], ['Matte', 'matte', 'none'], ['Hammered metal', 'metal', 'hammered'], ['Wood', 'matte', 'wood', true],
  ['Concrete', 'matte', 'concrete', true], ['Leather', 'matte', 'leather', true], ['Fabric', 'matte', 'fabric', true], ['Your own image', 'plastic', 'custom', true],
];
function pickMaterial([, mat, tex, own]){
  $('mat').value = mat; $('tex').value = tex; $('texOwn').checked = !!own;
  $('mat').dispatchEvent(new Event('input', {bubbles: true}));          // shiny finishes also set the studio look
  $('tex').dispatchEvent(new Event('input', {bubbles: true}));
  syncShape();
}
function syncShape(){
  const cur = selectedObj(), fx = !!(cur && cur.preset);
  const pic = $('shapeSrc').firstElementChild; $('shapeSrc').hidden = !(cur && cur.src); if (cur && cur.src && pic.getAttribute('src') !== cur.src) pic.src = cur.src;
  $('svgOnly').hidden = fx; $('fxNote').hidden = !fx; $('shapeTitle').textContent = fx ? cur.name : 'Set up 3d shape';
  document.querySelectorAll('.matbox').forEach(b => b.classList.toggle('on', b.dataset.mat === $('mat').value && b.dataset.tex === $('tex').value));
  $('logoBack').checked = !!(cur && cur.back); $('logoLayer').checked = !!(cur && cur.lane); renderShots();
  { const T = cur && cur.tex; $('shTex').checked = !!T; $('shTexBox').hidden = !T; const v = T || TEX_DEF;
    for (const [id, val] of [['shTexX', v.x], ['shTexY', v.y], ['shTexR', v.r]]){ $(id).value = val; $(id).parentElement.querySelector('output').textContent = val; }
    $('shTexLive').checked = v.live !== false; }
    { const so = selectedObj(); if (so){ $('shBass').value = Math.round((so.bassAmt === undefined ? 1 : so.bassAmt) * 100); $('shBass').parentElement.querySelector('output').textContent = $('shBass').value; } }
  if (cur && cur.bg && !fx){ $('rmbg').checked = cur.bg.rmbg; $('invert').checked = cur.bg.invert; $('tol').value = cur.bg.tol; $('tol').parentElement.querySelector('output').textContent = fmt.tol(cur.bg.tol); paintSliders(); }
  $('bgOpts').hidden = !$('rmbg').checked;
  $('texOpts').style.display = $('tex').value === 'none' ? 'none' : '';
  $('texUpRow').style.display = $('tex').value === 'custom' ? '' : 'none';
  setExposure(); syncLight(); paintSliders();
}
$('rmbg').addEventListener('input', () => { storeBg(); syncShape(); });
function buildMatTiles(){                                   // small rendered sample of every material
  let r = null;
  try {
    r = new THREE.WebGLRenderer({antialias: true, alpha: true, preserveDrawingBuffer: true}); r.setSize(160, 160, false); r.toneMapping = THREE.ACESFilmicToneMapping;
    const pm = new THREE.PMREMGenerator(r), env = pm.fromScene(makeEnvScene('strips', new THREE.Color(0xffffff), 0), .02).texture;
    const sc = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, 1, .1, 50); cam.position.set(0, 0, 4.4);
    const l = new THREE.DirectionalLight(0xffffff, 1.6); l.position.set(2, 3, 4); sc.add(l);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 48)); sc.add(ball);
    const sample = (t) => {
      const [, mat, tex, own] = t, d = MATS[mat];
      if (tex === 'custom') return null;
      const col = new THREE.Color(0x3b55e6); if (d.tint) col.setRGB(...d.tint.map(v => v / 255), THREE.SRGBColorSpace); if (d.white) col.lerp(new THREE.Color(0xffffff), d.white);
      const tx = makeTextures(tex, own, 1, .5);
      const m = new THREE.MeshPhysicalMaterial({color: own ? 0xffffff : col, envMap: env, metalness: d.metalness, roughness: d.roughness, clearcoat: d.clearcoat, clearcoatRoughness: d.clearcoatRoughness, envMapIntensity: own ? .35 : d.env || 1});
      addSheen(m, d);
      if (tx){ m.map = tx.map; m.bumpMap = tx.bump; m.bumpScale = 2; }
      ball.material = m; r.render(sc, cam); const url = r.domElement.toDataURL(); m.dispose(); return url;
    };
    for (const [list, box] of [[MAT_TILES, $('mats')], [MAT_MORE, $('mats')]]) for (const t of list){
      const b = document.createElement('button'); b.className = 'matbox'; b.title = t[0]; b.dataset.mat = t[1]; b.dataset.tex = t[2]; b.onclick = () => pickMaterial(t);
      const url = sample(t);
      if (url){ const im = document.createElement('img'); im.src = url; im.alt = t[0]; b.appendChild(im); } else { b.textContent = '＋ image'; b.style.color = '#222'; b.style.fontSize = '11px'; }
      box.appendChild(b);
    }
  } catch (e){ console.warn('material samples failed', e); }
  if (r){ r.dispose(); r.forceContextLoss(); }
  lastMapTex = lastBumpTex = null;
}

/* ---------- lighting: light types, amount, angle pad ---------- */
let veilTex = null;
function studioVeil(){                              // a plain studio gradient that can cover the background picture in the reflections
  if (!veilTex){
    const g = document.createElement('canvas'); g.width = 4; g.height = 256; const x = g.getContext('2d'), gr = x.createLinearGradient(0, 0, 0, 256);
    [[0, '#ffffff'], [.3, '#d5d9e0'], [.46, '#555a66'], [.5, '#14161b'], [.54, '#8d94a0'], [.8, '#e9ebef'], [1, '#ffffff']].forEach(([o, c]) => gr.addColorStop(o, c));
    x.fillStyle = gr; x.fillRect(0, 0, 4, 256); veilTex = new THREE.CanvasTexture(g); veilTex.colorSpace = THREE.SRGBColorSpace;
  }
  return new THREE.Mesh(new THREE.SphereGeometry(48, 48, 24), new THREE.MeshBasicMaterial({map: veilTex, side: THREE.BackSide, transparent: true, opacity: 0}));
}
//            name            colour     amount angle height  rim colour rim  reflections environment
const LIGHTS = [
  {name: 'Sharp light',  keyC: '#ffffff', keyI: 5.5, keyA: -50, keyH: 4,   rimC: '#ffffff', rimI: .4,  envI: .5,  env: 'dark'},
  {name: 'From above',   keyC: '#ffffff', keyI: 4.2, keyA: 0,   keyH: 10,  rimC: '#88aaff', rimI: .6,  envI: .8,  env: 'studio'},
  {name: 'Sunset',       keyC: '#ff7a2a', keyI: 4.8, keyA: -75, keyH: 1,   rimC: '#ff2f86', rimI: 3,   envI: .7,  env: 'strips'},
];
const LIGHTS_MORE = [
  {name: 'Neon club',    keyC: '#ff2bd6', keyI: 4.5, keyA: -90, keyH: 2,   rimC: '#00e5ff', rimI: 5,   envI: .45, env: 'dark'},
  {name: 'Moonlight',    keyC: '#86a8ff', keyI: 3,   keyA: 60,  keyH: 7,   rimC: '#3354ff', rimI: 2,   envI: .45, env: 'dark'},
  {name: 'Soft studio',  keyC: '#fff6ec', keyI: 1.8, keyA: 25,  keyH: 4,   rimC: '#88aaff', rimI: 1.2, envI: 1.2, env: 'studio'},
];
const setField = (id, v) => { const el = $(id); el.value = v; el.dispatchEvent(new Event('input', {bubbles: true})); };
function pickLight(p){
  for (const k of ['keyC', 'keyI', 'keyA', 'keyH', 'rimC', 'rimI', 'envI', 'env']) setField(k, p[k]);
  setField('lightPreset', p.name); applyLighting(true); syncLight(); paintSliders();
}
function syncLight(){                               // panel controls follow the light (also when changed in Settings or by undo)
  const a = +$('keyA').value, h = +$('keyH').value, i = +$('keyI').value, pad = $('pad'), dot = pad.querySelector('i');
  dot.style.left = (50 + clamp(a, -120, 120) / 120 * 44) + '%';
  dot.style.top = (50 - (h - 3) / 7 * 42) + '%';
  pad.style.setProperty('--c', $('keyC').value); pad.style.setProperty('--g', (8 + i * 7) + 'px'); pad.style.setProperty('--s', (i * 1.6) + 'px');
  $('amt').value = Math.round(i / 6 * 100); $('amt').parentElement.querySelector('output').textContent = $('amt').value;
  $('bgRefl').parentElement.querySelector('output').textContent = $('bgRefl').value;
  $('lightName').textContent = $('lightPreset').value;
  document.querySelectorAll('.litebox').forEach(b => b.classList.toggle('on', b.title === $('lightPreset').value));
}
$('amt').addEventListener('input', () => { setField('keyI', Math.round($('amt').value / 100 * 60) / 10); syncLight(); });
$('bgRefl').addEventListener('input', () => { updateVideoEnv(); syncLight(); });
['keyI', 'keyA', 'keyH', 'keyC'].forEach(id => $(id).addEventListener('input', syncLight));
$('pad').addEventListener('pointerdown', ev => {
  ev.preventDefault(); let wait = false, last = ev;
  const apply = () => {
    wait = false; const r = $('pad').getBoundingClientRect(), x = clamp((last.clientX - r.left) / r.width, 0, 1), y = clamp((last.clientY - r.top) / r.height, 0, 1);
    setField('keyA', Math.round(clamp((x - .5) / .44, -1, 1) * 120 / 5) * 5);
    setField('keyH', Math.round(clamp(3 + (.5 - y) / .42 * 7, -4, 10) * 2) / 2);
    syncLight();
  };
  apply();
  dragWindow(e => { last = e; if (!wait){ wait = true; requestAnimationFrame(apply); } }, apply);
});
$('moreLights').onclick = () => { const m = $('lights2'); m.hidden = !m.hidden; $('moreLights').textContent = m.hidden ? 'More lights' : 'Fewer lights'; };
function buildLightTiles(){                          // each box shows the same ball under that light
  let r = null;
  try {
    r = new THREE.WebGLRenderer({antialias: true, alpha: true, preserveDrawingBuffer: true}); r.setSize(160, 160, false); r.toneMapping = THREE.ACESFilmicToneMapping;
    const cam = new THREE.PerspectiveCamera(30, 1, .1, 50); cam.position.set(0, 0, 4.4);
    for (const [list, box] of [[LIGHTS, $('lights')], [LIGHTS_MORE, $('lights2')]]) for (const p of list){
      const sc = new THREE.Scene(), a = p.keyA * Math.PI / 180;
      const key1 = new THREE.DirectionalLight(p.keyC, p.keyI); key1.position.set(Math.sin(a) * 7, p.keyH, Math.cos(a) * 7);
      const rim1 = new THREE.DirectionalLight(p.rimC, p.rimI); rim1.position.set(4, -2, -1);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 48), new THREE.MeshPhysicalMaterial({color: 0xd8d8de, metalness: .15, roughness: .32, clearcoat: 1}));
      sc.add(key1, rim1, ball); r.setClearColor(0x17171a, 1); r.render(sc, cam);
      const b = document.createElement('button'); b.className = 'litebox'; b.title = p.name; b.onclick = () => pickLight(p);
      const im = document.createElement('img'); im.src = r.domElement.toDataURL(); im.alt = p.name; b.appendChild(im); box.appendChild(b);
      ball.geometry.dispose(); ball.material.dispose();
    }
  } catch (e){ console.warn('light samples failed', e); }
  if (r){ r.dispose(); r.forceContextLoss(); }
}

/* ---------- the left menu follows what you click ---------- */
var ctxMode = null;
function hideHome(){ const h = $('home'); if (h) h.hidden = true; document.body.classList.remove('athome', 'fxonly'); }
function hideCtx(){ hideHome(); ctxMode = null; document.body.classList.remove('onlayer'); const el = $('ctx'); if (el) el.hidden = true; }
function showCtx(mode){
  hideHome(); ctxMode = mode; logoSel = false;
  $('libHome').hidden = true; $('shape').hidden = true; $('ctx').hidden = false; $('ctxForm').hidden = true; $('lib').scrollTop = 0;
  if (mode === 'layer'){ selKind = 'text'; renderTimeline(); }
  ctxSync();
}
function ctxSync(){
  if (!ctxMode) return;
  if (ctxMode === 'layer' && !(sel && layers.includes(sel))) ctxMode = 'clip';
  if (ctxMode === 'audio' && !aud) ctxMode = 'clip';
  if (ctxMode === 'clip' && !clips.length && !emptyLen){ closeShape(); return; }
  document.body.classList.toggle('onlayer', ctxMode === 'layer');
  $('ctxClip').hidden = ctxMode !== 'clip'; $('ctxLayer').hidden = ctxMode !== 'layer'; $('ctxAudio').hidden = ctxMode !== 'audio';
  for (const id of ['ctxLenRow', 'ctxLenAll', 'ctxClipDel']) $(id).style.display = clips.length ? '' : 'none'; if (!clips.length) $('ctxFit').style.display = 'none'; else $('ctxFit').style.display = '';
  if (ctxMode === 'clip' && !clips.length){ $('ctxTitle').textContent = 'Timeline'; $('ctxSub').textContent = 'No pictures or videos - add text, images or 3D objects on the background.'; }
  else if (ctxMode === 'clip'){
    const i = clamp(selClip, 0, clips.length - 1), c = clips[i], from = clips.slice(0, i).reduce((a, k) => a + k.dur, 0);
    $('ctxTitle').textContent = c.kind === 'video' ? 'Video' : c.kind === 'black' ? 'Black screen' : c.kind === 'color' ? 'Background colour' : 'Photo';
    $('ctxSub').textContent = `${c.name} · ${from.toFixed(1)} – ${(from + c.dur).toFixed(1)} s`;
    if (document.activeElement !== $('ctxLen')) $('ctxLen').value = +c.dur.toFixed(1);
    if (clipMulti.size > 1) $('ctxSub').textContent = clipMulti.size + ' clips picked — the length applies to all of them';
    $('ctxLenOne').textContent = clipMulti.size > 1 ? 'Picked clips' : 'This clip';
    $('ctxFit').hidden = !c.m; $('ctxClipBlend').value = c.blend || 'normal';
    { const f = c.fit || {}; for (const [id, v] of [['ctxFitS', f.s || 100], ['ctxFitX', Math.round((f.x || 0) * 100)], ['ctxFitY', Math.round((f.y || 0) * 100)]]){ $(id).value = v; $(id).parentElement.querySelector('output').textContent = v; } }
  } else if (ctxMode === 'layer'){
    $('ctxBlend').value = sel.blend || 'normal';
    $('ctxTitle').textContent = sel.free ? 'Image' : 'Text'; $('ctxSub').textContent = sel.name.replace(/\.(png)$/i, '');
    $('ctxBass').value = Math.round(bassAmt(sel) * 100);
    $('ctxTextBox').hidden = typeof sel.txt !== 'string'; if (typeof sel.txt === 'string' && document.activeElement !== $('ctxText')) $('ctxText').value = sel.txt;
    $('ctxSize').value = sel.size; $('ctxOp').value = sel.op;
    $('ctxBlur').value = sel.blur || 0; renderLayerShots();
    $('ctxNoTex').checked = !!sel.noTex; $('ctxBeatsNote').textContent = sel.bassOnly ? 'Answers only ' + sel.bassOnly.length + ' picked beat(s).' : 'Answers every beat.';
    { const T = sel.tex; $('ctxTex').checked = !!T; $('ctxTexBox').hidden = !T; const v = T || TEX_DEF;
      for (const [id, val] of [['ctxTexX', v.x], ['ctxTexY', v.y], ['ctxTexR', v.r]]){ $(id).value = val; $(id).parentElement.querySelector('output').textContent = val; }
      $('ctxTexLive').checked = v.live !== false; }
    for (const id of ['ctxSize', 'ctxOp', 'ctxBlur', 'ctxBass']) $(id).parentElement.querySelector('output').textContent = Math.round($(id).value);
    $('ctxBlink').checked = !sel.noBlink && $('ovlBlinkOn').checked; $('ctxBlinkBox').hidden = !$('ctxBlink').checked; $('ctxBpm').value = sel.blinkBpm || bassFx.bpm || 120; $('ctxBpm').parentElement.querySelector('output').textContent = $('ctxBpm').value; paintSliders();
  } else { $('ctxTitle').textContent = 'Music'; $('ctxSub').textContent = aud.name; }
}
const clipSpan = () => { const i = clamp(selClip, 0, clips.length - 1), from = clips.slice(0, i).reduce((a, k) => a + k.dur, 0); return {from, to: from + clips[i].dur}; };
async function shrinkImage(f){                        // big photos would not fit in the saved project
  if (f.type === 'image/svg+xml') return f;
  const url = URL.createObjectURL(f), img = new Image();
  try {
    await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; });
    const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
    if (k === 1 && f.size < 400000 && /png|jpe?g|webp|gif/.test(f.type)) return f;
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(img, 0, 0, c.width, c.height);
    const d = x.getImageData(0, 0, c.width, c.height).data; let see = false;          // any see-through pixel -> keep it as PNG
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250){ see = true; break; }
    const type = see ? 'image/png' : 'image/jpeg';
    const b = await new Promise(r => c.toBlob(r, type, .85));
    return new File([b], f.name, {type});
  } catch (e) { return f; } finally { URL.revokeObjectURL(url); }
}
async function addOnClip(files, picture){             // puts a text / picture over the selected clip, for as long as that clip lasts
  if (!clips.length) return;
  const span = clipSpan();
  for (let f of files){
    const n = layers.length; pendingText = null; await addFiles([f]);
    if (layers.length === n) continue;
    const L = layers[layers.length - 1], T = tlTotal();
    L.tFrom = Math.round(span.from * 100) / 100; L.tTo = span.to >= T - .02 ? null : Math.round(span.to * 100) / 100;
    if (picture){ L.free = true; L.noBlink = true; L.size = clamp(Math.min(60, 60 * L.nw / L.nh), 5, 150); L.ox = .5; L.oy = .76; }   // low in the frame: the 3D object stands in front of the middle
    else {
      L.size = clamp(L.nw / L.nh * 16, 30, 90);
      const busy = layers.filter(M => M !== L && !M.free && (M.tFrom || 0) < span.to && (M.tTo == null || M.tTo > span.from));
      L.ox = .5; L.oy = busy.length ? Math.min(.9, Math.max(...busy.map(M => M.oy)) + .13) : .16;
    }
    layoutLayer(L);
    if (tlNow < span.from || tlNow >= span.to) tlSeek(span.from + .05);
    select(L); saveLayers();
  }
  if (sel) showCtx('layer');
}
async function textImage(text, colour){
  const c = document.createElement('canvas'), x = c.getContext('2d'), font = '900 200px -apple-system, Helvetica, Arial, sans-serif';
  x.font = font; c.width = Math.ceil(x.measureText(text).width) + 60; c.height = 260;
  x.font = font; x.fillStyle = colour; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, c.width / 2, 134);
  return new File([await new Promise(r => c.toBlob(r, 'image/png'))], text + '.png', {type: 'image/png'});
}
let ctxUpload = false;                                 // "Upload SVG lettering" goes through the same picker as pictures
$('ctxText').onclick = () => { const f = $('ctxForm'); f.hidden = !f.hidden; if (!f.hidden) $('ctxValue').focus(); };
$('ctxForm').addEventListener('submit', async e => {
  e.preventDefault(); const text = $('ctxValue').value.trim(); if (!text){ $('ctxValue').focus(); return; }
  $('ctxValue').value = ''; $('ctxForm').hidden = true; await addOnClip([await textImage(text, $('ctxColor').value)], false);
});
$('ctxTextUp').onclick = () => { ctxUpload = false; $('ctxImgFile').click(); };
$('ctxImage').onclick = () => { ctxUpload = true; $('ctxImgFile').click(); };
$('ctxImgFile').onchange = e => { const f = [...e.target.files].filter(isImageFile); e.target.value = ''; addOnClip(f, ctxUpload); };
$('ctx3d').onclick = () => closeShape();
$('ctxClipDel').onclick = () => deleteClip(selClip);
for (const [id, k, div] of [['ctxFitS', 's', 1], ['ctxFitX', 'x', 100], ['ctxFitY', 'y', 100]]) $(id).addEventListener('input', e => {
  const targets = clipMulti.size > 1 ? [...clipMulti] : [clips[selClip]];
  for (const c of targets){ if (!c || !c.m) continue; c.fit = {s: 100, x: 0, y: 0, ...(c.fit || {}), [k]: +e.target.value / div}; }
  e.target.parentElement.querySelector('output').textContent = e.target.value; syncScene(tlNow || 0); saveClips();
});
$('ctxClipBlend').onchange = e => { const targets = clipMulti.size > 1 ? [...clipMulti] : [clips[selClip]]; for (const c of targets) if (c) c.blend = e.target.value === 'normal' ? undefined : e.target.value; syncScene(tlNow || 0); saveClips(); };
$('ctxFitReset').onclick = () => { const targets = clipMulti.size > 1 ? [...clipMulti] : [clips[selClip]]; for (const c of targets) if (c) c.fit = undefined; syncScene(tlNow || 0); saveClips(); ctxSync(); };
function setClipLen(i, len){                          // same as dragging the clip's right edge: bars after it slide along
  const c = clips[i]; if (!c) return; len = clamp(Math.round(len * 10) / 10, .5, 600);
  const d0 = c.dur, oldT = tlTotal(), full = c.m && c.m.isVideo ? c.m.duration : 0, speed0 = clipSpeed(c);
  const start = clips.slice(0, i).reduce((a, k) => a + k.dur, 0), oldEnd = start + d0; if (Math.abs(len - d0) < 1e-6) return;
  c.dur = len;
  if (full){ const used = c.dur * speed0; if (used < full - .05) c.cut = Math.round(used * 1000) / 1000; else delete c.cut; }
  const newEnd = start + c.dur, move = t => t >= oldEnd - .02 ? t + c.dur - d0 : Math.min(t, newEnd);
  objects.forEach(o => { const to = move(o.to); o.from = Math.max(0, Math.min(move(o.from), to - .3)); o.to = to; });
  layers.forEach(L => { const f = L.tFrom || 0; L.tTo = L.tTo == null ? null : move(L.tTo); L.tFrom = Math.max(0, Math.min(move(f), (L.tTo == null ? tlTotal() : L.tTo) - .2)); });
  retime(oldT);
}
function applyClipLen(all){
  const v = parseFloat($('ctxLen').value); if (!isFinite(v) || v < .5 || !clips.length) return;
  if (all) clips.forEach((_, i) => setClipLen(i, v));
  else if (clipMulti.size > 1) clips.forEach((k, i) => { if (clipMulti.has(k)) setClipLen(i, v); });
  else setClipLen(clamp(selClip, 0, clips.length - 1), v);
  saveClips(); saveObjects(); saveLayers(); renderTimeline(); ctxSync();
}
$('ctxLenOne').onclick = () => applyClipLen(false);
$('ctxLenAll').onclick = () => applyClipLen(true);
$('ctxLen').addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); applyClipLen(false); } });
$('ctxSize').addEventListener('input', e => { if (sel) setLayerSize(sel, +e.target.value); });
$('ctxOp').addEventListener('input', e => { if (!sel) return; sel.op = +e.target.value; layoutLayer(sel); syncSliders(); saveLayersSoon(); });
$('ctxBlink').onchange = e => { if (!sel) return; if (e.target.checked && !$('ovlBlinkOn').checked) $('ovlBlinkOn').click(); sel.noBlink = !e.target.checked; $('ctxBlinkBox').hidden = !e.target.checked; layoutLayer(sel); renderList(); saveLayers(); }
$('ctxBpm').addEventListener('input', e => { if (!sel) return; const grp = tlMulti.size > 1 && tlMulti.has(sel) ? [...tlMulti] : [sel]; for (const L of grp) L.blinkBpm = +e.target.value; e.target.parentElement.querySelector('output').textContent = e.target.value; saveLayersSoon(); });
$('ctxBpmOff').onclick = () => { if (!sel) return; sel.blinkBpm = undefined; $('ctxBpm').value = bassFx.bpm || 120; $('ctxBpm').parentElement.querySelector('output').textContent = $('ctxBpm').value; saveLayers(); };;
$('ctxBlend').onchange = e => { if (!sel) return; sel.blend = e.target.value === 'normal' ? undefined : e.target.value; layoutLayer(sel); saveLayers(); };
$('ctxShotsOn').addEventListener('change', e => { if (!sel) return; sel.shotsOn = e.target.checked; if (sel.shotsOn){ sel.free = true; if (!(sel.shots || []).length) keyLayer(sel); } saveLayers(); renderTracks(); renderLayerShots(); });
$('ctxShotAdd').addEventListener('click', () => { if (sel) keyLayer(sel); });
$('ctxOp').addEventListener('change', () => { if (sel && sel.shotsOn) keyLayer(sel); });
$('ctxSize').addEventListener('change', () => { if (sel && sel.shotsOn) keyLayer(sel); });
const bassGrp = () => tlMulti.size > 1 && tlMulti.has(sel) ? [...tlMulti] : sel ? [sel] : [];
$('ctxBeatsPick').onclick = () => { if (!bassSel.size){ setStatus('First click the bass bar(s) on the Bass hits row that this element should answer to (Shift+click for several).'); return; } const keys = [...bassSel].map(x => hitKey(x.t)); for (const L of bassGrp()) L.bassOnly = keys; saveLayers(); syncScene(tlNow || 0); $('ctxBeatsNote').textContent = 'Answers only ' + keys.length + ' picked beat(s).'; };
$('ctxBeatsAll').onclick = () => { for (const L of bassGrp()) L.bassOnly = undefined; saveLayers(); syncScene(tlNow || 0); $('ctxBeatsNote').textContent = 'Answers every beat.'; };
$('ctxNoTex').addEventListener('change', e => { const grp = tlMulti.size > 1 && tlMulti.has(sel) ? [...tlMulti] : sel ? [sel] : []; for (const L of grp){ L.noTex = e.target.checked || undefined; L.texDirty = true; } saveLayersSoon(); syncScene(tlNow || 0); });
$('ctxTex').addEventListener('change', e => { if (!sel) return; sel.tex = e.target.checked ? {...TEX_DEF} : undefined; sel.texDirty = true; syncSliders(); saveLayersSoon(); });
for (const [id, k] of [['ctxTexX', 'x'], ['ctxTexY', 'y'], ['ctxTexR', 'r']]) $(id).addEventListener('input', e => { if (!sel || !sel.tex) return; sel.tex[k] = +e.target.value; e.target.parentElement.querySelector('output').textContent = e.target.value; sel.texDirty = true; saveLayersSoon(); });
$('ctxTexLive').addEventListener('change', e => { if (!sel || !sel.tex) return; sel.tex.live = e.target.checked; sel.texDirty = true; saveLayersSoon(); });
$('ctxBlur').addEventListener('input', e => { if (!sel) return; sel.blur = +e.target.value || undefined; layoutLayer(sel); syncSliders(); saveLayersSoon(); });
$('ctxSwap').onclick = () => $('ctxSwapFile').click();
$('ctxBass').addEventListener('input', e => { if (!sel) return; const grp = tlMulti.size > 1 && tlMulti.has(sel) ? [...tlMulti] : [sel]; const v = +e.target.value / 100; e.target.parentElement.querySelector('output').textContent = e.target.value; for (const L of grp){ L.bass = undefined; L.bassAmt = v === 1 ? undefined : v; } saveLayersSoon(); if (typeof syncScene === 'function') syncScene(tlNow || 0); });
let txtT; $('ctxText').addEventListener('input', () => { if (!sel || typeof sel.txt !== 'string') return; const L = sel, v = $('ctxText').value; clearTimeout(txtT); txtT = setTimeout(async () => { await setLayerText(L, v); saveLayers(); renderTracks(); }, 150); });
$('tlAddType').onclick = () => addTypedText('Your text', tlNow || 0);
$('ctxSwapFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f && sel) await replaceLayerImage(sel, f); };
$('ctxLayerDel').onclick = () => { if (sel) removeLayer(sel); showCtx('clip'); };
$('ctxMusic').onclick = () => $('audFile').click();
$('ctxAudioDel').onclick = () => clearAudio(true);
$('ctx').addEventListener('input', paintSliders);

// what was clicked: timeline ...
$('tlBar').addEventListener('pointerdown', () => setTimeout(() => showCtx('clip'), 0), true);
for (const id of ['tlTitles', 'tlFront']) $(id).addEventListener('pointerdown', () => setTimeout(() => { if (sel) showCtx('layer'); }, 0), true);
for (const id of ['tlAudio', 'tlTrim']) $(id).addEventListener('pointerdown', e => { if (aud && !e.target.closest('button')) showCtx('audio'); }, true);
// ... or the picture itself
let frameDown = null;
view.addEventListener('pointerdown', e => {
  frameDown = null; if (e.button !== 0) return;
  const [x, y] = framePt(e);
  if (handleAt(x, y) || pickLayer(x, y)){ setTimeout(() => { if (sel) showCtx('layer'); }, 0); return; }
  if (!logoSel) frameDown = [e.clientX, e.clientY];
}, true);
window.addEventListener('pointerup', e => {             // a plain click on the background (not a drag that turns the 3D logo)
  if (!frameDown) return;
  const still = Math.hypot(e.clientX - frameDown[0], e.clientY - frameDown[1]) < 5; frameDown = null;
  if (!still || !clips.length) return;
  showHome();
});

/* ---------- ask before leaving the page ---------- */
let leaving = false;
const hasProject = () => clips.length || emptyLen || objects.length || layers.length || bgSegs.length;
function closeAsk(){ $('ask').hidden = true; }
// ⌘R / Ctrl+R / F5: our own question, with a button that saves and then reloads
window.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('ask').hidden){ closeAsk(); return; }
  const reload = e.key === 'F5' || ((e.metaKey || e.ctrlKey) && e.code === 'KeyR');
  if (!reload || !hasProject()) return;
  e.preventDefault(); document.body.appendChild($('ask'));
  $('askText').textContent = 'Your project is saved first, then the page reloads.';
  $('ask').hidden = false; $('askSave').focus();
}, true);
$('askCancel').onclick = closeAsk;
$('askSave').onclick = async () => {
  $('askText').textContent = 'Saving…';
  saveSettings(); saveObjects(); lsSet(LS + '.clips', JSON.stringify(clipMeta()));
  const ok = saveLayers();
  if (ok === false){ $('askText').textContent = 'Some pictures are too large to save and would be lost. Remove or replace them, then reload.'; return; }
  if (diskOn) await diskSave();
  leaving = true; location.reload();
};
// the reload button and closing the tab: the browser only allows its own "Leave site?" question here
window.addEventListener('beforeunload', e => { if (leaving || !hasProject()) return; e.preventDefault(); e.returnValue = ''; });

/* ---------- the home menu: shown when you click away from everything ---------- */
function syncHome(){
  const done = {h3d: objects.length};                       // the tick from the design: a 3D element is in the project
  document.querySelectorAll('#home .tile').forEach(b => b.classList.toggle('done', !!done[b.id]));
}
function showHome(){
  if (document.body.dataset.screen !== 'editor') return;
  hideCtx(); logoSel = false; if (sel) select(null); selKind = 'none';
  $('libHome').hidden = true; $('shape').hidden = true; $('home').hidden = false; document.body.classList.add('athome'); $('lib').scrollTop = 0;
  syncHome(); renderTimeline();
}
document.querySelector('main').addEventListener('pointerdown', e => {
  if (e.button !== 0 || e.target.closest('#view, .mclip, .bseg, .obar, .ttile, .tlaudio, .tlbass, #tlTrim, #tlFade, #tlRuler, #tlHeadLine, button, input, select, label')) return;
  showHome();
});
const onClipHere = () => { const at = clipAt(tlNow || 0); if (at) selClip = at.i; selKind = 'clip'; renderTimeline(); showCtx('clip'); };
$('h3d').onclick = () => { hideCtx(); closeShape(); };
$('hText').onclick = () => { if (!clips.length && !emptyLen) return; onClipHere(); $('ctxForm').hidden = false; $('ctxValue').focus(); };
$('hImage').onclick = () => { if (!clips.length && !emptyLen) return; onClipHere(); ctxUpload = true; $('ctxImgFile').click(); };
$('hVideo').onclick = () => { const f = $('mediaFile'), all = f.accept, back = () => { f.accept = all; }; f.accept = 'video/*';
  f.addEventListener('change', back, {once: true}); f.addEventListener('cancel', back, {once: true}); f.click(); };
$('hMusic').onclick = () => $('audFile').click();
$('hFx').onclick = () => { hideCtx(); $('home').hidden = true; document.body.classList.add('fxonly'); $('lib').scrollTop = 0; };
$('fxBack').onclick = () => showHome();
let testWanted = false;
$('xTest').onclick = () => $('eTest').onclick();
$('eTest').onclick = () => { if ($('eMov').disabled) return; testWanted = true; mp4Wanted = false; $('eMov').onclick(); setStatus('Test export: small and rough on purpose (540 px), with the sound - to check how the music sits on the picture.'); };
$('xMov').onclick = () => { mp4Wanted = false; $('eMov').onclick(); };
$('xMp4').onclick = () => { if ($('eMov').disabled) return; mp4Wanted = true; $('eMov').onclick(); };
$('xGif').onclick = () => $('eGif').onclick();
$('newProject').onclick = () => $('reset').onclick();

/* ---------- 3D objects ---------- */
// objects: {id, name, src (data URL), from, to, img, model}. One is on screen at a time: the one whose bar covers the playhead.
const objReg = new Map();
const objectsAt = t => objects.filter(o => t >= o.from - 1e-6 && t < o.to - 1e-6 || (t >= tlTotal() - 1e-3 && o.to >= tlTotal() - 1e-3)).sort((a, b) => (a.lane || 0) - (b.lane || 0));   // everything on screen at second t, back to front
const objectAt = t => objects.find(o => t >= o.from - 1e-6 && t < o.to - 1e-6) || (t >= tlTotal() - 1e-3 ? objects.find(o => o.to >= tlTotal() - 1e-3) : null) || null;
function activateModels(list, main){               // put these 3D objects on screen (layered); main = the one the editor handles are for
  let added = false;
  for (const m of sceneModels) if (!list.includes(m)) scene.remove(m);
  for (const m of list) if (!m.parent){ scene.add(m); added = true; }
  sceneModels = list; model = main || list[0] || null;
  if (added){ setSceneEnv(scene.environment); applyLighting(); }
}
function dropModel(m){ if (!m) return; scene.remove(m); sceneModels = sceneModels.filter(x => x !== m); if (model === m) model = sceneModels[0] || null; }
function layerPose(L, t, e){                       // keyframes of a picture / text: where it is, how big, how see-through at second t
  const s = L.shots; if (!s || !s.length) return null;
  if (t <= s[0].t) return s[0]; const z = s[s.length - 1]; if (t >= z.t) return z;
  let i = 0; while (i < s.length - 2 && t >= s[i + 1].t) i++;
  const a = s[i], b = s[i + 1], w = e((t - a.t) / Math.max(1e-6, b.t - a.t)), k = q => a[q] + (b[q] - a[q]) * w;
  return {ox: k('ox'), oy: k('oy'), size: k('size'), op: k('op')};
}
function applyLayerShots(t){
  const e = EASE[$('ease').value] || EASE.linear;
  for (const L of layers){
    if (!L.shotsOn || !L.shots || !L.shots.length) continue;
    if ((ovlDrag && ovlDrag.L === L) || (ovlResize && ovlResize.L === L)) continue;
    const p = layerPose(L, t, e); if (!p) continue;
    if (Math.abs(p.ox - L.ox) + Math.abs(p.oy - L.oy) + Math.abs(p.size - L.size) + Math.abs(p.op - L.op) < 1e-6) continue;
    L.ox = p.ox; L.oy = p.oy; L.size = p.size; L.op = p.op; layoutLayer(L);
    if (L === sel) refreshBox();
  }
}
function keyLayer(L, extra){                       // save / update the keyframe at the playhead from how the tile looks right now
  L.shots = L.shots || []; const t = Math.round((tlNow || 0) * 100) / 100;
  let s = L.shots.find(x => Math.abs(x.t - t) < .12);
  if (!s){ s = {t}; L.shots.push(s); }
  Object.assign(s, {ox: L.ox, oy: L.oy, size: L.size, op: L.op}, extra); L.shots.sort((a, b) => a.t - b.t);
  saveLayers(); renderTracks(); renderLayerShots(); return s;
}
function renderLayerShots(){
  const box = $('ctxShotList'); if (!box) return; box.textContent = '';
  const L = sel; $('ctxShotsOn').checked = !!(L && L.shotsOn); $('ctxShotsBox').hidden = !(L && L.shotsOn); if (!L || !L.shots) return;
  L.shots.forEach((s, i) => {
    const row = document.createElement('div'); row.className = 'prow'; const sp = document.createElement('span'); sp.textContent = `Keyframe ${i + 1} · ${mmss(s.t)}`;
    const x = document.createElement('b'); x.textContent = '×'; x.title = 'Delete this keyframe';
    x.onclick = ev => { ev.stopPropagation(); L.shots.splice(i, 1); saveLayers(); renderTracks(); renderLayerShots(); };
    row.onclick = () => tlSeek(s.t); row.append(sp, x); box.appendChild(row);
  });
}
function layerPinDrag(ev, L, s, from, to){
  ev.preventDefault(); ev.stopPropagation(); selKind = 'text'; if (L !== sel) select(L);
  const now = performance.now();
  if (lastPin.item === s && now - lastPin.at < 400){ L.shots.splice(L.shots.indexOf(s), 1); lastPin = {item: null, at: 0}; saveLayers(); renderTracks(); renderLayerShots(); return; }
  lastPin = {item: s, at: now}; pickPin(ev, s, () => { const i = L.shots.indexOf(s); if (i < 0) return false; L.shots.splice(i, 1); saveLayers(); renderTracks(); renderLayerShots(); syncScene(tlNow || 0); return true; });
  const x0 = ev.clientX; let moved = false;
  dragWindow(e2 => {
    if (!moved && Math.abs(e2.clientX - x0) < 4) return; moved = true;
    s.t = Math.round(clamp(canvasT(e2.clientX), from, to) * 10) / 10; renderTracks();
  }, () => { if (moved){ L.shots.sort((a, b) => a.t - b.t); saveLayers(); renderTracks(); renderLayerShots(); syncScene(tlNow || 0); } else tlSeek(s.t); });
}
function syncScene(t, exporting){                  // put the right media and 3D object on screen for second t
  applyLayerShots(t);
  const at = clips.length ? clipAt(t) : null;
  setActiveMedia(at ? at.clip.m || null : null);
  blackOv.style.display = at && at.clip.kind === 'black' ? 'block' : 'none';
  if (vid && at){ applyFit(vid.el, at.clip.fit); const bm = at.clip.blend || ''; vid.el.style.mixBlendMode = bm; if (bgTexCv) bgTexCv.style.mixBlendMode = bm; }
  const bs = bgAt(t); bgNow = bs && bs.kind === 'color' ? bs.color : at && at.clip.kind === 'color' ? at.clip.color : null;
  bgImgNow = bs && bs.kind === 'image' ? bgImage(bs) : null;
  view.style.background = bgNow || $('bgc').value;
  if ((bgPhoto.dataset.u || '') !== (bs && bs.kind === 'image' ? bs.id : '')){ bgPhoto.dataset.u = bs && bs.kind === 'image' ? bs.id : ''; if (bgImgNow) bgPhoto.src = bs.url; }
  bgPhoto.style.display = bgImgNow ? 'block' : 'none';
  const act = objectsAt(t), o = act.find(x => x.id === selObj) || act.find(x => !x.lane) || act[0] || null;
  activateModels(act.map(x => x.model).filter(Boolean), o ? o.model || null : null);
  back3d = !!(o && o.back); renderer.domElement.style.zIndex = back3d ? '0' : '';      // a logo sent "behind the pictures" goes under the layers
  if (exporting || !vid || !vid.isVideo) return;
  const el = vid.el, want = mediaTime(at.clip, at.local), rate = Math.min(16, clipSpeed(at.clip));
  if ((tlPlaying || rec) && !$('vidRev').checked){
    if (el.playbackRate !== rate) try { el.playbackRate = rate; } catch (e) {}
    if (el.paused) el.play().catch(() => {});
    if (!el.seeking && Math.abs(el.currentTime - want) > .3 * rate) el.currentTime = want;
  } else {
    if (!el.paused) el.pause();
    if (!el.seeking && Math.abs(el.currentTime - want) > .04) el.currentTime = want;
  }
}

/* ---------- saving clips and objects ---------- */
const clipMeta = () => clips.map(c => ({id: c.id, kind: c.kind, name: c.name, dur: c.dur, cut: c.cut, color: c.color, fit: c.fit, blend: c.blend, tail: c.tail}));
const objMeta = () => objects.map(o => ({id: o.id, name: o.name, src: o.src, preset: o.preset, from: o.from, to: o.to, size: o.size || 100, px: o.px || 0, py: o.py || 0, bg: o.bg, back: o.back, shotsOn: !!o.shotsOn, shots: o.shots || [], holds: o.holds || [], tex: o.tex, lane: o.lane || 0, turn: o.turn, bass: o.bass, bassAmt: o.bassAmt}));
function saveClips(){ lsSet(LS + '.clips', JSON.stringify(clipMeta())); histPush(); }
function saveObjects(){ if (!lsSet(LS + '.objects', JSON.stringify(objMeta()))) setStatus('The 3D object images are too large to keep in the browser.'); histPush(); }
async function keepBlob(id, blob, name){
  try { await idb.put('media:' + id, {blob, name, type: blob.type || ''}); } catch (e) { setStatus('This file is too big to keep in the browser — it will not come back after a reload.'); }
  if (diskOn) diskPutMedia(id, blob, name).catch(() => setDiskNote('error'));
}
function retime(oldT){                             // the video got longer / shorter: keep object bars inside it
  const T = tlTotal();
  if (objects.length === 1 && objects[0].from < .05 && objects[0].to >= oldT - .05) objects[0].to = T;
  objects.forEach(o => { o.to = Math.min(o.to, T); o.from = Math.min(o.from, Math.max(0, o.to - .2)); });
  objects = objects.filter(o => o.to - o.from > .05);
  layers.forEach(L => { if (L.tTo != null && L.tTo >= T - 1e-6) L.tTo = null; if ((L.tFrom || 0) > T - .2) L.tFrom = Math.max(0, T - 1); });
}
async function addMedia(files){
  const list = [...files].filter(f => isVideoFile(f) || isImageFile(f));
  if (!list.length){ if (files.length) setStatus('Please choose images or videos.'); return; }
  const oldT = clips.length ? tlTotal() : 0; let added = 0;
  for (const f of list){
    setStatus('Loading ' + f.name + '…');
    const id = uid();
    try {
      const m = await makeMedia(id, f, f.name);
      const prev = clips[clips.length - 1], gap = prev ? prev.tail || 0 : emptyLen; if (prev) prev.tail = 0; else setEmptyLen(0);      // a new clip fills the empty tail first
      const nc = {id, kind: m.isVideo ? 'video' : 'image', name: f.name, dur: m.isVideo ? Math.round(m.duration * 100) / 100 : 4, m};
      if (gap > nc.dur) nc.tail = Math.round((gap - nc.dur) * 1000) / 1000;
      clips.push(nc);
      added++; keepBlob(id, f, f.name);
    } catch (err){ console.warn(err); setStatus('Could not read ' + f.name); }
  }
  if (!added) return;
  if (oldT) retime(oldT);
  selClip = clips.length - 1; rIdx = selClip;
  saveClips(); saveObjects(); renderTimeline(); renderRatio();
  setStatus(`${added} added to the timeline.`);
  if (document.body.dataset.screen === 'start') showScreen('ratio');
}
function addBlack(){
  const i = clips.length ? clamp(selClip, 0, clips.length - 1) + 1 : 0;
  clips.splice(i, 0, {id: uid(), kind: 'black', name: 'Black', dur: 1, m: null}); selClip = i; selKind = 'clip'; saveClips(); renderTimeline();
}
/* ---------- background row: colours / photos that sit behind the clips, each for its own seconds ---------- */
let clipMulti = new Set();                       // several clips picked with Shift / ⌘ / Ctrl-click or a drag box
let bgSegs = [], selBg = null, bgImgNow = null; const bgImgs = new Map();
const bgAt = t => { let r = null; for (const s of bgSegs) if (t >= s.from - 1e-6 && t < s.to - 1e-6) r = s; return r; };
function saveBg(){ lsSet(LS + '.bgsegs', JSON.stringify(bgSegs.map(s => ({id: s.id, kind: s.kind, color: s.color, url: s.url, name: s.name, from: s.from, to: s.to})))); }
function bgImage(s){ if (!bgImgs.has(s.id)){ const im = new Image(); im.src = s.url; bgImgs.set(s.id, im); } return bgImgs.get(s.id); }
function addBgSeg(extra){
  const T = tlTotal() || 4; let from = Math.min(Math.round(tlNow * 10) / 10, Math.max(0, T - .5)), to = Math.min(T, from + 2);
  const hit = bgAt(from + .01); if (hit){ from = hit.to; to = Math.min(T, from + 2); }      // start after the one that is already there
  if (to - from < 1.5) from = Math.max(0, to - 2);
  const s = {id: uid(), kind: 'color', color: '#2d6cdf', from, to, ...extra}; bgSegs.push(s); selBg = s.id; selKind = 'bg';
  saveBg(); renderBgTrack(); syncScene(tlNow || 0);
}
$('tlAddColor').onclick = () => addBgSeg({});
$('tlAddBgPhoto').onclick = () => $('bgFile').click();
$('bgFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const small = await shrinkImage(f), url = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(small); });
  addBgSeg({kind: 'image', url, name: f.name});
};
function renderBgTrack(){
  const row = $('tlBgRow'); if (!row) return; row.textContent = ''; const T = tlTotal() || 1;
  row.classList.toggle('empty', !bgSegs.length);
  if (!bgSegs.length){ row.textContent = '▦ Background: + BG color or + BG photo'; return; }
  bgSegs.forEach(s => {
    const to = Math.min(s.to, T); if (s.from >= T) return;
    const el = document.createElement('div'); el.className = 'bseg' + (selKind === 'bg' && s.id === selBg ? ' on' : '');
    el.style.left = `calc(${s.from / T * 100}% + 1px)`; el.style.width = `calc(${(to - s.from) / T * 100}% - 2px)`;
    el.title = `${s.kind === 'image' ? s.name || 'Photo' : 'Colour'} · ${s.from.toFixed(1)} – ${to.toFixed(1)} s`;
    if (s.kind === 'image') el.style.background = `center/cover url(${s.url})`; else el.style.background = s.color;
    if (s.kind === 'color'){
      const pick = document.createElement('input'); pick.type = 'color'; pick.value = s.color; pick.dataset.nosave = '1'; pick.title = 'Colour';
      pick.onpointerdown = ev => { ev.stopPropagation(); selBg = s.id; selKind = 'bg'; };
      pick.oninput = () => { s.color = pick.value; el.style.background = s.color; syncScene(tlNow || 0); saveBg(); };
      el.appendChild(pick);
    }
    const hl = document.createElement('i'), hr = document.createElement('i'); hl.className = 'h l'; hr.className = 'h r'; el.append(hl, hr);
    el.onpointerdown = ev => {
      if (ev.target.tagName === 'INPUT') return; ev.preventDefault();
      selBg = s.id; selKind = 'bg'; const mode = ev.target === hl ? 'l' : ev.target === hr ? 'r' : 'm';
      const W = $('tlCanvas').clientWidth || 1, x0 = ev.clientX, f0 = s.from, t0 = s.to; let moved = false;
      dragWindow(e2 => {
        const d = (e2.clientX - x0) / W * T; if (Math.abs(e2.clientX - x0) > 2) moved = true;
        const free = !clips.length;                                       // no clips: the background bar sets the length of the whole project
        const ex = new Set([s]);
        if (mode === 'm'){ const len = t0 - f0, f = clamp(f0 + moveSnap(d, f0, t0, ex), 0, Math.max(0, T - len)); s.from = f; s.to = f + len; }
        else if (mode === 'l') s.from = clamp(edgeSnap(f0 + d, ex), 0, t0 - .3);
        else s.to = clamp(edgeSnap(t0 + d, ex), f0 + .3, free ? 600 : T);
        if (free && mode === 'r'){ setEmptyLen(Math.max(1, ...bgSegs.map(b => b.to))); renderTimeline(); return; }
        renderBgTrack(); syncScene(tlNow || 0);
      }, () => { saveBg(); });
      renderBgTrack();
    };
    row.appendChild(el);
  });
}
function removeBgSeg(id){ bgSegs = bgSegs.filter(s => s.id !== id); bgImgs.delete(id); selBg = null; selKind = null; saveBg(); renderBgTrack(); syncScene(tlNow || 0); }
function deleteClip(i){
  if (!clips[i]) return;
  const oldT = tlTotal(); clips.splice(i, 1); clips.forEach(c => c.tail = 0);
  if (clips.length) clips[clips.length - 1].tail = Math.max(0, Math.round((oldT - clipsLen()) * 1000) / 1000); else setEmptyLen(Math.round(oldT * 1000) / 1000);   // the timeline keeps its length
  selClip = clamp(i - 1, 0, clips.length - 1); rIdx = 0; retime(oldT);
  saveClips(); saveObjects(); renderTimeline(); renderRatio();
}

const loadImg = src => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; });
async function logoDataURL(f){                     // keep SVG as it is; shrink big bitmaps
  const url = await readDataURL(f); if (!url) return null;
  if (f.type === 'image/svg+xml') return url;
  const im = await loadImg(url), s = Math.min(1, 1200 / Math.max(im.width, im.height));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(im.width * s)); c.height = Math.max(1, Math.round(im.height * s));
  c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
  return c.toDataURL(f.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', .92);
}
function freeSpan(){                               // where a new object's bar goes: the first free stretch, else half of the longest bar
  const T = tlTotal(), list = objects.filter(o => !o.lane).sort((a, b) => a.from - b.from);
  let at = 0;
  for (const o of list){ if (o.from - at > .4) return [at, o.from]; at = Math.max(at, o.to); }
  if (T - at > .4) return [at, T];
  if (!list.length) return [0, T];
  const big = list.sort((a, b) => (b.to - b.from) - (a.to - a.from))[0], mid = Math.round((big.from + big.to) * 5) / 10, end = big.to;
  big.to = mid; return [mid, end];
}
/* ---------- premade 3D elements: always spinning in the library, one click puts one on the video ---------- */
function fxExtrude(shape, depth, bevel){
  const g = new THREE.ExtrudeGeometry([shape], {depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * .7, bevelSegments: 12, curveSegments: 32});
  g.center(); return toCreasedNormals(g, .9);
}
function fxMat(env, p){
  const m = new THREE.MeshPhysicalMaterial(Object.assign({metalness: 1, roughness: .08, clearcoat: 1, clearcoatRoughness: .03, envMap: env}, p));
  m.userData.envBase = p.envMapIntensity || 1.2; m.envMapIntensity = m.userData.envBase; return m;
}
const FX = {
  heart: {name: 'Glossy heart', make: env => {
    const h = new THREE.Shape(); h.moveTo(0, -1);
    h.bezierCurveTo(-.25, -.72, -1.2, -.2, -1.2, .42); h.bezierCurveTo(-1.2, 1.1, -.3, 1.25, 0, .62);
    h.bezierCurveTo(.3, 1.25, 1.2, 1.1, 1.2, .42); h.bezierCurveTo(1.2, -.2, .25, -.72, 0, -1);
    return [new THREE.Mesh(fxExtrude(h, .15, .34), fxMat(env, {color: 0xd4142a, metalness: .55, roughness: .12}))];
  }},
  star: {name: 'Gold star', make: env => {
    const h = new THREE.Shape();
    for (let i = 0; i < 10; i++){ const a = Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? .55 : 1.25; h[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r); }
    return [new THREE.Mesh(fxExtrude(h, .2, .16), fxMat(env, {color: 0xffc23c}))];
  }},
  sparkle: {name: 'Chrome sparkle', make: env => {
    const h = new THREE.Shape(); h.moveTo(0, 1.4); h.quadraticCurveTo(.12, .12, 1.4, 0); h.quadraticCurveTo(.12, -.12, 0, -1.4); h.quadraticCurveTo(-.12, -.12, -1.4, 0); h.quadraticCurveTo(-.12, .12, 0, 1.4);
    return [new THREE.Mesh(fxExtrude(h, .08, .14), fxMat(env, {color: 0xeef2ff, roughness: .02, envMapIntensity: 1.6}))];
  }},
  disco: {name: 'Disco ball', make: env => [new THREE.Mesh(new THREE.SphereGeometry(1, 28, 20), fxMat(env, {color: 0xdfe6ff, roughness: .06, flatShading: true, envMapIntensity: 1.8}))]},
  knot: {name: 'Holo knot', make: env => [new THREE.Mesh(new THREE.TorusKnotGeometry(.8, .27, 220, 32), fxMat(env, {color: 0x9db4ff, roughness: .1, iridescence: 1, iridescenceIOR: 1.8, iridescenceThicknessRange: [200, 700]}))]},
  flower: {name: 'Balloon flower', make: env => {
    const petal = fxMat(env, {color: 0xff5fb2, metalness: .5, roughness: .14}), out = [];
    for (let i = 0; i < 6; i++){ const a = i * Math.PI / 3, p = new THREE.Mesh(new THREE.SphereGeometry(.55, 40, 28), petal); p.position.set(Math.cos(a) * .78, Math.sin(a) * .78, 0); p.scale.z = .65; out.push(p); }
    const c = new THREE.Mesh(new THREE.SphereGeometry(.46, 40, 28), fxMat(env, {color: 0xffd23f, metalness: .6, roughness: .12})); c.position.z = .22; out.push(c);
    return out;
  }},
};
function fxGroup(key, env){                          // centred, and as big as a logo
  const inner = new THREE.Group(); FX[key].make(env).forEach(m => inner.add(m));
  const box = new THREE.Box3().setFromObject(inner), size = box.getSize(new THREE.Vector3());
  inner.position.sub(box.getCenter(new THREE.Vector3()));
  const holder = new THREE.Group(); holder.add(inner);
  const base = 3.2 / Math.max(size.x, size.y); holder.scale.setScalar(base); holder.userData.base = base;
  return holder;
}
function buildPreset(obj){
  const holder = fxGroup(obj.preset, scene.environment);
  holder.userData.owner = obj;
  holder.userData.box = new THREE.Box3().setFromObject(holder); holder.userData.box.min.divideScalar(holder.userData.base); holder.userData.box.max.divideScalar(holder.userData.base);
  holder.traverse(o => { if (o.isMesh) o.material.envMapIntensity = o.material.userData.envBase * (+$('envI').value); });
  const old = obj.model;
  dropModel(old);
  if (old) old.traverse(o => { if (o.isMesh){ o.geometry.dispose(); o.material.dispose(); } });
  obj.model = holder;
}
function buildLibrary(){                             // the animated boxes: 36 rendered frames each, played in a loop
  const box = $('slots'); box.textContent = '';
  let r = null, env = null;
  try {
    r = new THREE.WebGLRenderer({antialias: true, alpha: true, preserveDrawingBuffer: true}); r.setSize(128, 128, false); r.toneMapping = THREE.ACESFilmicToneMapping;
    env = new THREE.PMREMGenerator(r).fromScene(makeEnvScene('strips', new THREE.Color(0xffffff), 0), .02).texture;
  } catch (e){ console.warn('element previews failed', e); }
  const cam = new THREE.PerspectiveCamera(30, 1, .1, 50); cam.position.set(0, 0, 8);
  for (const key in FX){
    const b = document.createElement('div'); b.className = 'slot fx'; b.title = FX[key].name; b.dataset.fx = key; b.onclick = () => addPreset(key);
    if (env){
      const sc = new THREE.Scene(), g = fxGroup(key, env), l = new THREE.DirectionalLight(0xffffff, 1.5); l.position.set(2, 3, 4); sc.add(g, l); g.rotation.x = .15;
      const sheet = document.createElement('canvas'); sheet.width = 128 * 36; sheet.height = 128; const x = sheet.getContext('2d');
      for (let k = 0; k < 36; k++){ g.rotation.y = k / 36 * Math.PI * 2; r.render(sc, cam); x.drawImage(r.domElement, k * 128, 0); }
      const i = document.createElement('i'); i.style.backgroundImage = `url(${sheet.toDataURL()})`; b.appendChild(i);
      g.traverse(o => { if (o.isMesh){ o.geometry.dispose(); o.material.dispose(); } });
    } else b.textContent = FX[key].name;
    box.appendChild(b);
  }
  if (r){ r.dispose(); r.forceContextLoss(); }
}
function placeObject(o){                              // add to the timeline, select it, open its editor
  let [from, to] = freeSpan();
  if (!objects.length){ from = 0; to = tlTotal(); }
  o.from = from; o.to = to;
  if (!o.preset) o.bg = {rmbg: true, tol: +$('tol').defaultValue || 18, invert: false};      // Remove bg / tolerance / Invert belong to this one object
  objects.push(o); objReg.set(o.id, o); selObj = o.id; selKind = 'object';
  build(o); tlSeek(from + Math.min(.01, (to - from) / 2)); saveObjects(); renderTimeline(); openShape();
}
function addPreset(key){
  if (!clips.length && !emptyLen){ setStatus('Add an image or a video first.'); return; }
  placeObject({id: uid(), name: FX[key].name, preset: key, model: null});
}
async function addObject(file){
  if (!isImageFile(file)){ setStatus('Choose an SVG or PNG to turn into a 3D object.'); return; }
  try {
    const src = await logoDataURL(file), img = await loadImg(src);
    placeObject({id: uid(), name: file.name || 'object', src, img, model: null});
  } catch (e){ console.warn(e); setStatus('Could not read that image.'); }
}
async function replaceObjectImage(o, file){                 // swap the picture of an existing 3D object - timing, size, shots, material, lighting all stay
  if (!isImageFile(file)){ setStatus('Drop an SVG or PNG to swap the 3D shape.'); return; }
  try {
    const src = await logoDataURL(file), img = await loadImg(src);
    o.src = src; o.img = img; o.name = file.name || o.name; delete o.preset;
    selObj = o.id; selKind = 'object'; build(o); saveObjects(); renderTimeline(); syncShape(); syncScene(tlNow || 0);
    setStatus('Swapped the 3D shape - all your settings stayed.');
  } catch (e){ console.warn(e); setStatus('Could not read that image.'); }
}
function removeObject(id){
  const o = objects.find(x => x.id === id); if (!o) return;
  dropModel(o.model);
  objects = objects.filter(x => x !== o); if (selObj === id) selObj = null;
  saveObjects(); renderTimeline();
  if (!objects.length) closeShape(); else syncShape();
}
function selectObject(o){ selObj = o.id; selKind = 'object'; const t = tlNow || 0; if (t < o.from || t >= o.to) tlSeek(o.from + .001); renderTimeline(); }
function renderSlots(){}                          // the library boxes are built once (buildLibrary)
$('createBtn').onclick = () => $('file').click();
$('file').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; for (const f of fs) await addObject(f); };

/* ---------- timeline ---------- */
const fmtClock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
function dragWindow(move, up){
  const end = e => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); if (up) up(e); };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
}
// Magnetic edges: while you drag a tile / bar on the timeline its start or end jumps onto the start or end of anything else
// (other tiles, objects, background bars, clips, hits), the playhead, 0 and the end. A thin line shows what it stuck to.
function tlEdges(excl){
  const e = [0, tlTotal(), tlNow || 0]; let acc = 0;
  clips.forEach(c => { e.push(acc); acc += c.dur || 0; e.push(acc); });
  const T = tlTotal();
  layers.forEach(L => { if (!excl.has(L)){ e.push(L.tFrom || 0); e.push(L.tTo == null ? T : L.tTo); } });
  objects.forEach(o => { if (!excl.has(o)){ e.push(o.from); e.push(o.to); } });
  bgSegs.forEach(b => { if (!excl.has(b)){ e.push(b.from); e.push(b.to); } });
  bassFx.hits.forEach(h => { if (!excl.has(h)){ e.push(h.t); e.push(h.t + h.d); } });
  return e.filter(x => isFinite(x));
}
function snapLine(t){
  let ln = document.getElementById('tlSnapLine');
  if (t == null){ if (ln) ln.style.display = 'none'; return; }
  const cv = $('tlCanvas'); if (!ln){ ln = document.createElement('div'); ln.id = 'tlSnapLine'; ln.style.cssText = 'position:absolute;top:0;bottom:0;width:0;border-left:1px solid #ffd54a;pointer-events:none;z-index:30'; cv.appendChild(ln); }
  ln.style.display = 'block'; ln.style.left = t / (tlTotal() || 1) * 100 + '%';
}
window.addEventListener('pointerup', () => snapLine(null), true);
function nearEdge(v, edges){ const W = $('tlCanvas').clientWidth || 1, lim = 9 / W * (tlTotal() || 1); let b = null; for (const x of edges) if (Math.abs(x - v) <= lim && (b === null || Math.abs(x - v) < Math.abs(b - v))) b = x; return b; }
function edgeSnap(v, excl){ const b = nearEdge(v, tlEdges(excl)); snapLine(b); return b !== null ? b : Math.round(v * 10) / 10; }
function moveSnap(dt, f, t, excl){                          // dragging a whole bar: whichever of its two ends is closest to an edge wins
  const E = tlEdges(excl), a = nearEdge(f + dt, E), b = nearEdge(t + dt, E);
  const da = a === null ? null : a - (f + dt), db = b === null ? null : b - (t + dt);
  if (da === null && db === null){ snapLine(null); return Math.round(dt * 10) / 10; }
  const useA = db === null || (da !== null && Math.abs(da) <= Math.abs(db));
  snapLine(useA ? a : b); return dt + (useA ? da : db);
}
const canvasT = x => { const r = $('tlCanvas').getBoundingClientRect(); return clamp((x - r.left) / r.width, 0, 1) * tlTotal(); };
const PPS = 32;                                        // pixels per second at normal zoom
const tlH0 = lsGet(LS + '.tlh'); if (tlH0) $('tlDock').style.height = tlH0 + 'px';
$('tlResize').addEventListener('pointerdown', e => {                // drag the bar above the timeline to make it taller / shorter
  if (e.button !== 0) return; e.preventDefault(); const dock = $('tlDock'), y0 = e.clientY, h0 = dock.getBoundingClientRect().height;
  dragWindow(e2 => { const hh = Math.round(clamp(h0 + (y0 - e2.clientY), 90, innerHeight * .8)); dock.style.height = hh + 'px'; window.dispatchEvent(new Event('resize')); },
    () => { lsSet(LS + '.tlh', String(Math.round(dock.getBoundingClientRect().height))); });
});
$('tlResize').addEventListener('dblclick', () => { $('tlDock').style.height = ''; lsDel(LS + '.tlh'); window.dispatchEvent(new Event('resize')); });
const bassSel = new Set();                                        // the bars picked on the Bass hits row (they move / stretch together)
function renderBass(){
  const row = $('tlBass'); if (!row) return; row.textContent = ''; const T = tlTotal() || 1;
  row.classList.toggle('on', bassFx.on);
  if (!bassFx.hits.length) row.textContent = '● Bass hits - click to add a hit, drag a box to select several (then move them with the ← → keys)';
  bassFx.hits.forEach(h => {
    if (h.t > T) return;
    const d = document.createElement('div'); d.className = 'bbar' + (bassSel.has(h) ? ' sel' : ''); d.style.left = h.t / T * 100 + '%'; d.style.width = `max(14px, ${h.d / T * 100}%)`; d.title = h.t.toFixed(2) + ' s · ' + h.d.toFixed(2) + ' s long - drag to move, drag the right edge to stretch, double-click to delete';
    const rz = document.createElement('i'); d.appendChild(rz);
    d.onpointerdown = ev => {
      ev.preventDefault(); ev.stopPropagation(); const now = performance.now(), edge = ev.target === rz;
      if (d._last && now - d._last < 400){ bassFx.hits.splice(bassFx.hits.indexOf(h), 1); saveBass(); histPush(); renderBass(); syncScene(tlNow || 0); return; }
      d._last = now;
      if (ev.shiftKey || ev.metaKey || ev.ctrlKey){ if (bassSel.has(h)) bassSel.delete(h); else bassSel.add(h); renderBass(); return; }
      if (!bassSel.has(h)){ bassSel.clear(); bassSel.add(h); renderBass(); return renderBassDrag(ev, h, edge); }
      renderBassDrag(ev, h, edge);
    };
    row.appendChild(d);
  });
}
function renderBassDrag(ev, h, edge){                              // move (or stretch) every picked bar together
  const T = tlTotal() || 1, group = bassSel.has(h) ? [...bassSel] : [h], start = group.map(g => [g, g.t, g.d]), x0 = canvasT(ev.clientX); let moved = false; tlSeek(h.t + .1);
  const minT = Math.min(...start.map(s => s[1]));
  dragWindow(e2 => { moved = true; let dx = canvasT(e2.clientX) - x0;
    if (!edge) dx = Math.max(dx, -minT);
    for (const [g, t0, d0] of start){ if (edge) g.d = Math.max(.05, Math.round((d0 + dx) * 20) / 20); else g.t = Math.round((t0 + dx) * 20) / 20; }
    tlSeek(edge ? h.t + h.d : h.t + .1); renderBass(); },
    () => { if (moved){ bassFx.hits.sort((a, b) => a.t - b.t); saveBass(); histPush(); renderBass(); } });
}
function addBassHit(t, len){ t = Math.round(t * 20) / 20; if (!bassFx.on){ bassFx.on = true; syncBassUi(); } let h = bassFx.hits.find(x => Math.abs(x.t - t) < .04); if (!h){ h = {t, d: len || .4}; bassFx.hits.push(h); } bassFx.hits.sort((a, b) => a.t - b.t); saveBass(); histPush(); renderBass(); tlSeek(t + .1); return h; }
function syncBassUi(){
  $('bxOn').checked = bassFx.on; $('bxTexOn').checked = bassFx.texOn;
  for (const [id, k] of [['bxZoom', 'zoom'], ['bxDist', 'dist'], ['bxSmooth', 'smooth'], ['bxBpm', 'bpm'], ['bxTexX', 'texX'], ['bxTexY', 'texY'], ['bxTexR', 'texR']]){ $(id).value = bassFx[k]; $(id).parentElement.querySelector('output').textContent = bassFx[k]; }
  renderBass();
}
$('bxTexOn').addEventListener('change', e => { bassFx.texOn = e.target.checked; saveBass(); syncScene(tlNow || 0); });
$('bxOn').addEventListener('change', e => { bassFx.on = e.target.checked; saveBass(); histPush(); renderBass(); syncScene(tlNow || 0); });
for (const [id, k] of [['bxZoom', 'zoom'], ['bxDist', 'dist'], ['bxSmooth', 'smooth'], ['bxBpm', 'bpm'], ['bxTexX', 'texX'], ['bxTexY', 'texY'], ['bxTexR', 'texR']]) $(id).addEventListener('input', e => { bassFx[k] = +e.target.value; e.target.parentElement.querySelector('output').textContent = e.target.value; saveBass(); syncScene(tlNow || 0); });
$('bxAdd').onclick = () => addBassHit(tlNow || 0);
$('bxFill').onclick = () => { const step = 60 / bassFx.bpm, T = tlTotal(), off = tlNow || 0; bassFx.on = true; const have = new Set(bassFx.hits.map(h => Math.round(h.t * 20))); for (let t = off % step; t <= T; t += step) if (!have.has(Math.round(t * 20))){ have.add(Math.round(t * 20)); bassFx.hits.push({t: Math.round(t * 20) / 20, d: Math.min(.4, step * .5)}); } bassFx.hits.sort((a, b) => a.t - b.t); syncBassUi(); saveBass(); histPush(); syncScene(tlNow || 0); };
$('bxStop').onclick = () => { const ts = [...bassSel].map(h => h.t); if (!ts.length){ setStatus('First click a bass bar on the Bass hits row (the one the texts should stop on).'); return; } bassFx.stopFrom = Math.min(...ts); saveBass(); setStatus('From ' + bassFx.stopFrom.toFixed(2) + ' s only the 3D logo answers the bass - texts, pictures and the background stand still.'); syncScene(tlNow || 0); };
$('bxOnly').onclick = () => { if (!bassSel.size){ setStatus('First click the bass bar(s) the texts should answer to (Shift+click for several).'); return; } for (const x of bassFx.hits){ if (bassSel.has(x)) x.pick = true; else delete x.pick; } bassFx.textsOnly = true; saveBass(); renderBass(); syncScene(tlNow || 0); setStatus('Texts, pictures and the background now answer only the ' + bassSel.size + ' picked hit(s). The 3D logo still answers every hit.'); };
$('bxStopOff').onclick = () => { delete bassFx.stopFrom; delete bassFx.textsOnly; for (const x of bassFx.hits) delete x.pick; saveBass(); setStatus('Texts, pictures and the background answer every bass hit again.'); syncScene(tlNow || 0); };
const setDir = dir => () => { if (!bassSel.size){ setStatus('First click the bass bar(s) on the Bass hits row.'); return; } for (const x of bassSel){ if (dir) x.dir = dir; else { delete x.dir; delete x.dip; } } saveBass(); renderBass(); syncScene(tlNow || 0); setStatus(dir === 'h' ? 'The picked hit(s) now stretch sideways.' : dir === 'v' ? 'The picked hit(s) now stretch up / down.' : 'The picked hit(s) pick their direction by themselves again.'); };
$('bxDip').onclick = () => { if (!bassSel.size){ setStatus('First click the long bass bar on the Bass hits row.'); return; } for (const x of bassSel){ x.dir = 'h'; x.dip = .6; } saveBass(); renderBass(); syncScene(tlNow || 0); setStatus('The picked hit(s): strong sideways at the start, softer in the middle, strong again at the end.'); };
$('bxDirH').onclick = setDir('h'); $('bxDirV').onclick = setDir('v'); $('bxDirAuto').onclick = setDir(null);
$('bxSelAll').onclick = () => { bassFx.hits.forEach(h => bassSel.add(h)); renderBass(); };
$('tlBass').addEventListener('pointerenter', () => bassHover = true); $('tlBass').addEventListener('pointerleave', () => bassHover = false);
let bassHover = false;
document.addEventListener('keydown', e => { if (!bassHover || isTyping(e.target)) return; if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a'){ e.preventDefault(); bassFx.hits.forEach(h => bassSel.add(h)); renderBass(); } else if ((e.key === 'Delete' || e.key === 'Backspace') && bassSel.size){ e.preventDefault(); e.stopImmediatePropagation(); bassFx.hits = bassFx.hits.filter(h => !bassSel.has(h)); bassSel.clear(); saveBass(); histPush(); renderBass(); syncScene(tlNow || 0); } }, true);
$('bxClear').onclick = () => { bassSel.clear(); bassFx.hits = []; saveBass(); histPush(); renderBass(); syncScene(tlNow || 0); };
$('tlBass').addEventListener('pointerdown', e => {                 // click = a hit; drag over the row = a selection box around the bars it touches
  if (e.target !== $('tlBass') || e.button !== 0) return; e.preventDefault(); bassActive = true;
  const add = e.shiftKey || e.metaKey || e.ctrlKey, base = add ? new Set(bassSel) : new Set(), x0 = e.clientX, t0 = canvasT(e.clientX), row = $('tlBass'), rr = row.getBoundingClientRect(); let moved = false, box = null;
  if (!add) bassSel.clear();
  dragWindow(e2 => {
    if (!moved && Math.abs(e2.clientX - x0) < 4) return; moved = true;
    if (!box){ box = document.createElement('div'); box.style.cssText = 'position:absolute;top:0;bottom:0;background:#9d8bff33;border:1px solid #9d8bff;pointer-events:none;z-index:5'; row.appendChild(box); }
    const a = Math.min(x0, e2.clientX), z = Math.max(x0, e2.clientX); box.style.left = a - rr.left + 'px'; box.style.width = z - a + 'px';
    const ta = canvasT(a), tz = canvasT(z); bassSel.clear(); base.forEach(h => bassSel.add(h));
    bassFx.hits.forEach(h => { if (h.t <= tz && h.t + h.d >= ta) bassSel.add(h); });
    row.querySelectorAll('.bbar').forEach((el, i) => { const h = bassFx.hits.filter(q => q.t <= tlTotal())[i]; el.classList.toggle('sel', !!h && bassSel.has(h)); });
  }, () => {
    if (box) box.remove();
    if (moved){ renderBass(); return; }
    const h = addBassHit(t0); bassSel.clear(); bassSel.add(h); renderBass();
  });
});
let bassActive = false;
document.addEventListener('pointerdown', e => { if (!e.target.closest || !e.target.closest('#tlBass')) bassActive = false; }, true);
document.addEventListener('keydown', e => {                          // arrow keys move the picked bars: left / right = 0.05 s, with Shift 0.5 s
  if (!bassSel.size || !(bassActive || bassHover) || isTyping(e.target) || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const step = (e.shiftKey ? .5 : .05) * (e.key === 'ArrowLeft' ? -1 : 1), group = [...bassSel], minT = Math.min(...group.map(h => h.t));
  const dx = Math.max(step, -minT); group.forEach(h => { h.t = Math.round((h.t + dx) * 20) / 20; });
  bassFx.hits.sort((a, b) => a.t - b.t); saveBass(); histPush(); renderBass(); tlSeek(group[0].t + .1);
}, true);
// Arrow keys move what is picked on the picture: pictures / texts (all the ones picked on the timeline together) or the 3D logo.
// 1 % per press, Shift = 5 %. (The bass bars keep the arrows while they are the thing you picked.)
document.addEventListener('keydown', e => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
  if (document.body.dataset.screen !== 'editor' || tlPlaying && false) return;
  const k = e.shiftKey ? .05 : .01, dx = e.key === 'ArrowLeft' ? -k : e.key === 'ArrowRight' ? k : 0, dy = e.key === 'ArrowUp' ? -k : e.key === 'ArrowDown' ? k : 0;
  let group = [];
  if (selKind === 'text' || selKind === 'layer'){ group = tlMulti.size > 1 ? layers.filter(L => tlMulti.has(L)) : (sel ? [sel] : []); }
  if (group.length){
    e.preventDefault(); group.forEach(L => { L.ox = clamp(L.ox + dx, -.5, 1.5); L.oy = clamp(L.oy + dy, -.5, 1.5); L.free = true; layoutLayer(L); if (L.shotsOn) keyLayer(L); });
    refreshBox(); saveLayersSoon(); return;
  }
  if (selKind === 'object'){
    const o = selectedObj(); if (!o) return; e.preventDefault();
    o.px = clamp((o.px || 0) + dx, -.6, .6); o.py = clamp((o.py || 0) + dy, -.6, .6);
    if (o.shotsOn) keyShot(o, {px: o.px, py: o.py, size: o.size || 100}); else saveObjects();
  }
});
function renderTimeline(){
  selClip = clamp(selClip, 0, Math.max(0, clips.length - 1));
  const T = tlTotal(), bar = $('tlBar'); bar.textContent = '';
  $('tlCanvas').style.width = Math.round(T * PPS * +$('tlZoom').value) + 'px';          // one second is always the same length
  $('tlScroll').style.setProperty('--dockw', $('tlScroll').clientWidth + 'px');
  const cw = $('tlCanvas').clientWidth || 800;
  clips.forEach((c, i) => {
    const d = document.createElement('div'); d.className = 'mclip ' + c.kind + ((selKind === 'clip' && i === selClip) || clipMulti.has(c) ? ' on' : ''); d.style.flex = c.dur + ' 1 0';
    const inn = document.createElement('div'); inn.className = 'in'; d.appendChild(inn);
    if (c.kind === 'color'){ inn.style.background = c.color; }   // (older projects)
    if (c.m){
      const film = document.createElement('div'); film.className = 'film'; inn.appendChild(film);
      const px = cw * c.dur / T, n = Math.max(1, Math.ceil(px / 76));
      for (let k = 0; k < n; k++){ const im = document.createElement('img'); im.draggable = false; im.src = c.m.thumbs[Math.min(c.m.thumbs.length - 1, Math.floor(k / n * c.m.thumbs.length))]; film.appendChild(im); }
    }
    d.title = `${c.name} · ${c.dur.toFixed(1)} s${clipSpeed(c) > 1.005 ? ` · video ${clipSpeed(c).toFixed(2)}× faster` : ''}`;
    const eh = document.createElement('div'); eh.className = 'eh'; eh.title = c.m && c.m.isVideo ? 'Drag to cut the video' : 'Drag to change how long it shows'; d.appendChild(eh);
    eh.onpointerdown = ev => {
      ev.preventDefault(); ev.stopPropagation(); selClip = i; selKind = 'clip'; document.body.dataset.trim = 'r';
      const W = $('tlCanvas').clientWidth || 1, x0 = ev.clientX, d0 = c.dur, T0 = T, oldT = tlTotal();
      const base = objMeta(), full = c.m && c.m.isVideo ? c.m.duration : 0, speed0 = clipSpeed(c);
      const clipStart = clips.slice(0, i).reduce((a, k) => a + k.dur, 0), oldEnd = clipStart + d0;
      const times = layers.map(L => ({L, f: L.tFrom || 0, t: L.tTo}));
      dragWindow(e2 => {
        c.dur = clamp(Math.round((d0 + (e2.clientX - x0) / W * T0) * 10) / 10, .5, 600);
        if (full){ const used = c.dur * speed0; if (used < full - .05) c.cut = Math.round(used * 1000) / 1000; else delete c.cut; }
        setStatus(`${c.name}: ${c.dur.toFixed(1)} s${c.cut ? ' · video cut' : ''}`);
        const newEnd = clipStart + c.dur, move = t => t >= oldEnd - .02 ? t + c.dur - d0 : Math.min(t, newEnd);
        base.forEach(b => { const o = objects.find(z => z.id === b.id); if (o){ o.to = move(b.to); o.from = Math.max(0, Math.min(move(b.from), o.to - .3)); } });
        times.forEach(({L, f, t}) => { L.tTo = t == null ? null : move(t); L.tFrom = Math.max(0, Math.min(move(f), (L.tTo == null ? tlTotal() : L.tTo) - .2)); });
        retime(oldT); renderTimeline();
      }, () => { saveClips(); saveObjects(); saveLayers(); });
    };
    d.onpointerdown = ev => {                        // click = select; drag = move the clip to another place
      if (ev.target === eh) return; ev.preventDefault();
      if (ev.shiftKey || ev.metaKey || ev.ctrlKey){                      // add / take away from the picked clips
        if (!clipMulti.size && selKind === 'clip' && clips[selClip]) clipMulti.add(clips[selClip]);
        if (clipMulti.has(c)) clipMulti.delete(c); else clipMulti.add(c);
        selClip = i; selKind = 'clip'; renderTimeline(); return;
      }
      if (!clipMulti.has(c)) clipMulti = new Set();
      selClip = i; selKind = 'clip'; tlPlaying = false; syncPlayBtn(); tlSeek(canvasT(ev.clientX)); renderTimeline();
      const x0 = ev.clientX; let moved = false, cur = i;
      dragWindow(e2 => {
        if (!moved && Math.abs(e2.clientX - x0) < 8) return; moved = true;
        const t = canvasT(e2.clientX); let st = 0, to = clips.length - 1;
        for (let k = 0; k < clips.length; k++){ if (t < st + clips[k].dur){ to = k; break; } st += clips[k].dur; }
        if (to !== cur){ const [m] = clips.splice(cur, 1); clips.splice(to, 0, m); cur = to; selClip = to; renderTimeline(); }
      }, () => { if (moved) saveClips(); });
    };
    bar.appendChild(d);
  });
  if (document.activeElement !== $('tlLen')) $('tlLen').value = Math.round(T * 10) / 10;
  renderRuler(); renderBgTrack(); renderBass(); renderObjects(); renderTracks(); renderSlots(); updatePlayhead(); ctxSync();
}
function renderRuler(){
  const r = $('tlRuler'); r.textContent = ''; const T = tlTotal(), z = +$('tlZoom').value, step = [.5, 1, 2, 5, 10, 30, 60].find(v => v * PPS * z >= 30) || 120;
  for (let t = step; t <= T - step / 3; t += step){ const k = document.createElement('span'); k.style.left = (t / T * 100) + '%'; k.textContent = (Math.round(t * 10) / 10) + 's'; r.appendChild(k); }
}
const objThumbs = new Map();                         // a close-up of each 3D element for its timeline card
const LOOK = ['mat', 'tex', 'texScale', 'texStr', 'depth', 'bevel', 'smooth', 'res', 'cmode', 'custom', 'keyC', 'keyI', 'env', 'rmbg', 'tol', 'invert'];
function objThumb(o){
  const m = o.model, old = objThumbs.get(o.id);
  if (!m || rec || forcePhase !== null) return old ? old.url : '';
  const sig = m.uuid + LOOK.map(id => { const e = $(id); return e ? (e.type === 'checkbox' ? e.checked : e.value) : ''; }).join('|');
  if (old && old.sig === sig) return old.url;
  const cv = renderer.domElement, parent = m.parent, keep = {p: m.position.clone(), r: m.rotation.clone(), s: m.scale.clone()};
  let url = '';
  try {
    const sc = new THREE.Scene(); sc.environment = scene.environment; sc.add(key.clone(), rim.clone(), m);
    m.position.set(0, 0, 0); m.rotation.set(0, -.25, 0); m.scale.setScalar(m.userData.base || 1); m.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(m), size = bb.getSize(new THREE.Vector3()), mid = bb.getCenter(new THREE.Vector3());
    const asp = cv.width / Math.max(1, cv.height), tan = Math.tan(15 * Math.PI / 180), cam = new THREE.PerspectiveCamera(30, asp, .01, 500);
    const d = Math.max(size.y, size.x / asp) / 2 / tan * 1.04 + size.z / 2;
    cam.position.set(mid.x, mid.y, mid.z + d); cam.lookAt(mid);
    renderer.render(sc, cam);
    const h = 2 * tan * d, sw = cv.width * Math.min(1, size.x / (h * asp)), sh = cv.height * Math.min(1, size.y / h);
    const out = document.createElement('canvas'); out.width = 640; out.height = 128;
    const k = Math.max(out.width / sw, out.height / sh);                     // fill the wide card with the middle of the element
    out.getContext('2d').drawImage(cv, (cv.width - out.width / k) / 2, (cv.height - out.height / k) / 2, out.width / k, out.height / k, 0, 0, out.width, out.height);
    url = out.toDataURL('image/png');
  } catch (e){ console.warn('3D preview failed', e); }
  finally {
    m.removeFromParent(); if (parent) parent.add(m);
    m.position.copy(keep.p); m.rotation.copy(keep.r); m.scale.copy(keep.s);
    renderer.render(scene, camera);
  }
  objThumbs.set(o.id, {sig, url}); return url;
}
let thumbT = null;
const refreshThumbs = () => { clearTimeout(thumbT); thumbT = setTimeout(renderObjects, 450); };
for (const ev of ['input', 'change', 'click']) document.addEventListener(ev, e => { if (e.target.closest && e.target.closest('#shape')) refreshThumbs(); }, true);
setTimeout(refreshThumbs, 1500); setTimeout(refreshThumbs, 4000);    // once the saved elements have been rebuilt
function barHandles(el, start){
  const l = document.createElement('i'); l.className = 'eh l'; const r = document.createElement('i'); r.className = 'eh r'; el.append(l, r);
  const trim = side => { const go = start(side); return ev => { document.body.dataset.trim = side; go(ev); }; };
  l.onpointerdown = trim('l'); r.onpointerdown = trim('r'); el.onpointerdown = start('m');
}
let lastPin = {item: null, at: 0}, pinSel = null;                // pinSel: the shot / keyframe / hold you clicked (Delete removes it)
function pickPin(ev, item, remove){ pinSel = {item, remove}; document.querySelectorAll('.pin.sel, .hold.sel').forEach(e => e.classList.remove('sel')); if (ev.target.classList) ev.target.classList.add('sel'); }
document.addEventListener('pointerdown', e => { if (!(e.target.closest && e.target.closest('.pin, .hold'))){ pinSel = null; document.querySelectorAll('.pin.sel, .hold.sel').forEach(x => x.classList.remove('sel')); } }, true);
function pinDrag(ev, o, item, kind){                          // a shot diamond / hold strip on a 3D bar: drag to move, double-click to delete
  ev.preventDefault(); ev.stopPropagation(); selObj = o.id; selKind = 'object';
  const now = performance.now();
  if (lastPin.item === item && now - lastPin.at < 400){
    const list = kind === 'shot' ? o.shots : o.holds; list.splice(list.indexOf(item), 1); lastPin = {item: null, at: 0};
    saveObjects(); renderObjects(); renderShots(); return;
  }
  lastPin = {item, at: now}; pickPin(ev, item, () => { const list = kind === 'shot' ? o.shots : o.holds, i = list.indexOf(item); if (i < 0) return false; list.splice(i, 1); saveObjects(); renderObjects(); renderShots(); syncScene(tlNow || 0); return true; });
  const x0 = ev.clientX; let moved = false;
  dragWindow(e2 => {
    if (!moved && Math.abs(e2.clientX - x0) < 4) return; moved = true;
    const t = clamp(canvasT(e2.clientX), o.from, o.to - (kind === 'hold' ? item.d : 0));
    if (kind === 'shot') item.t = Math.round(objRemap(o, t) * 100) / 100; else item.t = Math.round(t * 10) / 10;
    renderObjects();
  }, () => {
    if (moved){ (kind === 'shot' ? o.shots : o.holds).sort((a, b) => a.t - b.t); saveObjects(); renderObjects(); renderShots(); }
    else if (kind === 'shot') tlSeek(objUnmap(o, item.t));
  });
}
function renderObjects(){
  const box = $('tlObjects'); box.textContent = ''; const T = tlTotal(), snap = v => Math.round(v * 10) / 10;
  const top = Math.max(0, ...objects.map(o => o.lane || 0)); box.style.height = objects.length ? (top + 1) * 52 - 6 + 'px' : '';
  objects.forEach(o => {
    const el = document.createElement('div'); el.className = 'obar' + (selKind === 'object' && o.id === selObj ? ' on' : ''); el.dataset.oid = o.id;
    el.style.top = (top - (o.lane || 0)) * 52 + 'px'; el.style.left = `calc(${o.from / T * 100}% + 1px)`; el.style.width = `calc(${(o.to - o.from) / T * 100}% - 2px)`; el.title = `3D · ${o.name} · ${o.from.toFixed(1)} – ${o.to.toFixed(1)} s${o.back ? ' · behind the pictures' : ''}`;
    const pic = objThumb(o); if (pic) el.style.backgroundImage = `url(${pic})`;
    const span = Math.max(.1, o.to - o.from), at = t => ((t - o.from) / span * 100) + '%';
    if (o.shotsOn) for (const s of o.shots || []){
      const p = document.createElement('i'); p.className = 'pin' + (pinSel && pinSel.item === s ? ' sel' : ''); p.style.left = `clamp(9px, ${at(objUnmap(o, s.t))}, calc(100% - 9px))`; p.title = 'Shot - drag to move, double-click to delete'; el.appendChild(p);
      p.onpointerdown = ev => pinDrag(ev, o, s, 'shot');
    }
    for (const hd of o.holds || []){
      const p = document.createElement('i'); p.className = 'hold' + (pinSel && pinSel.item === hd ? ' sel' : ''); p.style.left = at(hd.t); p.style.width = (hd.d / span * 100) + '%'; p.title = 'Hold - drag to move, double-click to delete'; el.appendChild(p);
      p.onpointerdown = ev => pinDrag(ev, o, hd, 'hold');
    }
    barHandles(el, mode => ev => {
      ev.preventDefault(); ev.stopPropagation(); selObj = o.id; selKind = 'object';
      const W = $('tlCanvas').clientWidth || 1, x0 = ev.clientX, y0 = ev.clientY, f0 = o.from, t0 = o.to;
      let lifted = false;
      const others = objects.filter(x => x !== o && (x.lane || 0) === (o.lane || 0));     // only objects on the same row get in each other's way
      const lo = Math.max(0, ...others.filter(x => x.to <= f0 + .05).map(x => x.to)), hi = Math.min(tlTotal(), ...others.filter(x => x.from >= t0 - .05).map(x => x.from));
      let lastX = ev.clientX;
      renderObjects(); renderSlots();
      dragWindow(e2 => {
        if (mode === 'm' && Math.abs(e2.clientY - y0) > 12) lifted = true;
        if (lifted) splitAt3d(e2.clientY);
        lastX = e2.clientX; const dt = lifted && Math.abs(e2.clientX - x0) < 24 ? 0 : (e2.clientX - x0) / W * T;
        const ex = new Set([o]);
        if (mode === 'l') o.from = clamp(edgeSnap(f0 + dt, ex), lo, t0 - .2);
        else if (mode === 'r') o.to = clamp(edgeSnap(t0 + dt, ex), f0 + .2, hi);
        else { const d = clamp(moveSnap(dt, f0, t0, ex), lo - f0, hi - t0); o.from = f0 + d; o.to = t0 + d; }
        renderObjects();
      }, () => {
        if (mode === 'm' && Math.abs(lastX - x0) > 8){       // dropped on another object's bar: the two swap places
          const t = canvasT(lastX), other = others.find(x => t >= x.from && t < x.to);
          if (other){ const f = other.from, e = other.to; other.from = f0; other.to = t0; o.from = f; o.to = e; }
        } else if (mode === 'm'){ selectObject(o); openShape(); }
        if (lifted) saveLayers();
        saveObjects(); renderObjects();
      });
    });
    box.appendChild(el);
  });
}
// texts: purple bars under the 3D bar; drag to move in time, drag the ends to trim, shift / ⌘ click to select several
const dropFiles = e => [...(e.dataTransfer ? e.dataTransfer.files : [])];
const tileMid = L => { const el = document.querySelector(`.ttile[data-id="${L.id}"]`); if (!el) return 0; const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
function applyStack(){ layers.forEach(L => { view.insertBefore(L.el, ovlBox); layoutLayer(L); }); renderList(); refreshBox(); }
function restack(moved, y){                             // put the dragged layers where the pointer is
  const r = $('tlObjects').getBoundingClientRect(), front = y < r.top + r.height / 2;
  const rest = layers.filter(L => !moved.includes(L)), block = layers.filter(L => moved.includes(L));
  let i = rest.findIndex(M => !!M.front === front && tileMid(M) < y); if (i < 0) i = rest.length;
  const next = [...rest.slice(0, i), ...block, ...rest.slice(i)];
  if (next.every((L, k) => L === layers[k]) && block.every(L => !!L.front === front)) return;
  block.forEach(L => L.front = front); layers = next; applyStack();
}
function splitAt3d(y){                                  // the 3D row was dragged: rows above the pointer are in front
  const want = layers.map(L => tileMid(L) < y);
  if (want.every((f, k) => f === !!layers[k].front)) return;
  layers.forEach((L, k) => L.front = want[k]); applyStack();
}

function renderTracks(){
  drawAudio();
  tlMulti = new Set([...tlMulti].filter(L => layers.includes(L)));
  const box = $('tlTitles'); if (!box) return; box.textContent = '';
  const T = tlTotal(), snap = v => Math.round(v * 10) / 10, LH = 52;
  const items = layers.map(L => ({L, from: clamp(L.tFrom || 0, 0, T), to: L.tTo == null ? T : clamp(L.tTo, 0, T)}));
  const fbox = $('tlFront'); fbox.textContent = '';
  for (const [el, list] of [[fbox, items.filter(it => it.L.front)], [box, items.filter(it => !it.L.front)]]){
    const above = [];                                  // front-most first; items that never show together may share a row
    [...list].reverse().forEach(it => { it.lane = 0; above.forEach(o => { if (it.from < o.to - 1e-9 && o.from < it.to - 1e-9) it.lane = Math.max(it.lane, o.lane + 1); }); above.push(it); });
    el.style.height = (list.length ? (Math.max(...list.map(it => it.lane)) + 1) * LH : 0) + 'px';
  }
  items.forEach(({L, from, to, lane}) => {
    const tile = document.createElement('div'); tile.className = 'ttile' + ((selKind === 'text' && L === sel) || tlMulti.has(L) ? ' on' : '');
    tile.style.cssText = `left:calc(${from / T * 100}% + 1px);width:calc(${Math.max(0, (to - from) / T * 100)}% - 2px);top:${lane * LH}px`; tile.title = `${L.name}: ${from.toFixed(1)} – ${to.toFixed(1)} s`;
    const pv = document.createElement('div'); pv.className = 'pv' + (L.free ? ' photo' : ''); pv.style.backgroundImage = `url("${L.url}")`; tile.append(pv);
    tile.dataset.id = L.id; tile.title += ' — drag up or down to change what is in front';
    if (L.shotsOn) for (const s of L.shots || []){
      const p = document.createElement('i'); p.className = 'pin' + (pinSel && pinSel.item === s ? ' sel' : ''); p.title = 'Keyframe - drag to move, double-click to delete';
      p.style.left = to > from ? `clamp(9px, ${(s.t - from) / (to - from) * 100}%, calc(100% - 9px))` : '9px'; p.onpointerdown = ev => layerPinDrag(ev, L, s, from, to); tile.appendChild(p);
    }
    barHandles(tile, mode => ev => {
      ev.preventDefault(); ev.stopPropagation();
      if (ev.shiftKey || ev.metaKey || ev.ctrlKey){
        if (!tlMulti.size && sel) tlMulti.add(sel);
        if (tlMulti.has(L)) tlMulti.delete(L); else tlMulti.add(L);
        selKind = 'text'; if (L !== sel) select(L); renderTracks(); return;
      }
      const W = $('tlCanvas').clientWidth || 1, x0 = ev.clientX, y0 = ev.clientY;
      let lifted = false;
      if (!tlMulti.has(L)) tlMulti = new Set();
      selKind = 'text'; if (L !== sel) select(L); else renderTracks();
      const group = tlMulti.size > 1 ? items.filter(it => tlMulti.has(it.L)) : items.filter(it => it.L === L);
      const orig = group.map(it => ({L: it.L, f: it.from, t: it.to}));
      dragWindow(e2 => {
        if (mode === 'm' && Math.abs(e2.clientY - y0) > 12) lifted = true;
        if (lifted) restack(group.map(it => it.L), e2.clientY);
        const dt = lifted && Math.abs(e2.clientX - x0) < 24 ? 0 : (e2.clientX - x0) / W * T;   // a mostly vertical drag keeps its time
        if (mode === 'm'){
          const lo = Math.max(...orig.map(o => -o.f)), hi = Math.min(...orig.map(o => T - o.t)), ex = new Set(orig.map(o => o.L)), d = clamp(moveSnap(dt, Math.min(...orig.map(o => o.f)), Math.max(...orig.map(o => o.t)), ex), lo, Math.max(lo, hi));
          orig.forEach(o => { o.L.tFrom = Math.max(0, o.f + d); const t = o.t + d; o.L.tTo = t >= T - 1e-6 ? null : t; });
        } else orig.forEach(o => {
          let f = o.f, t = o.t;
          const ex = new Set(orig.map(q => q.L)); if (mode === 'l') f = clamp(edgeSnap(o.f + dt, ex), 0, o.t - .1); else t = clamp(edgeSnap(o.t + dt, ex), o.f + .1, T);
          o.L.tFrom = f; o.L.tTo = t >= T - 1e-6 ? null : t;
        });
        renderTracks();
      }, saveLayers);
    });
    tile.ondblclick = () => { L.tFrom = 0; L.tTo = null; renderTracks(); saveLayers(); };
    (L.front ? fbox : box).appendChild(tile);
  });
}

/* ---------- playhead, play / pause ---------- */
const blackOv = document.createElement('div');
blackOv.style.cssText = 'position:absolute;inset:0;z-index:4;background:#000;display:none;pointer-events:none';
view.appendChild(blackOv);
function updatePlayhead(){
  const t = tlNow || 0, T = tlTotal(), h = $('tlHeadLine'), cv = $('tlCanvas');
  h.style.display = 'block'; h.style.left = (clamp(t, 0, T) / T * 100) + '%'; h.dataset.t = fmtClock(t);
  $('tlClock').textContent = fmtClock(t);
  if (tlPlaying){ const sc = $('tlScroll'), x = cv.clientWidth * t / T; if (x < sc.scrollLeft + 10 || x > sc.scrollLeft + sc.clientWidth - 10) sc.scrollLeft = Math.max(0, x - sc.clientWidth * .3); }
}
function tlSeek(t){ tlNow = clamp(t, 0, tlTotal()); if (aud && !tlPlaying) aud.el.pause(); updatePlayhead(); }
const syncPlayBtn = () => $('tlPlayBtn').textContent = tlPlaying ? '❚❚' : '▶';
function tlStop(){ tlPlaying = false; audSync(false); tlSeek(0); syncPlayBtn(); }
let tlLastT = 0;
function tlTick(now){ const t = ((now - tlPlayStart) / 1000) % tlTotal(); if (t < tlLastT - .05) audSync(true, t); tlLastT = t; tlSeek(t); }
$('tlPlayBtn').onclick = () => {
  if (tlPlaying){ tlPlaying = false; audSync(false); syncPlayBtn(); return; }
  if ((tlNow || 0) >= tlTotal() - .05) tlNow = 0;
  tlPlaying = true; tlPlayStart = performance.now() - (tlNow || 0) * 1000; syncPlayBtn(); audSync(true, tlNow || 0); tlLastT = tlNow || 0;
};
$('tlRuler').addEventListener('pointerdown', ev => {
  ev.preventDefault();
  const seek = e2 => { tlPlaying = false; syncPlayBtn(); audSync(false); tlSeek(canvasT(e2.clientX)); };
  seek(ev); dragWindow(seek);
});
// frames for the whole export: a black clip is one held frame, every other clip is evenly spaced frames
function tlPlan(maxFps, maxFrames){
  const ls = loopSeconds(), fps = Math.min(maxFps, maxFrames / Math.max(.2, tlTotal())), entries = []; let start = 0;
  for (const c of clips){
    if (c.kind === 'black') entries.push({black: true, t: start, sec: c.dur});
    else { const n = Math.max(1, Math.round(c.dur * fps)); for (let i = 0; i < n; i++){ const t = start + i * c.dur / n; entries.push({black: false, t, phase: (t % ls) / ls, sec: c.dur / n}); } }
    start += c.dur;
  }
  const rest = clips.length ? (clips[clips.length - 1].tail || 0) : emptyLen;     // an empty canvas (no clips) or the empty time kept after the last clip is still part of the video
  if (rest > .01){ const n = Math.max(1, Math.round(rest * fps)); for (let i = 0; i < n; i++){ const t = start + i * rest / n; entries.push({black: false, t, phase: (t % ls) / ls, sec: rest / n}); } }
  return entries;
}
$('tlLen').addEventListener('change', () => {       // "total: N seconds": every clip and bar is stretched / squeezed by the same factor
  const v = parseFloat($('tlLen').value); if (!isFinite(v) || v < 1 || !clips.length){ renderTimeline(); return; }
  const k = Math.min(v, 600) / tlTotal();
  clips.forEach(c => { c.dur = Math.round(c.dur * k * 1000) / 1000; if (c.tail) c.tail *= k; });
  objects.forEach(o => { o.from *= k; o.to *= k; });
  layers.forEach(L => { L.tFrom = (L.tFrom || 0) * k; if (L.tTo != null) L.tTo *= k; });
  if (tlNow) tlNow *= k;
  bgSegs.forEach(s => { s.from *= k; s.to *= k; }); saveBg();
  $('tlLen').blur(); saveClips(); saveObjects(); saveLayers(); renderTimeline();
});
$('noiseAmt').addEventListener('input', e => e.target.parentElement.querySelector('output').textContent = pc('noiseAmt')(e.target.value));
$('noiseSize').addEventListener('input', e => e.target.parentElement.querySelector('output').textContent = pc('noiseSize')(e.target.value));
for (const id of ['noiseSpeed', 'texSpeed']){ const f = () => { $(id).parentElement.querySelector('output').textContent = $(id).value + '%'; }; $(id).addEventListener('input', f); f(); }
$('noiseAmt').dispatchEvent(new Event('input')); $('noiseSize').dispatchEvent(new Event('input'));
$('tlZoom').addEventListener('input', () => renderTimeline());
$('tlDel').onclick = () => removeSelected();
$('tlAddBlack').onclick = addBlack;
$('tlCapture').onclick = () => {                              // freeze the exact look of everything on screen at the playhead as keyframes
  const t = tlNow || 0; let n = 0;
  for (const o of objects){
    if (t < o.from - 1e-9 || t >= o.to) continue;
    o.shotsOn = true; keyShot(o, {px: o.px || 0, py: o.py || 0, size: o.size || 100}); n++;
  }
  for (const L of layers){
    if (!visibleAt(L, t)) continue;
    L.shotsOn = true; L.free = true; keyLayer(L); n++;
  }
  renderObjects(); renderTracks(); renderShots(); renderLayerShots();
  setStatus(n ? `Captured ${n} element${n === 1 ? '' : 's'} at ${mmss(t)} - move the playhead, change things, and capture again.` : 'Nothing is on screen at this moment to capture.');
};
$('tlAddText').onclick = () => {
  const T = tlTotal(); let from = tlNow || 0; if (from > T - .5) from = Math.max(0, T - 2);
  pendingText = {from: Math.round(from * 10) / 10, len: 2}; $('ovlFile').click();
};
$('tlAddMedia').onclick = () => $('mediaFile').click();
$('mediaFile').onchange = e => { const f = [...e.target.files]; e.target.value = ''; addMedia(f); };
$('tlAddAudio').onclick = () => $('audFile').click();
{ try { const f = JSON.parse(lsGet(LS + '.audFade') || 'null'); if (f){ $('fadeIn').value = f[0]; $('fadeOut').value = f[1]; } } catch (e) {} }
['fadeIn', 'fadeOut'].forEach(id => $(id).addEventListener('input', () => { saveTrim(); drawAudio(true); }));
$('audFile').onchange = e => { const f = e.target.files[0]; if (f) setAudio(f); e.target.value = ''; };
{
  const box = document.createElement('div'); box.style.cssText = 'position:fixed;z-index:100001;border:1px solid #9aa0ff;background:rgba(120,124,240,.18);pointer-events:none;display:none'; document.body.appendChild(box);
  $('tlScroll').addEventListener('pointerdown', ev => {
    if (ev.button || document.body.dataset.screen !== 'editor') return;
    if (ev.target.closest('.ttile, .mclip, .bseg, .obar, #tlRuler, .tlaudio, .tlbass, #tlTrim, #tlFade, #tlHeadLine, button, input, select, label')) return;
    const x0 = ev.clientX, y0 = ev.clientY; let on = false;
    const hits = (sel, r) => [...document.querySelectorAll(sel)].filter(el => { const b = el.getBoundingClientRect(); return b.right > r.l && b.left < r.r && b.bottom > r.t && b.top < r.b; });
    const rectOfDrag = e => ({l: Math.min(x0, e.clientX), r: Math.max(x0, e.clientX), t: Math.min(y0, e.clientY), b: Math.max(y0, e.clientY)});
    dragWindow(e2 => {
      if (!on && Math.hypot(e2.clientX - x0, e2.clientY - y0) < 5) return; on = true;
      const r = rectOfDrag(e2); box.style.cssText += `;display:block;left:${r.l}px;top:${r.t}px;width:${r.r - r.l}px;height:${r.b - r.t}px`;
    }, e3 => {
      box.style.display = 'none'; if (!on) return;
      const r = rectOfDrag(e3), tiles = hits('.ttile', r).map(el => layers.find(L => String(L.id) === el.dataset.id)).filter(Boolean);
      if (tiles.length){ tlMulti = new Set(tiles); clipMulti = new Set(); selKind = 'text'; select(tiles[0]); renderTracks(); return; }
      const cl = hits('.mclip', r).map(el => [...document.querySelectorAll('#tlBar .mclip')].indexOf(el)).filter(i => i >= 0 && clips[i]);
      if (cl.length){ tlMulti = new Set(); clipMulti = new Set(cl.map(i => clips[i])); selClip = cl[0]; selKind = 'clip'; renderTimeline(); showCtx('clip'); }
    });
  });
}
function removeSelected(){
  if (selKind === 'clip' && clipMulti.size > 1){
    const idx = clips.map((k, i) => clipMulti.has(k) ? i : -1).filter(i => i >= 0).sort((a, b) => b - a); clipMulti = new Set();
    idx.forEach(i => deleteClip(i)); setStatus('Removed ' + idx.length + ' clips — press ⌘Z / Ctrl+Z to undo.');
  }
  else if (selKind === 'clip') deleteClip(selClip);
  else if (selKind === 'bg' && selBg) removeBgSeg(selBg);
  else if (selKind === 'object' && selObj) removeObject(selObj);
  else if (selKind === 'text' && sel){ const grp = tlMulti.size > 1 ? [...tlMulti] : [sel]; tlMulti = new Set(); grp.forEach(removeLayer); setStatus('Removed — press ⌘Z / Ctrl+Z to undo.'); }
}
const isTyping = t => t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !/^(range|checkbox|color|file|button)$/.test(t.type)) || t.isContentEditable;
document.addEventListener('keydown', e => {
  if (document.body.dataset.screen !== 'editor') return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && !isTyping(e.target)){ e.preventDefault(); if (pinSel && pinSel.remove()){ pinSel = null; setStatus('Shot removed — press ⌘Z / Ctrl+Z to undo.'); return; } removeSelected(); }
  else if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(e.target.tagName)){ e.preventDefault(); $('tlPlayBtn').click(); }
});
{
  const zone = (el, glow, onDrop) => {
    el.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); el.style.boxShadow = glow; });
    el.addEventListener('dragleave', () => { el.style.boxShadow = ''; });
    el.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); el.style.boxShadow = ''; onDrop(e); });
  };
  zone($('lib'), 'inset 0 0 0 2px #7b7ff0', async e => { for (const f of dropFiles(e)) await (isVideoFile(f) ? addMedia([f]) : addObject(f)); });
}

/* ---------- drag files onto the timeline: show the spot they will take, then put them there ---------- */
window.addEventListener('pointerup', () => delete document.body.dataset.trim, true);
window.addEventListener('pointercancel', () => delete document.body.dataset.trim, true);
let slot = null, slotTimer = 0;
const NEW_LEN = 4;                                             // seconds a dropped picture shows for
function clearSlot(){
  clearTimeout(slotTimer); if (slot && slot.el) slot.el.remove(); slot = null; $('tlAudio').classList.remove('dropping');
}
// which row the pointer is on: in front of the 3D element, behind it, the background strip, or the sound row
function dropSpot(x, y, type){
  const T = tlTotal(), mid = el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
  if (type.startsWith('audio/')) return {row: 'audio'};
  let row = 'clip';
  if (!type.startsWith('video/') && clips.length){
    if (y < mid($('tlObjects'))) row = 'front';
    else if (y < $('tlBar').getBoundingClientRect().top) row = 'behind';
  }
  if (row === 'clip'){                                         // between two clips, whichever edge is nearest
    const t = canvasT(x); let st = 0, at = 0;
    for (const c of clips){ if (t < st + c.dur / 2) break; st += c.dur; at++; }
    return {row, at, from: st, len: NEW_LEN, T};
  }
  const from = Math.round(Math.min(canvasT(x), Math.max(0, T - .5)) * 10) / 10;
  return {row, from, len: Math.min(NEW_LEN, T - from), T};
}
function showSlot(s, label){
  if (slot && slot.row === s.row && slot.from === s.from && slot.at === s.at && slot.label === label) return;
  if (slot && slot.el) slot.el.remove(); $('tlAudio').classList.toggle('dropping', s.row === 'audio');
  slot = {...s, label, el: null}; if (s.row === 'audio') return;
  const canvas = $('tlCanvas'), px = canvas.clientWidth / s.T;
  if (s.row === 'clip'){
    const el = document.createElement('div'); el.className = 'dropbox'; el.textContent = label;
    el.style.cssText = `left:${s.from * px}px;width:${s.len * px}px;top:${$('tlBar').offsetTop}px;height:46px`;
    canvas.appendChild(el); slot.el = el; return;
  }
  const row = document.createElement('div'); row.className = 'dropslot';          // a new row opens up, pushing the others down
  const box = document.createElement('i'); box.textContent = label; box.style.left = s.from * px + 'px'; box.style.width = s.len * px + 'px';
  row.appendChild(box); canvas.insertBefore(row, s.row === 'front' ? $('tlFront') : $('tlTitles')); slot.el = row;
}
async function dropOnTimeline(files, s){
  const sound = files.find(isAud); if (sound) await setAudio(sound);
  const rest = files.filter(f => !isAud(f)); if (!rest.length){ if (!sound) setStatus('Drop images, videos or a sound file.'); return; }
  const layered = s.row === 'front' || s.row === 'behind';
  const pictures = layered ? rest.filter(isImageFile) : [];
  let k = 0;
  for (const f of pictures){
    const n = layers.length; pendingText = null; await addFiles([f]);
    if (layers.length === n) continue;
    const L = layers[layers.length - 1], T = tlTotal(), from = Math.min(s.from + k++ * .5, Math.max(0, T - .5)), to = from + NEW_LEN;
    L.tFrom = from; L.tTo = to >= T - .02 ? null : to; L.front = s.row === 'front';
    L.free = true; L.noBlink = true; L.size = clamp(Math.min(60, 60 * L.nw / L.nh), 5, 150); L.ox = .5; L.oy = .5;
  }
  if (pictures.length){ applyStack(); renderTimeline(); saveLayers(); }
  const media = rest.filter(f => !pictures.includes(f)); if (!media.length) return;
  const before = clips.length; await addMedia(media);
  if (!layered && s.at < before && clips.length > before){          // move the new clips to the spot that was shown
    const added = clips.splice(before); clips.splice(s.at, 0, ...added); selClip = s.at; saveClips(); renderTimeline(); renderRatio();
  }
}
async function replaceClipMedia(i, f){            // a new picture / video on a clip: same place, same length, same settings
  const c = clips[i]; if (!c || !c.m) return; setStatus('Loading ' + f.name + '…');
  try {
    const m = await makeMedia(c.id, f, f.name); const old = c.m;
    c.m = m; c.kind = m.isVideo ? 'video' : 'image'; c.name = f.name; if (!m.isVideo) delete c.cut;
    try { if (old.el && old.el.parentNode) old.el.remove(); } catch (e) {}
    keepBlob(c.id, f, f.name); selClip = i; selKind = 'clip';
    saveClips(); renderTimeline(); renderRatio(); syncScene(tlNow || 0); setStatus(`Replaced with “${f.name}” — its length and place are kept.`);
  } catch (e) { console.warn(e); setStatus('Could not read ' + f.name); }
}
async function replaceBgPhoto(s, f){
  const small = await shrinkImage(f), url = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(small); });
  s.url = url; s.name = f.name; bgImgs.delete(s.id); saveBg(); renderBgTrack(); syncScene(tlNow || 0); setStatus(`Replaced with “${f.name}” — its time is kept.`);
}
function swapTarget(e){                           // what the dragged file is over: something we can swap the picture of
  const el = document.elementFromPoint(e.clientX, e.clientY), hit = el && el.closest('.ttile, #tlBar .mclip, .bseg, .obar'); if (!hit) return null;
  if (hit.classList.contains('obar')){ const o = objects.find(x => x.id === hit.dataset.oid); return o ? {el: hit, kind: 'object', o} : null; }
  if (hit.classList.contains('ttile')){ const L = layers.find(x => String(x.id) === hit.dataset.id); return L ? {el: hit, kind: 'layer', L} : null; }
  if (hit.classList.contains('bseg')){ const i = [...hit.parentNode.children].indexOf(hit), s = bgSegs.filter(z => Math.min(z.to, tlTotal()) && z.from < tlTotal())[i]; return s && s.kind === 'image' ? {el: hit, kind: 'bg', s} : null; }
  const i = [...document.querySelectorAll('#tlBar .mclip')].indexOf(hit); return clips[i] && clips[i].m ? {el: hit, kind: 'clip', i} : null;
}
{
  const dock = $('tlDock'), hasFiles = e => [...(e.dataTransfer ? e.dataTransfer.types : [])].includes('Files');
  let swapEl = null; const unswap = () => { if (swapEl){ swapEl.style.outline = ''; swapEl = null; } };
  const over = e => {
    if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation();
    const item0 = [...(e.dataTransfer.items || [])][0], tg = (!item0 || /^(image|video)\//.test(item0.type)) && (e.dataTransfer.items || []).length <= 1 ? swapTarget(e) : null;
    if (tg){ clearSlot(); if (swapEl !== tg.el){ unswap(); swapEl = tg.el; swapEl.style.outline = '2px solid #9aa0ff'; } clearTimeout(slotTimer); slotTimer = setTimeout(unswap, 250); return; }
    unswap();
    const item = [...(e.dataTransfer.items || [])][0], type = (item && item.type) || 'image/';
    showSlot(dropSpot(e.clientX, e.clientY, type), type.startsWith('audio/') ? 'Sound' : type.startsWith('video/') ? 'Video here' : 'Drop here');
    clearTimeout(slotTimer); slotTimer = setTimeout(clearSlot, 250);         // the drag keeps firing while it is over the timeline
  };
  dock.addEventListener('dragenter', over, true); dock.addEventListener('dragover', over, true);
  dock.addEventListener('drop', e => {
    if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation();
    const files = dropFiles(e), type = (files[0] && files[0].type) || (files[0] && isAud(files[0]) ? 'audio/' : 'image/');
    const tg = files.length === 1 && (isImageFile(files[0]) || isVideoFile(files[0])) ? swapTarget(e) : null; unswap();
    if (tg){                                                           // dropped right onto an existing picture: swap it
      clearSlot();
      if (tg.kind === 'layer'){ if (isImageFile(files[0])) replaceLayerImage(tg.L, files[0]); else setStatus('Drop a picture here, not a video.'); }
      else if (tg.kind === 'object'){ if (isImageFile(files[0])) replaceObjectImage(tg.o, files[0]); else setStatus('Drop an SVG or PNG here, not a video.'); }
      else if (tg.kind === 'bg'){ if (isImageFile(files[0])) replaceBgPhoto(tg.s, files[0]); else setStatus('Drop a picture here, not a video.'); }
      else replaceClipMedia(tg.i, files[0]);
      return;
    }
    const s = dropSpot(e.clientX, e.clientY, type); clearSlot(); dropOnTimeline(files, s);
  }, true);
}

/* ---------- screens: start -> ratio -> editor ---------- */
const RATIOS = {'1:1': 1, '16:9': 16 / 9, '9:16': 9 / 16, '21:9': 21 / 9};
let ratio = '9:16';
const ratioAR = () => RATIOS[ratio];
function exportSize(long){ const ar = ratioAR(), even = v => Math.round(v / 2) * 2; return ar >= 1 ? [even(long), even(long / ar)] : [even(long * ar), even(long)]; }
function setRatio(r, keep){
  ratio = RATIOS[r] ? r : '9:16';
  document.documentElement.style.setProperty('--ar', ratioAR());
  document.querySelectorAll('.ropt').forEach(b => b.classList.toggle('on', b.dataset.r === ratio));
  if (!keep){ lsSet(LS + '.ratio', ratio); histPush(); }
  renderRatio();
}
function showScreen(name){
  document.body.dataset.screen = name;
  if (name !== 'editor'){ if (tlPlaying){ tlPlaying = false; audSync(false); syncPlayBtn(); } }
  if (name === 'ratio'){ renderRatio(); renderCards(); $('textForm').hidden = true; }
  if (name === 'editor'){ requestAnimationFrame(() => { resize(); renderTimeline(); }); }
}
let ratioDragged = false;
function renderRatio(){
  const box = $('rThumbs'); if (!box) return; box.textContent = '';
  const media = clips.filter(c => c.m); rIdx = clamp(rIdx, 0, Math.max(0, media.length - 1));
  media.forEach((c, i) => {
    const b = document.createElement('button'); b.className = 'rthumb' + (i === rIdx ? ' on' : ''); b.title = c.name;
    const im = document.createElement('img'); im.src = c.m.thumbs[0]; im.draggable = false; b.appendChild(im);
    if (clips.length > 1){                                                   // × takes the picture out of the project
      const x = document.createElement('span'); x.className = 'rx'; x.textContent = '×'; x.title = 'Remove ' + c.name;
      x.onclick = e => { e.stopPropagation(); deleteClip(clips.indexOf(c)); rIdx = Math.max(0, i - 1); renderRatio(); };
      b.appendChild(x);
    }
    b.onclick = () => { if (ratioDragged) return; rIdx = i; renderRatio(); };
    b.onpointerdown = ev => {                                               // drag a picture to a new place in the row
      if (ev.button || ev.target.classList.contains('rx')) return;
      const x0 = ev.clientX; let moved = false, cur = i;
      dragWindow(e2 => {
        if (!moved && Math.abs(e2.clientX - x0) < 8) return; moved = true;
        const ts = [...box.querySelectorAll('.rthumb:not(.add)')]; let to = cur, best = Infinity;
        ts.forEach((t, k) => { const r = t.getBoundingClientRect(), d = Math.hypot(e2.clientX - (r.left + r.width / 2), e2.clientY - (r.top + r.height / 2)); if (d < best){ best = d; to = k; } });
        if (to === cur) return;
        const list = clips.filter(k => k.m), [mv] = clips.splice(clips.indexOf(list[cur]), 1);
        clips.splice(clips.indexOf(list[to]) + (to > cur ? 1 : 0), 0, mv); cur = to; rIdx = to; renderRatio();
      }, () => { if (!moved) return; ratioDragged = true; setTimeout(() => { ratioDragged = false; }, 50); saveClips(); renderTimeline(); });
    };
    box.appendChild(b);
  });
  const add = document.createElement('button'); add.className = 'rthumb add'; add.textContent = '+'; add.title = 'Add images or videos'; add.onclick = () => $('mediaFile').click(); box.appendChild(add);
}
function ratioLoop(){
  requestAnimationFrame(ratioLoop);
  if (document.body.dataset.screen !== 'ratio') return;
  const media = clips.filter(c => c.m), c = media[rIdx];
  if (!c){                                                                  // an empty canvas: just the chosen ratio
    const box = $('rStage').getBoundingClientRect(), ar = ratioAR(), h = Math.min(box.height * .6, box.width * .8 / ar), w = h * ar, p = $('rPrev'), dpr = Math.min(devicePixelRatio, 2);
    p.style.width = w + 'px'; p.style.height = h + 'px';
    if (p.width !== Math.round(w * dpr) || p.height !== Math.round(h * dpr)){ p.width = Math.round(w * dpr); p.height = Math.round(h * dpr); }
    const x = p.getContext('2d'); x.fillStyle = $('bgc').value || '#000'; x.fillRect(0, 0, p.width, p.height);
    const b = $('rBg').getContext('2d'); b.fillStyle = '#000'; b.fillRect(0, 0, 160, 120); return;
  }
  if (c.m.isVideo && c.m.el.paused) c.m.el.play().catch(() => {});
  media.forEach(o => { if (o !== c && o.m !== c.m && o.m.isVideo && !o.m.el.paused) o.m.el.pause(); });
  const box = $('rStage').getBoundingClientRect(), ar = ratioAR(), h = Math.min(box.height * .6, box.width * .8 / ar), w = h * ar, p = $('rPrev'), dpr = Math.min(devicePixelRatio, 2);
  p.style.width = w + 'px'; p.style.height = h + 'px';
  if (p.width !== Math.round(w * dpr) || p.height !== Math.round(h * dpr)){ p.width = Math.round(w * dpr); p.height = Math.round(h * dpr); }
  drawCover(p.getContext('2d'), c.m.el, p.width, p.height);
  drawCover($('rBg').getContext('2d'), c.m.el, $('rBg').width, $('rBg').height);
}
requestAnimationFrame(ratioLoop);
document.querySelectorAll('.ropt').forEach(b => b.onclick = () => setRatio(b.dataset.r));
$('rPrevBtn').onclick = () => { const n = clips.filter(c => c.m).length; if (!n) return; rIdx = (rIdx - 1 + n) % n; renderRatio(); };
$('rNextBtn').onclick = () => { const n = clips.filter(c => c.m).length; if (!n) return; rIdx = (rIdx + 1) % n; renderRatio(); };
$('rContinue').onclick = () => showScreen('editor');
$('startEmpty').onclick = () => { if (!clips.length && !emptyLen) setEmptyLen(10); saveClips(); showScreen('ratio'); };   // no file: a blank 10 s canvas in the ratio you pick next
/* ---------- the cards shown after uploading ---------- */
function renderCards(){
  $('cardLogo').querySelector('em').textContent = objects.length ? `✓ ${objects.length} added` : '';
  $('cardText').querySelector('em').textContent = layers.length ? `✓ ${layers.length} added` : '';
  $('cardMusic').querySelector('em').textContent = aud ? '✓ ' + aud.name : '';
}
$('cardLogo').onclick = () => { showScreen('editor'); closeShape(); };
$('cardText').onclick = () => { const f = $('textForm'); f.hidden = !f.hidden; if (!f.hidden) $('textValue').focus(); };
$('textUpload').onclick = () => { showScreen('editor'); pendingText = null; $('ovlFile').click(); };
$('textForm').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('textValue').value.trim(); if (!text){ $('textValue').focus(); return; }
  const c = document.createElement('canvas'), x = c.getContext('2d'), font = '900 200px -apple-system, Helvetica, Arial, sans-serif';
  x.font = font; c.width = Math.ceil(x.measureText(text).width) + 60; c.height = 260;
  x.font = font; x.fillStyle = $('textColor').value; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, c.width / 2, 134);
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  $('textValue').value = ''; $('textForm').hidden = true; showScreen('editor');
  await new Promise(r => requestAnimationFrame(r));
  pendingText = null; await addFiles([new File([blob], text + '.png', {type: 'image/png'})]);
  const L = layers[layers.length - 1];
  if (L){ L.size = clamp(L.nw / L.nh * 16, 30, 90); if (layers.length === 1) resetLayerPos(L, false); else layoutLayer(L); syncSliders(); refreshBox(); saveLayers(); renderTracks(); }
});
$('cardMusic').onclick = () => $('audFile').click();
$('audFile').addEventListener('change', () => { if (document.body.dataset.screen === 'ratio' && $('audFile').files.length) showScreen('editor'); }, true);
['dragenter', 'dragover'].forEach(ev => $('start').addEventListener(ev, () => $('start').classList.add('over')));
['dragleave', 'drop'].forEach(ev => $('start').addEventListener(ev, e => { if (ev === 'drop' || !$('start').contains(e.relatedTarget)) $('start').classList.remove('over'); }));
$('startBtn').onclick = () => $('mediaFile').click();

/* ---------- GIF export (own encoder, 1-bit transparency) ---------- */
const BAYER = [0,8,2,10, 12,4,14,6, 3,11,1,9, 15,7,13,5];
const chan = (k, c) => c === 0 ? (k >> 10) & 31 : c === 1 ? (k >> 5) & 31 : k & 31;
function medianCut(hist, nColors){
  const items = []; for (let k = 0; k < 32768; k++) if (hist[k]) items.push(k);
  if (!items.length) return [[0,0,0]];
  const boxes = [items], count = b => { let s = 0; for (const k of b) s += hist[k]; return s; };
  while (boxes.length < nColors){
    let bi = -1, bc = -1;
    boxes.forEach((b, i) => { if (b.length > 1){ const c = count(b); if (c > bc){ bc = c; bi = i; } } });
    if (bi < 0) break;
    const b = boxes[bi]; let best = 0, br = -1;
    for (let c = 0; c < 3; c++){ let mn = 31, mx = 0; for (const k of b){ const v = chan(k, c); if (v < mn) mn = v; if (v > mx) mx = v; } if (mx - mn > br){ br = mx - mn; best = c; } }
    b.sort((p, q) => chan(p, best) - chan(q, best));
    let acc = 0, cut = 0; for (; cut < b.length - 1; cut++){ acc += hist[b[cut]]; if (acc >= bc / 2) break; }
    cut = Math.min(cut, b.length - 2);
    boxes.splice(bi, 1, b.slice(0, cut + 1), b.slice(cut + 1));
  }
  return boxes.map(b => { let r = 0, g = 0, bl = 0, t = 0;
    for (const k of b){ const n = hist[k]; r += chan(k,0)*n; g += chan(k,1)*n; bl += chan(k,2)*n; t += n; }
    return [Math.round(r/t*255/31), Math.round(g/t*255/31), Math.round(bl/t*255/31)]; });
}
function lzw(idx, out){
  const minCode = 8, clear = 256, eoi = 257; let codeSize = 9, maxcode = 511, next = 258, cur = 0, bits = 0;
  const emit = c => { cur |= c << bits; bits += codeSize; while (bits >= 8){ out.push(cur & 255); cur >>>= 8; bits -= 8; } };
  const grow = () => { if (next > maxcode && codeSize < 12){ codeSize++; maxcode = (1 << codeSize) - 1; } };
  const dict = new Map(); emit(clear);
  let prefix = idx[0];
  for (let i = 1; i < idx.length; i++){
    const k = idx[i], key = (prefix << 8) | k, v = dict.get(key);
    if (v !== undefined){ prefix = v; continue; }
    emit(prefix); grow();
    if (next < 4096) dict.set(key, next++);
    else { emit(clear); dict.clear(); next = 258; codeSize = 9; maxcode = 511; }
    prefix = k;
  }
  emit(prefix); grow(); emit(eoi);
  if (bits > 0) out.push(cur & 255);
}
function encodeGif(w, h, seq, palette, transparent, lut){
  const o = []; const s16 = v => { o.push(v & 255, (v >> 8) & 255); };
  for (const ch of 'GIF89a') o.push(ch.charCodeAt(0));
  s16(w); s16(h); o.push(0xF7, 0, 0);
  for (let i = 0; i < 256; i++){ const p = palette[i] || [0,0,0]; o.push(p[0], p[1], p[2]); }
  o.push(0x21, 0xFF, 0x0B); for (const ch of 'NETSCAPE2.0') o.push(ch.charCodeAt(0)); o.push(3, 1, 0, 0, 0);
  const cache = new Map();                       // repeated frames (loops / black pauses) are encoded only once
  for (const {f, d} of seq){
    o.push(0x21, 0xF9, 4, transparent ? 0x09 : 0x08); s16(d); o.push(255, 0);
    o.push(0x2C); s16(0); s16(0); s16(w); s16(h); o.push(0, 8);
    let data = cache.get(f);
    if (!data){
      const idx = new Uint8Array(w*h); for (let p = 0; p < idx.length; p++) idx[p] = f[p] & 0x8000 ? 255 : lut[f[p]];
      data = []; lzw(idx, data); cache.set(f, data);
    }
    for (let i = 0; i < data.length; i += 255){ const n = Math.min(255, data.length - i); o.push(n); for (let j = 0; j < n; j++) o.push(data[i+j]); }
    o.push(0);
  }
  o.push(0x3B);
  return new Uint8Array(o);
}
$('eGif').onclick = async () => {
  if (!needClips() || rec || forcePhase !== null) return;
  tlStop();
  const btn = $('eGif'); btn.disabled = true;
  try {
    const src = renderer.domElement, sc = +$('gifSize').value / Math.max(src.width, src.height);
    const w = Math.max(2, Math.round(src.width * sc)), h = Math.max(2, Math.round(src.height * sc));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d', {willReadFrequently: true});
    const transparent = $('tr').checked && !vid;
    const plan = tlPlan(25, 450);                                  // every frame of the timeline, each with its own second
    const frames = [], hist = new Uint32Array(32768);
    const nextFrame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const cl = v => v < 0 ? 0 : v > 255 ? 255 : v;
    try {
      for (let i = 0; i < plan.length; i++){
        const e = plan[i];
        if (e.black){ frames.push(null); continue; }
        await setExportFrame(e, nextFrame);                           // phase, texts and background video for this exact second
        paintBg(ctx, w, h);
        paintStack(ctx, src, w, h);
        paintNoise(ctx, w, h, noiseStep((tlNow || 0) * 1000));
        const d = ctx.getImageData(0, 0, w, h).data, f = new Uint16Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
          const p = y * w + x, o = p * 4;
          if (d[o+3] < 128){ f[p] = 0x8000; continue; }
          const off = (BAYER[(y&3)*4 + (x&3)] - 7.5) * .5;
          const k = (cl(d[o]+off) >> 3) << 10 | (cl(d[o+1]+off) >> 3) << 5 | (cl(d[o+2]+off) >> 3);
          f[p] = k; hist[k]++;
        }
        frames.push(f); setStatus(`GIF: capturing frame ${i + 1}/${plan.length}…`);
      }
    } finally { forcePhase = null; tlSeek(0); }
    const hasBlack = plan.some(e => e.black);
    const black = new Uint16Array(w * h);                           // opaque black frame (rgb555 = 0)
    setStatus('GIF: building palette…'); await new Promise(r => setTimeout(r));
    const palette = hasBlack ? [[0, 0, 0], ...medianCut(hist, 254)] : medianCut(hist, 255);   // keep pure black for the pauses
    const lut = new Uint8Array(32768);
    for (let k = 0; k < 32768; k++){
      const r = chan(k,0)*255/31, g = chan(k,1)*255/31, b = chan(k,2)*255/31; let bi = 0, bd = 1e9;
      for (let i = 0; i < palette.length; i++){ const p = palette[i], dd = (p[0]-r)**2 + (p[1]-g)**2 + (p[2]-b)**2; if (dd < bd){ bd = dd; bi = i; } }
      lut[k] = bi;
    }
    setStatus('GIF: encoding…'); await new Promise(r => setTimeout(r));
    const seq = plan.map((e, i) => ({f: e.black ? black : frames[i], d: Math.max(2, Math.round(e.sec * 100))}));
    const bytes = encodeGif(w, h, seq, palette, transparent, lut);
    download(new Blob([bytes], {type:'image/gif'}), 'logo-3d.gif');
    setStatus(`GIF saved · ${seq.length} frames · ${tlTotal().toFixed(1)} s · ${(bytes.length/1048576).toFixed(1)} MB${transparent ? ' · transparent' : ''}`);
  } catch (err){ console.error(err); setStatus('GIF export failed: ' + ((err && err.message) || String(err))); }
  finally { btn.disabled = false; }
};

/* ---------- reliable frame stepping for exports ----------
   Every exported frame must show exactly the state of its own second: the 3D phase, the texts that are visible, and the matching frame of the
   background video. The video element can stall after a heavy encoding step (then the same / an old frame is drawn), so each seek is verified
   and the video is reloaded if it did not arrive. */
const waitEvt = (el, ev, ms) => new Promise(res => { let d = false; const f = () => { if (!d){ d = true; el.removeEventListener(ev, f); res(true); } }; el.addEventListener(ev, f); setTimeout(() => { if (!d){ d = true; el.removeEventListener(ev, f); res(false); } }, ms); });
async function reviveVideo(){
  if (!vid || !vid.isVideo) return; const el = vid.el;
  try { el.pause(); const t = el.currentTime; el.load(); await waitEvt(el, 'loadeddata', 6000); el.currentTime = t; await waitEvt(el, 'seeked', 3000); } catch (err) {}
}
async function seekVid(t){
  if (!vid || !vid.isVideo) return; const el = vid.el; el.pause();
  for (let k = 0; k < 4; k++){
    const ok = Math.abs(el.currentTime - t) < .02 && !el.seeking && el.readyState >= 2;
    if (!ok){ const w = waitEvt(el, 'seeked', 2500); el.currentTime = t; await w; }
    if (!el.seeking && el.readyState >= 2 && Math.abs(el.currentTime - t) < .05){
      if (el.requestVideoFrameCallback) await new Promise(res => { let d = false; const f = () => { if (!d){ d = true; res(); } }; el.requestVideoFrameCallback(f); setTimeout(f, 250); });
      return true;
    }
    await reviveVideo();                                         // the picture did not arrive: reload the video and try again
  }
  return false;
}
async function setExportFrame(e, nextFrameFn){
  forcePhase = e.phase; tlNow = e.t; texSeed = texStep(e.t * 1000);       // the grain moves with the video's own clock, not the real one
  syncScene(e.t, true);
  if (vid){ await seekVid(vidT(e.t)); updateVideoEnv(); }
  await nextFrameFn();
  forcePhase = e.phase; tlNow = e.t;                              // nothing may have changed the clock while we waited
  if (vid && vid.isVideo && Math.abs(vid.el.currentTime - vidT(e.t)) > .1) await seekVid(vidT(e.t));
}
// expose for debugging
window.__app = {effTex, setLayerText, addTypedText, saveLayers, scene, get objects(){return objects}, get model(){return model}, get phase(){return phase}, get share(){return animShareV}, set force(v){forcePhase = v}, camera, controls, get layers(){return layers}, get tlNow(){return tlNow}, vis:(i, t) => visibleAt(layers[i], t), plan: (fps, m) => tlPlan(fps, m), addMedia: f => addMedia(f), addObject: f => addObject(f), get clips(){return clips}, get objects(){return objects}, seek: t => tlSeek(t)};

/* ---------- MOV export (ffmpeg.wasm: opaque H.264 or ProRes 422) ---------- */
let ffmpegP = null, movBusy = false;
const loadScript = src => new Promise((res, rej) => { const el = document.createElement('script'); el.src = src; el.onload = res; el.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(el); });
function getFFmpegModern(){
  if (ffmpegP) return ffmpegP;
  ffmpegP = (async () => {
    const CORE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm', LIB = 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/umd', UTIL = 'https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.1/dist/umd';
    setStatus('MOV: downloading encoder (first time only)…');
    await loadScript(UTIL + '/index.js'); await loadScript(LIB + '/ffmpeg.js');
    const {toBlobURL} = window.FFmpegUtil, ff = new window.FFmpegWASM.FFmpeg();
    ff.on('log', ({message}) => { (window.__ffLog = window.__ffLog || []).push(message); });
    await ff.load({
      coreURL: await toBlobURL(CORE + '/ffmpeg-core.js', 'text/javascript'),
      wasmURL: await toBlobURL(CORE + '/ffmpeg-core.wasm', 'application/wasm'),
      classWorkerURL: await toBlobURL(LIB + '/814.ffmpeg.js', 'text/javascript'),
    });
    return ff;
  })().catch(err => { ffmpegP = null; throw err; });
  return ffmpegP;
}
// Compatibility encoder: the same single-thread ffmpeg.wasm core, but run directly on the page — no Worker and no ES-module import,
// so it also works in browsers (e.g. Safari) that refuse the worker-based build. It needs no SharedArrayBuffer either.
// It encodes on the page itself, so the page can pause while it works.
async function loadFFmpegCompat(){
  const CORE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd', UTIL = 'https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.1/dist/umd';
  setStatus('MOV: loading the compatibility encoder (first time only)…');
  if (!window.FFmpegUtil) await loadScript(UTIL + '/index.js');
  const {toBlobURL} = window.FFmpegUtil;
  const coreURL = await toBlobURL(CORE + '/ffmpeg-core.js', 'text/javascript'), wasmURL = await toBlobURL(CORE + '/ffmpeg-core.wasm', 'application/wasm');
  await loadScript(coreURL);                                           // classic <script>: defines window.createFFmpegCore
  const core = await window.createFFmpegCore({mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({wasmURL, workerURL: coreURL}))}`});
  let progressCb = null;
  core.setLogger(() => {}); core.setProgress(p => progressCb && progressCb({progress: p.progress}));
  return {
    compat: true,
    async writeFile(n, d){ if (typeof n !== 'string' || d == null) throw new Error('encoder: bad file to write (' + n + ')'); core.FS.writeFile(n, d); },
    async readFile(n){ if (typeof n !== 'string') throw new Error('encoder: no output file was made (' + n + ') - no frames were encoded'); return core.FS.readFile(n); },
    async deleteFile(n){ try { core.FS.unlink(n); } catch (e) {} },
    async exec(args){ if (args.some(a => typeof a !== 'string')) throw new Error('encoder: bad argument ' + JSON.stringify(args)); core.setTimeout(-1); core.exec(...args); const ret = core.ret; core.reset(); return ret; },
    on(ev, fn){ if (ev === 'progress') progressCb = fn; }, off(ev){ if (ev === 'progress') progressCb = null; },
  };
}
let ffAny = null;
function getFFmpeg(){
  if (ffAny) return ffAny;
  const forceCompat = new URLSearchParams(location.search).get('ffmpeg') === 'compat';      // ?ffmpeg=compat forces the fallback
  ffAny = (async () => {
    if (!forceCompat){ try { return await getFFmpegModern(); } catch (err){ console.warn('Worker-based encoder failed, using compatibility mode:', err); } }
    return await loadFFmpegCompat();
  })().catch(err => { ffAny = null; throw err; });
  return ffAny;
}
let mp4Wanted = false;
$('eMov').onclick = async () => {
  const kind = mp4Wanted ? 'MP4' : 'MOV', testQ = testWanted; testWanted = false;
  if (!needClips() || rec || forcePhase !== null || movBusy) return;
  tlStop();
  movBusy = true; const btn = $('eMov'), allBtn = $('eAll'); btn.disabled = true; allBtn.disabled = true;
  const prevPR = renderer.getPixelRatio();
  try {
    const asMp4 = mp4Wanted; mp4Wanted = false;
    const codec = asMp4 || testQ ? 'h264' : $('movCodec').value; let H = testQ ? 540 : Math.max(1920, +$('movH').value || 0);      // always the best size (a small size saved by an older version is ignored)
    if (codec === 'prores' && H > 1280){ H = 1280; setStatus('ProRes is capped at 1280 px (files get very large) — using 1280.'); }
    const [W, outH] = exportSize(H), fps = 30; H = outH;
    const plan = tlPlan(fps, Infinity);                             // EVERY frame of the whole timeline, at the full 30 fps (nothing is skipped)
    const nFrames = plan.filter(e => !e.black).length;
    const alpha = false;                                            // MOV is always opaque: bg colour or background video behind the logo
    const ff = await getFFmpeg();
    // render at the exact export resolution for crisp frames
    renderer.setPixelRatio(1); renderer.setSize(W, H, false);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d', {willReadFrequently: true});
    const nextFrame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const bc = document.createElement('canvas'); bc.width = W; bc.height = H;
    { const bx = bc.getContext('2d'); bx.fillStyle = '#000'; bx.fillRect(0, 0, W, H); }
    await ff.writeFile('black.png', new Uint8Array(await (await new Promise(r => bc.toBlob(r, 'image/png'))).arrayBuffer()));
    const codecArgs = codec === 'prores'
      ? ['-c:v', 'prores_ks', '-profile:v', alpha ? '4444' : '3', '-pix_fmt', alpha ? 'yuva444p10le' : 'yuv422p10le', '-vendor', 'apl0']
      : ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', testQ ? '30' : '8', '-preset', testQ ? 'ultrafast' : (window.__movPreset || 'medium'), '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
    // Frames are rendered and encoded in chunks (then deleted), so memory stays small however long the video is; the chunks are joined at the end.
    const CH = window.__movChunk || 150, parts = []; let chunk = [], done = 0, warm = 0;
    const flush = async () => {
      if (!chunk.length) return;
      const k = parts.length; let list = 'ffconcat version 1.0\n', last = 'black.png';
      for (const e of chunk){ const fn = e.black ? 'black.png' : e.file; list += `file '${fn}'\nduration ${e.sec.toFixed(4)}\n`; last = fn; }
      list += `file '${last}'\n`;
      await ff.writeFile('list.txt', list);
      const onProg = ({progress}) => setStatus(`${kind}: encoding part ${k + 1} (${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%) — ${done}/${nFrames} frames done`);
      ff.on('progress', onProg);
      setStatus(ff.compat ? `MOV: encoding part ${k + 1}… (compatibility mode — the page may pause for a moment)` : `MOV: encoding part ${k + 1}…`);
      await new Promise(r => setTimeout(r, 60));
      const secs = chunk.reduce((a, e) => a + e.sec, 0);               // trim each part to its exact length so the parts add up to the true duration
      const code = await ff.exec(['-y', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-vf', 'fps=' + fps, ...codecArgs, '-frames:v', String(Math.max(1, Math.round(secs * fps))), `part${k}.mov`]);
      ff.off('progress', onProg);
      if (code !== 0) throw new Error('encoder exited with code ' + code);
      parts.push(`part${k}.mov`);
      for (const e of chunk) if (!e.black) await ff.deleteFile(e.file).catch(() => {});
      chunk = [];
      if (vid) await reviveVideo();                                     // the video decoder can stall after a long encoding step
      warm = 3;                                                         // the first frames after a long pause can come out stale: draw a few throw-away frames first
    };
    try {
      for (let i = 0; i < plan.length; i++){
        const e = plan[i];
        if (e.black){ chunk.push(e); }                              // a black pause is a single frame held for its duration
        else {
          for (; warm > 0; warm--){                                  // warm-up after the encoder ran: render this same frame again, discard it
            await setExportFrame(e, nextFrame); paintBg(ctx, W, H); await new Promise(r => setTimeout(r, 150));
          }
          await setExportFrame(e, nextFrame);                       // phase, texts and background video for this exact second
          paintBg(ctx, W, H);
          paintStack(ctx, renderer.domElement, W, H);
          if (!alpha && !vid){ ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = $('bgc').value; ctx.fillRect(0, 0, W, H); ctx.globalCompositeOperation = 'source-over'; }
          paintNoise(ctx, W, H, noiseStep((tlNow || 0) * 1000));
          e.file = 'f' + i + '.png';
          await ff.writeFile(e.file, new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer()));
          chunk.push(e); done++;
          setStatus(`${kind}: rendering frame ${done}/${nFrames}…`);
        }
        if (chunk.length >= CH) await flush();
      }
      await flush();
    } finally { forcePhase = null; tlSeek(0); renderer.setPixelRatio(prevPR); resize(); }
    let outName = parts[0];
    if (parts.length > 1){                                          // join the chunks without re-encoding
      setStatus(`${kind}: joining ${parts.length} parts…`); await new Promise(r => setTimeout(r, 60));
      await ff.writeFile('concat.txt', parts.map(n => `file '${n}'`).join('\n') + '\n');
      const code = await ff.exec(['-y', '-f', 'concat', '-safe', '0', '-i', 'concat.txt', '-c', 'copy', 'out.mov']);
      if (code !== 0) throw new Error('could not join the parts (code ' + code + ')');
      outName = 'out.mov';
    }
    if (aud){                                                       // add the sound track: looped / cut to the video length, no re-encoding of the picture
      setStatus(kind + ': adding the sound track…'); await new Promise(r => setTimeout(r, 60));
      let an = 'aud.' + aud.ext; await ff.writeFile(an, new Uint8Array(await aud.blob.arrayBuffer()));
      if (aud.s > .01 || aud.e < aud.dur - .02){                    // cut the chosen part first, then loop that part
        const c1 = await ff.exec(['-y', '-ss', aud.s.toFixed(3), '-t', (aud.e - aud.s).toFixed(3), '-i', an, '-c:a', 'pcm_s16le', 'trim.wav']);
        await ff.deleteFile(an).catch(() => {}); if (c1 === 0) an = 'trim.wav'; else await ff.writeFile(an = 'aud.' + aud.ext, new Uint8Array(await aud.blob.arrayBuffer()));
      }
      const [fi, fo] = fadeVals(), Tt = tlTotal(), fl = [];
      if (fi > 0) fl.push(`afade=t=in:st=0:d=${Math.min(fi, Tt).toFixed(3)}`);
      if (fo > 0) fl.push(`afade=t=out:st=${Math.max(0, Tt - fo).toFixed(3)}:d=${Math.min(fo, Tt).toFixed(3)}`);
      const afArgs = fl.length ? ['-af', fl.join(',')] : [];
      const code = await ff.exec(['-y', '-i', outName, '-stream_loop', '-1', '-i', an, '-t', tlTotal().toFixed(3), '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', ...afArgs, '-c:a', 'aac', '-b:a', '192k', 'outa.mov']);
      await ff.deleteFile(an).catch(() => {});
      if (code === 0){ outName = 'outa.mov'; } else setStatus('Could not add the sound — saving the video without it.');
    }
    if (asMp4){
      setStatus('MP4: finishing…'); await new Promise(r => setTimeout(r, 60));
      if (await ff.exec(['-y', '-i', outName, '-c', 'copy', '-movflags', '+faststart', 'out.mp4']) !== 0) throw new Error('could not write the MP4');
      outName = 'out.mp4';
    }
    const data = await ff.readFile(outName);
    for (const n of [...parts, 'out.mp4', 'out.mov', 'outa.mov', 'black.png', 'list.txt', 'concat.txt']) await ff.deleteFile(n).catch(() => {});
    download(new Blob([data], {type: asMp4 ? 'video/mp4' : 'video/quicktime'}), (asMp4 ? 'logo-3d' : 'logo-3d') + (testQ ? '-TEST' : '') + (asMp4 ? '.mp4' : '.mov'));
    setStatus(`${asMp4 ? 'MP4' : 'MOV'} saved · whole video · ${W}×${H} · ${tlTotal().toFixed(1)} s · ${nFrames} animated frames at ${fps} fps · ${(data.length / 1048576).toFixed(1)} MB · ${codec === 'prores' ? 'ProRes 422 HQ' : 'H.264'}`);
  } catch (err){ console.error(err); setStatus(kind + ' export failed: ' + (err && err.name && err.name !== 'Error' ? err.name + ' - ' : '') + ((err && err.message) || String(err))); }
  finally { movBusy = false; btn.disabled = false; allBtn.disabled = false; }
};

/* ---------- export the whole video (all frames) ---------- */
$('eAll').onclick = () => $('eMov').onclick();      // same as the MOV export: the whole timeline, every frame at the full 30 fps

/* ---------- autosave to a folder on this computer (needs server.py) ---------- */
const LSP = LS + '.';
function setDiskNote(state){
  const el = $('diskNote'); if (!el) return;
  const t = new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit'});
  el.style.color = state === 'error' ? '#ff8a80' : '';
  el.textContent = state === 'browser' ? 'Saved in this browser only. To also save on your computer, start the app with server.py.'
    : state === 'saving' ? 'Saving to your computer…'
    : state === 'error' ? 'Could not save to your computer — is server.py still running?'
    : `✓ Saved automatically on your computer · ${window.__diskDir || ''} · ${t}`;
}
function diskKeys(){ const o = {}; try { for (let i = 0; i < localStorage.length; i++){ const k = localStorage.key(i); if (k.startsWith(LSP)) o[k] = localStorage.getItem(k); } } catch (e) {} return o; }
function diskSoon(){ if (!diskOn) return; clearTimeout(diskT); diskT = setTimeout(diskSave, 700); }
async function diskSave(){
  if (!diskOn) return; clearTimeout(diskT); diskT = null; setDiskNote('saving');
  try {
    const r = await fetch('/api/studio', {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({v: 2, saved: new Date().toISOString(), keys: diskKeys()})});
    setDiskNote(r.ok ? 'saved' : 'error');
  } catch (e) { setDiskNote('error'); }
}
async function diskPutMedia(id, blob, name){
  const r = await fetch('/api/media/' + id, {method: 'PUT', headers: {'X-Filename': encodeURIComponent(name || id), 'Content-Type': blob.type || 'application/octet-stream'}, body: blob});
  if (!r.ok) throw new Error('media save failed');
}
let exportsOn = false;
async function diskLoad(){
  let info;
  try { const r = await fetch('/api/info', {cache: 'no-store'}); if (!r.ok) throw 0; info = await r.json(); } catch (e) { setDiskNote('browser'); $('exportNote').textContent = 'Exports go to your browser’s Downloads folder. Start the app with server.py to save them straight into a folder on your computer.'; return; }
  exportsOn = true; window.__diskDir = info.dir; window.__exportDir = info.exportDir;
  $('exportNote').textContent = 'Exports are saved automatically on your computer in: ' + info.exportDir; $('openExports').style.display = '';
  if (!info.studio){ setDiskNote('browser'); return; }          // an older server is running: it cannot keep this project on disk
  diskOn = true;
  if (!Object.keys(diskKeys()).length){                         // nothing in this browser yet: open the project from the folder
    try { const r = await fetch('/api/studio', {cache: 'no-store'}); if (r.ok){ const p = await r.json(); Object.entries(p.keys || {}).forEach(([k, v]) => localStorage.setItem(k, v)); } } catch (e) {}
  }
  setDiskNote('saved');
}
document.addEventListener('visibilitychange', () => { if (document.hidden && diskT) diskSave(); });
$('openExports').onclick = () => fetch('/api/open-exports', {method: 'POST'}).catch(() => setStatus('Could not open the folder.'));

/* ---------- save / restore (localStorage) ---------- */
const settingFields = () => [...document.querySelectorAll('aside select, aside input, #shape select, #shape input, #common input')].filter(e => e.id && e.type !== 'file' && !e.dataset.nosave);
// ---- undo / redo: a history of your edits — texts (times, rows, place, size, image), clips, settings and the logo ----
const urlOf = u => { let i = urlList.indexOf(u); if (i < 0){ i = urlList.length; urlList.push(u); } return i; };   // big data URLs are stored once
function snapshot(){
  const settings = {}; settingFields().forEach(e => settings[e.id] = e.type === 'checkbox' ? e.checked : e.value);
  return JSON.stringify({bass: bassFx, clips: clipMeta(), objects: objects.map(o => ({id: o.id, name: o.name, u: o.src ? urlOf(o.src) : -1, preset: o.preset, from: o.from, to: o.to, size: o.size || 100, px: o.px || 0, py: o.py || 0, bg: o.bg, back: o.back, shotsOn: !!o.shotsOn, shots: o.shots || [], holds: o.holds || [], tex: o.tex, lane: o.lane || 0, bassAmt: o.bassAmt, turn: o.turn, bass: o.bass})), ratio, settings, sel: layers.indexOf(sel),
    layers: layers.map(L => ({u: urlOf(L.url), name: L.name, ox: L.ox, oy: L.oy, size: L.size, op: L.op, free: L.free, front: L.front, blend: L.blend, blur: L.blur, tex: L.tex, noBlink: L.noBlink, shotsOn: L.shotsOn, shots: L.shots, tFrom: L.tFrom, tTo: L.tTo, row: L.row, txt: L.txt, bass: L.bass, bassAmt: L.bassAmt, bo: L.bo, blinkBpm: L.blinkBpm, noTex: L.noTex, bassOnly: L.bassOnly}))});
}
function histButtons(){
  const u = $('tlUndo'), r = $('tlRedo'); if (!u) return;
  u.disabled = histIdx <= 0; r.disabled = histIdx >= hist.length - 1; u.style.opacity = u.disabled ? .4 : 1; r.style.opacity = r.disabled ? .4 : 1;
}
function histPush(){ if (performance.now() < histMuteUntil) return; clearTimeout(histT); histT = setTimeout(histCommit, 350); }   // drags / slider moves become one step
function histCommit(){
  histT = null; if (performance.now() < histMuteUntil) return;
  const snap = snapshot(); if (hist[histIdx] === snap) return;
  hist.length = histIdx + 1; hist.push(snap); histIdx = hist.length - 1;
  if (hist.length > 80){ hist.shift(); histIdx--; }
  histButtons();
}
function histFlush(){ if (histT){ clearTimeout(histT); histCommit(); } }
async function histApply(str){
  const S = JSON.parse(str); histBusy = true; histMuteUntil = Infinity;
  try {
    clips = S.clips.map(c => ({...c, m: mediaReg.get(c.id) || null}));
    applySettings(S.settings); setRatio(S.ratio, true); lsSet(LS + '.ratio', S.ratio);
    activateModels([], null); setBass(S.bass); syncBassUi();
    objects = S.objects.map(d => { let o = objReg.get(d.id); if (!o){ o = {id: d.id, name: d.name, src: d.u >= 0 ? urlList[d.u] : undefined, preset: d.preset, img: null, model: null}; objReg.set(d.id, o); } o.from = d.from; o.to = d.to; o.size = d.size || 100; o.px = d.px || 0; o.py = d.py || 0; if (d.bg) o.bg = d.bg; o.back = !!d.back; o.shotsOn = !!d.shotsOn; o.shots = d.shots || []; o.holds = d.holds || []; o.tex = d.tex; o.lane = d.lane || 0; o.bass = d.bass; o.turn = d.turn; o.bassAmt = d.bassAmt; return o; });
    for (const o of objects) if (!o.model){ if (!o.preset) o.img = o.img || await loadImg(o.src); build(o); }
    layers.forEach(L => L.el.remove()); layers = []; sel = null; ovlHover = null; ovlDrag = null; ovlResize = null;
    for (const d of S.layers) await addLayer(urlList[d.u], d.name, {ox: d.ox, free: d.free, front: d.front, blend: d.blend, blur: d.blur, tex: d.tex, oy: d.oy, size: d.size, op: d.op, noBlink: d.noBlink, shotsOn: d.shotsOn, shots: d.shots, tFrom: d.tFrom, tTo: d.tTo, row: d.row, txt: d.txt, bass: d.bass, bassAmt: d.bassAmt, bo: d.bo, blinkBpm: d.blinkBpm, noTex: d.noTex, bassOnly: d.bassOnly});
    select(S.sel >= 0 ? (layers[S.sel] || null) : null);
    saveLayers(); saveSettings(); lsSet(LS + '.clips', JSON.stringify(clipMeta())); lsSet(LS + '.objects', JSON.stringify(objMeta())); renderTimeline(); renderRatio();
    layoutOverlay();          // the preview changes size while rows are rebuilt: place the texts again at the final size
  } finally { histMuteUntil = performance.now() + 900; histBusy = false; histButtons(); }
}
async function histUndo(){
  if (histBusy) return; histFlush();
  if (histIdx <= 0){ setStatus('Nothing to undo.'); return; }
  histIdx--; await histApply(hist[histIdx]); histButtons(); setStatus('Undone — ⇧⌘Z / Ctrl+Y brings it back.');
}
async function histRedo(){
  if (histBusy) return;
  if (histIdx >= hist.length - 1){ setStatus('Nothing to redo.'); return; }
  histIdx++; await histApply(hist[histIdx]); histButtons(); setStatus('Redone.');
}
$('tlUndo').onclick = histUndo; $('tlRedo').onclick = histRedo;
document.addEventListener('keydown', e => {                   // ⌘Z / Ctrl+Z = undo, ⇧⌘Z / Ctrl+Y = redo
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'z'){ e.preventDefault(); if (e.shiftKey) histRedo(); else histUndo(); }
  else if (k === 'y' && e.ctrlKey){ e.preventDefault(); histRedo(); }
});
function saveSettings(){
  const o = {}; settingFields().forEach(e => o[e.id] = e.type === 'checkbox' ? e.checked : e.value);
  lsSet(LS + '.settings', JSON.stringify(o));
  histPush();
}
let saveTimer;
['input', 'change'].forEach(ev => [document.querySelector('aside'), $('shape'), $('common')].forEach(el => el.addEventListener(ev, () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveSettings, 300); })));
function applySettings(o){
  settingFields().forEach(e => { if (!(e.id in o)) return; if (e.type === 'checkbox') e.checked = !!o[e.id]; else e.value = o[e.id]; });
  if ($('tex').value === 'custom' && !customTexCanvas) $('tex').value = 'none';
  // refresh readouts / visibility without triggering the "shiny finish" auto-preset
  settingFields().forEach(e => { if (['mat', 'tex', 'vidReflect'].includes(e.id)) return; e.dispatchEvent(new Event('input')); });
  $('texOpts').style.display = $('tex').value === 'none' ? 'none' : '';
  $('texUpRow').style.display = $('tex').value === 'custom' ? '' : 'none';
  view.style.background = $('bgc').value; applyLighting(); syncShape(); rebuild();
}
function restoreSettings(){
  const raw = lsGet(LS + '.settings'); if (!raw) return;
  let o; try { o = JSON.parse(raw); } catch (e) { return; }
  applySettings(o);
}
// --- camera view (rotation / position / zoom): saved after every orbit / pan / zoom, scaled by the frame fit so it survives resizes ---
function saveView(){
  if (!fitLast) return;
  const p = camera.position, t = controls.target;
  lsSet(LS + '.view', JSON.stringify({p: [p.x / fitLast, p.y / fitLast, p.z / fitLast], t: [t.x / fitLast, t.y / fitLast, t.z / fitLast]}));
}
// the orbit keeps coasting briefly after you let go (damping), so save once it has settled — and again when the page closes
controls.addEventListener('end', () => { viewDirty = true; viewStable = 0; });   // the animation loop saves once the camera has stopped coasting
window.addEventListener('pagehide', saveView);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveView(); });
function restoreView(){
  let v = null; try { v = JSON.parse(lsGet(LS + '.view') || 'null'); } catch (e) {}
  if (!v || !Array.isArray(v.p) || !Array.isArray(v.t) || !v.p.concat(v.t).every(Number.isFinite)) return;
  camera.position.set(v.p[0] * fitLast, v.p[1] * fitLast, v.p[2] * fitLast);
  controls.target.set(v.t[0] * fitLast, v.t[1] * fitLast, v.t[2] * fitLast);
  controls.update();
}
$('viewReset').onclick = () => { lsDel(LS + '.view'); camera.position.set(0, 0, fitLast); controls.target.set(0, 0, 0); controls.update(); };
async function wipeLocal(){
  Object.keys(diskKeys()).forEach(k => localStorage.removeItem(k));
  try { await idb.tx('readwrite', st => st.clear()); } catch (e) {}
}
$('projName').value = lsGet(LS + '.name') || '';
$('projName').addEventListener('input', e => { const v = e.target.value.trim(); if (v) lsSet(LS + '.name', v); else lsDel(LS + '.name'); });
$('projName').addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') e.target.blur(); });
async function parkCurrent(label){                       // keep the current project in the "My projects" list (only if it has something in it)
  if (!diskOn || !hasProject()) return true;
  clearTimeout(saveTimer); saveSettings(); saveClips(); saveObjects(); saveLayers();   // anything still waiting to be written goes in first
  await diskSave();
  const name = (label || '') + ($('projName').value.trim() || (clips.find(c => c.name) || {}).name || 'Untitled');
  const r = await fetch('/api/projects/park?name=' + encodeURIComponent(name.replace(/\.[a-z0-9]+$/i, '')), {method: 'POST'}).catch(() => null);
  return !!(r && r.ok);
}
$('reset').onclick = async () => {
  if (!diskOn){ if (!confirm('Start a new project? This browser cannot keep the old one: the current clips, 3D objects and texts are removed.')) return; }
  else if (!confirm('Save this project and start a new one? You can come back to this one from "My projects".')) return;
  if (!await parkCurrent()){ setStatus('Could not save the current project, so nothing was changed.'); return; }
  const wasOn = diskOn; diskOn = false; clearTimeout(diskT);
  await wipeLocal();
  if (wasOn) await fetch('/api/studio', {method: 'DELETE'}).catch(() => {});
  location.reload();
};
async function openProjList(){
  const box = $('projRows'); box.textContent = 'Loading…'; $('projList').hidden = false;
  let list = []; try { list = (await (await fetch('/api/projects', {cache: 'no-store'})).json()).projects || []; } catch (e) {}
  box.textContent = ''; if (!list.length){ box.textContent = 'No saved projects yet. "Save & start a new project" puts the current one here.'; return; }
  list.forEach(p => {
    const row = document.createElement('div'); row.className = 'prow';
    const pv = document.createElement('div'); pv.className = 'ppv';            // little picture of the project's first image / video
    if (p.preview){
      const src = '/api/media/' + p.preview.id;
      if (p.preview.kind === 'video'){ const v = document.createElement('video'); v.src = src + '#t=0.4'; v.muted = true; v.preload = 'metadata'; v.playsInline = true; pv.appendChild(v); }
      else { const im = document.createElement('img'); im.src = src; im.loading = 'lazy'; pv.appendChild(im); }
    } else pv.textContent = '▦';
    row.appendChild(pv);
    const t = document.createElement('span'); t.textContent = p.name; const s = document.createElement('small'); s.textContent = `${p.clips} clip${p.clips === 1 ? '' : 's'} · ${p.saved ? new Date(p.saved).toLocaleString([], {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'}) : ''}`; t.appendChild(s);
    const o = document.createElement('button'); o.textContent = 'Open'; o.onclick = () => openSavedProject(p.file);
    const cp = document.createElement('button'); cp.textContent = 'Copy'; cp.title = 'Make a copy in this list'; cp.onclick = async () => { await fetch('/api/projects/copy?file=' + encodeURIComponent(p.file), {method: 'POST'}); openProjList(); };
    const rn = document.createElement('button'); rn.textContent = 'Rename'; rn.title = 'Give this project another name';
    const startRename = () => {                                  // the name turns into a text box: Enter saves, Esc cancels
      const inp = document.createElement('input'); inp.value = p.name; inp.maxLength = 50; inp.dataset.nosave = '1'; inp.style.cssText = 'flex:1;min-width:0;background:#111;color:#fff;border:1px solid #9d8bff;border-radius:6px;padding:5px 8px;font:inherit';
      t.replaceWith(inp); inp.focus(); inp.select(); let done = false;
      const finish = async ok => { if (done) return; done = true; const v = inp.value.trim(); if (ok && v && v !== p.name) await fetch('/api/projects/rename?file=' + encodeURIComponent(p.file) + '&name=' + encodeURIComponent(v), {method: 'POST'}).catch(() => {}); openProjList(); };
      inp.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') finish(false); };
      inp.onblur = () => finish(true);
    };
    rn.onclick = startRename; t.ondblclick = startRename;
    const x = document.createElement('button'); x.className = 'pdel'; x.textContent = 'Delete'; x.title = 'Delete this saved project';
    x.onclick = async () => { if (!confirm(`Delete "${p.name}" for good?`)) return; await fetch('/api/projects/' + p.file, {method: 'DELETE'}); openProjList(); };
    row.append(t, o, rn, cp, x); box.appendChild(row);
  });
}
async function openSavedProject(file){
  if (clips.length && !confirm('Open this project? The current one is saved to "My projects" first.')) return;
  if (!await parkCurrent()){ setStatus('Could not save the current project, so nothing was changed.'); return; }
  const r = await fetch('/api/projects/restore?file=' + encodeURIComponent(file), {method: 'POST'}).catch(() => null);
  if (!r || !r.ok){ setStatus('Could not open that project.'); return; }
  diskOn = false; clearTimeout(diskT); await wipeLocal();
  try { const p = await (await fetch('/api/studio', {cache: 'no-store'})).json(); Object.entries(p.keys || {}).forEach(([k, v]) => localStorage.setItem(k, v)); if (p.name) localStorage.setItem(LS + '.name', p.name); } catch (e) {}   // put it straight into the browser: nothing can overwrite it before the reload
  location.reload();
}
$('dupProject').onclick = async () => {            // the original goes to "My projects"; you carry on in this one, which is now the copy
  if (!diskOn){ setStatus('Copying needs the saving server (start-logo3d.command).'); return; }
  if (!clips.length){ setStatus('Nothing to copy yet.'); return; }
  const ok = await parkCurrent('Original of ');
  setStatus(ok ? 'Done: the original is saved in My projects. You are working on the copy now.' : 'Could not copy the project.');
};
$('myProjects').onclick = openProjList; $('startProjects').onclick = openProjList; $('projClose').onclick = () => { $('projList').hidden = true; };
$('projList').addEventListener('pointerdown', e => { if (e.target === $('projList')) $('projList').hidden = true; });
async function mediaBlob(c){                        // from the browser's store, else from the project folder
  let rec = null; try { rec = await idb.get('media:' + c.id); } catch (e) {}
  if (rec && rec.blob){ if (diskOn) fetch('/api/media/' + c.id, {method: 'HEAD'}).then(r => { if (!r.ok) return diskPutMedia(c.id, rec.blob, rec.name); }).catch(() => {}); return rec.blob; }
  if (!diskOn) return null;
  const r = await fetch('/api/media/' + c.id); if (!r.ok) return null;
  const blob = await r.blob(); idb.put('media:' + c.id, {blob, name: c.name, type: blob.type}).catch(() => {}); return blob;
}
(async function init(){
  histMuteUntil = Infinity;                                        // loading is not an edit
  setStatus('');
  await diskLoad();
  emptyLen = +lsGet(LS + '.emptylen') || 0;                         // the saved length of an empty-canvas project (the browser's own copy was empty until the server one arrived)
  fetch('/api/projects', {cache: 'no-store'}).then(r => r.json()).then(d => { $('startProjects').hidden = !(d.projects || []).length; }).catch(() => {});
  const texUrl = lsGet(LS + '.tex');
  if (texUrl) await new Promise(r => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = c.height = TS;
    c.getContext('2d').drawImage(im, 0, 0, TS, TS); customTexCanvas = c; r(); }; im.onerror = r; im.src = texUrl; });
  buildMatTiles();
  buildLibrary();
  buildLightTiles();
  restoreSettings();
  syncShape();
  restoreView();
  setRatio(lsGet(LS + '.ratio') || '9:16', true);
  const read = k => { try { return JSON.parse(lsGet(LS + k) || '[]'); } catch (e) { return []; } };
  const startText = $('start').querySelector('p'), startHTML = startText.innerHTML;
  if (read('.clips').length){ startText.textContent = 'Loading your project…'; $('startBtn').style.visibility = 'hidden'; }
  for (const c of read('.clips')){
    if (c.kind === 'black' || c.kind === 'color'){ clips.push({...c, m: null}); continue; }
    try { const blob = await mediaBlob(c); if (!blob) throw new Error('missing'); clips.push({...c, m: await makeMedia(c.id, blob, c.name)}); }
    catch (e) { setStatus('Could not bring back ' + c.name); }
  }
  for (const d of read('.objects')){
    try { const o = {...d, img: d.preset ? null : await loadImg(d.src), model: null}; objects.push(o); objReg.set(o.id, o); build(o); } catch (e) {}
  }
  await restoreLayers();
  try { const sb = lsGet(LS + '.bass'); if (sb) setBass(JSON.parse(sb)); else { const ob = objects.find(o => o.bass); if (ob){ setBass({...ob.bass, on: true}); } } } catch (e) {}      // old projects: the setting used to live on a logo
  syncBassUi();
  try { bgSegs = JSON.parse(lsGet(LS + '.bgsegs') || '[]').filter(s => s && s.id); } catch (e) { bgSegs = []; }
  bgSegs.forEach(s => { if (s.kind === 'image') bgImage(s); }); renderBgTrack();
  try { const ra = await idb.get('bgaudio'); if (ra && ra.blob) setAudio(new File([ra.blob], ra.name || 'audio', {type: ra.type || ra.blob.type}), true); } catch (e) {}
  if (!aud){ try {                                                   // the browser could not keep it (Safari, big file): the copy on disk brings the music back
    const r = await fetch(window.__bgAudioUrl || '/api/media/bgaudio'); if (r.ok){ const b = await r.blob(), tr = JSON.parse(lsGet(LS + '.audTrim') || 'null'); const nm = (tr && tr.name) || 'audio.wav', hd = new Uint8Array(await b.slice(0, 12).arrayBuffer()), tx = String.fromCharCode(...hd), ext = (nm.split('.').pop() || '').toLowerCase();
      const mime = tx.startsWith('RIFF') && tx.includes('WAVE') ? 'audio/wav' : tx.startsWith('ID3') || (hd[0] === 255 && (hd[1] & 224) === 224) ? 'audio/mpeg' : tx.slice(4, 8) === 'ftyp' ? 'audio/mp4' : tx.startsWith('OggS') ? 'audio/ogg' : tx.startsWith('fLaC') ? 'audio/flac' : ({mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg'})[ext] || 'audio/mpeg';   // the server sends no type; Safari will not play a blob without a right one
      setAudio(new File([b.slice(0, b.size, mime)], nm, {type: mime}), true); }
  } catch (e) {} }
  startText.innerHTML = startHTML; $('startBtn').style.visibility = '';
  if (objects.length){ selObj = (objectAt(0) || objects[0]).id; openShape(); }   // a project with a 3D element opens in its editor
  syncShape();
  showScreen(clips.length || emptyLen ? (location.hash === '#ratio' ? 'ratio' : 'editor') : 'start');
  addEventListener('hashchange', () => { if (location.hash === '#ratio' && clips.length) showScreen('ratio'); });   // studio.html#ratio opens the ratio screen
  await new Promise(r => setTimeout(r, 500));                      // let the first render settle, then start the undo history from here
  hist = []; histIdx = -1; clearTimeout(histT); histT = null; histMuteUntil = 0; histCommit();
})();
