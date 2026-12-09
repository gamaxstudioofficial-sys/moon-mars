// «Встать на Марс»: круговые панорамы с поверхности Марса и Луны, по которым можно осмотреться.
// Панорама — длинная картинка, развёрнутая вокруг наблюдателя: по горизонтали азимут, по вертикали
// высота над горизонтом. Шейдер для каждой точки экрана считает, в какую сторону она смотрит,
// и берёт цвет из нужного места картинки. Осматриваться можно мышью, пальцем или поворотом телефона.
// Список панорам лежит в data/panoramas.json, сами снимки (NASA) — в assets/pano.

const $ = (id) => document.getElementById(id);
const RAD = Math.PI / 180;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

let list = null;
/** Список панорам (загружается один раз). */
export function loadPanos() {
  list ||= fetch('data/panoramas.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((j) => (j.items || []).filter((p) => p.id && p.file && p.span > 0 && p.top > p.bottom))
    .catch(() => []);
  return list;
}

const VERT = `#version 300 es
in vec2 aPos; out vec2 vPos;
void main() { vPos = aPos; gl_Position = vec4(aPos, 0., 1.); }`;
const FRAG = `#version 300 es
precision highp float;
in vec2 vPos; out vec4 color;
uniform sampler2D uTex, uSkyTex;
uniform float uYaw, uPitch;   // куда смотрим: поворот вправо и подъём взгляда, радианы
uniform float uTan, uAspect;  // тангенс половины угла обзора по вертикали; ширина экрана к высоте
uniform float uSpan, uTop, uBottom; // охват панорамы по горизонту; верхний и нижний край над горизонтом, радианы
uniform float uHasSky, uMix;  // есть ли небо (у Луны оно чёрное); проявление картинки при загрузке
const float PI = 3.141592653589793;
void main() {
  // Луч через точку экрана, затем наклон взгляда и поворот.
  vec3 d = normalize(vec3(vPos.x * uAspect * uTan, vPos.y * uTan, 1.));
  float cp = cos(uPitch), sp = sin(uPitch);
  d = vec3(d.x, d.y * cp + d.z * sp, d.z * cp - d.y * sp);
  float cy = cos(uYaw), sy = sin(uYaw);
  d = vec3(d.x * cy + d.z * sy, d.y, d.z * cy - d.x * sy);
  float az = atan(d.x, d.z), el = asin(clamp(d.y, -1., 1.));
  float u = az / uSpan + .5, v = (uTop - el) / (uTop - uBottom);
  vec3 c = texture(uTex, vec2(u, clamp(v, .002, .998))).rgb;
  float lum = max(c.r, max(c.g, c.b));
  if (uHasSky > .5) {
    // Цвет неба в этом направлении: заранее усреднён по снятой части неба и сглажен.
    vec3 sky = texture(uSkyTex, vec2(u, .5)).rgb;
    // Чёрные участки выше горизонта — места, которые камера не сняла: там должно быть небо.
    if (el > -.03) c = mix(sky, c, smoothstep(.04, .13, lum));
    // Выше верхнего края снимка небо продолжается.
    c = mix(c, sky, smoothstep(.014, 0., v)); // переход начинаем чуть ниже края: у многих снимков он затемнён
  }
  // Ниже нижнего края панорамы плавно уходим в темноту.
  c *= 1. - smoothstep(1., 1.06, v);
  // Неполная панорама: за её краями по сторонам ничего нет.
  if (uSpan < 2. * PI - .01) c *= 1. - smoothstep(.5, .51, abs(u - .5));
  color = vec4(c * uMix, 1.);
}`;

const view = { gl: null, prog: null, u: {}, tex: null, flat: false, raf: 0, pano: null, token: 0,
  yaw: 0, pitch: 0, fov: 60, vel: [0, 0], auto: false, mix: 0, skyTex: null, maxTex: 4096, prev: 0,
  gyro: false, gyroOffset: null, dragging: false };

function setup() {
  const canvas = $('pano-canvas');
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl) { view.flat = true; return; } // без WebGL2 покажем панораму обычной прокручиваемой картинкой
  const compile = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { view.flat = true; return; }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  for (const n of ['uTex', 'uYaw', 'uPitch', 'uTan', 'uAspect', 'uSpan', 'uTop', 'uBottom', 'uSkyTex', 'uHasSky', 'uMix']) view.u[n] = gl.getUniformLocation(prog, n);
  view.gl = gl; view.prog = prog;
  view.maxTex = Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096);
}

// Пределы взгляда: панорама охватывает только полосу вокруг горизонта, заглядывать за её края незачем.
function limits(p) {
  const canvas = $('pano-canvas'), aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
  // Сколько неба можно показать выше края снимка. У Луны небо чёрное и продолжается естественно;
  // у Марса дорисованное небо заметно отличается от снятого, поэтому высоко смотреть не даём (ragged: край рваный).
  const skyRoom = !p.sky ? 34 : p.ragged ? 3 : 10;
  const maxFov = Math.min(88, p.top + skyRoom - p.bottom);
  const fov = clamp(view.fov, 16, maxFov);
  const fovX = 2 * Math.atan(Math.tan((fov * RAD) / 2) * aspect) / RAD;
  const pitchMin = p.bottom + fov / 2, pitchMax = Math.max(pitchMin, p.top + skyRoom - fov / 2);
  const yawMax = p.span >= 359 ? Infinity : Math.max(0, (p.span - fovX) / 2);
  return { fov, fovX, pitchMin, pitchMax, yawMax, maxFov, aspect };
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('не загрузилась панорама'));
    img.src = url;
  });
}
// Положить картинку в текстуру. Слишком широкую для этой видеокарты сначала уменьшаем.
function upload(img, p) {
  const gl = view.gl;
  let src = img;
  if (img.naturalWidth > view.maxTex) {
    const c = document.createElement('canvas');
    c.width = view.maxTex; c.height = Math.round((img.naturalHeight * view.maxTex) / img.naturalWidth);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    src = c;
  }
  if (view.tex) gl.deleteTexture(view.tex);
  view.tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, view.tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, p.span >= 359 ? gl.REPEAT : gl.CLAMP_TO_EDGE); // полный круг замыкается сам на себя
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}
// Цвет неба по направлениям: в каждом столбце снимка берём цвет у самого верха снятой части неба и сглаживаем
// по соседним столбцам. Из этой полоски шейдер берёт цвет для неснятых участков и для неба выше края снимка:
// продолжение получается того же цвета, что и край настоящего неба, и шов почти не виден.
function skyStrip(img, p) {
  const N = 256, out = new Uint8Array(N * 4);
  let avg = [158, 132, 108]; // обычный рыжеватый цвет марсианского неба, если прочитать снимок не удалось
  try {
    const c = document.createElement('canvas');
    c.width = N; c.height = Math.max(8, Math.round((img.naturalHeight / img.naturalWidth) * N));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const rows = Math.max(2, Math.floor(c.height * (p.top / (p.top - p.bottom)) * 0.85)); // до горизонта, с запасом
    const d = ctx.getImageData(0, 0, N, rows).data, cols = [];
    let R = 0, G = 0, B = 0, n = 0;
    for (let x = 0; x < N; x++) {
      let r = 0, g = 0, b = 0, k = 0, first = -1;
      for (let y = 0; y < rows && k < 3; y++) {
        const i = (y * N + x) * 4;
        if (Math.max(d[i], d[i + 1], d[i + 2]) <= 70) continue;
        if (first < 0) { first = y; continue; } // самую верхнюю точку пропускаем: на границе она затемнена
        r += d[i]; g += d[i + 1]; b += d[i + 2]; k++;
      }
      cols.push(k ? [r / k, g / k, b / k] : null);
      R += r; G += g; B += b; n += k;
    }
    if (n > 30) avg = [R / n, G / n, B / n];
    // Сглаживаем по кругу, чтобы на небе не было вертикальных полос.
    for (let x = 0; x < N; x++) {
      let r = 0, g = 0, b = 0, k = 0;
      for (let dx = -7; dx <= 7; dx++) {
        const col = cols[(x + dx + N) % N] || avg, w = 8 - Math.abs(dx);
        r += col[0] * w; g += col[1] * w; b += col[2] * w; k += w;
      }
      out.set([r / k, g / k, b / k, 255], x * 4);
    }
  } catch (e) {
    for (let x = 0; x < N; x++) out.set([...avg, 255], x * 4);
  }
  const gl = view.gl;
  if (view.skyTex) gl.deleteTexture(view.skyTex);
  view.skyTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, view.skyTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, N, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, out);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, p.span >= 359 ? gl.REPEAT : gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0);
}

function frame(ts) {
  view.raf = requestAnimationFrame(frame);
  const p = view.pano, gl = view.gl, canvas = $('pano-canvas');
  if (!p || !gl) return;
  const dt = Math.min(0.05, (ts - (view.prev || ts)) / 1000);
  view.prev = ts;
  const L = limits(p);
  view.fov = L.fov;
  if (!view.dragging) {
    // Инерция после броска; пока панораму не трогали, она медленно поворачивается сама.
    view.yaw += view.vel[0] * dt; view.pitch += view.vel[1] * dt;
    const k = Math.exp(-dt * 3);
    view.vel = [view.vel[0] * k, view.vel[1] * k];
    if (view.auto && !view.gyro) view.yaw += 2.2 * dt;
  }
  view.pitch = clamp(view.pitch, L.pitchMin, L.pitchMax);
  if (L.yawMax !== Infinity) view.yaw = clamp(view.yaw, -L.yawMax, L.yawMax);
  view.mix = Math.min(1, view.mix + dt * 2.2);

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  gl.viewport(0, 0, w, h);
  const u = view.u;
  gl.uniform1i(u.uTex, 0);
  gl.uniform1f(u.uYaw, view.yaw * RAD); gl.uniform1f(u.uPitch, view.pitch * RAD);
  gl.uniform1f(u.uTan, Math.tan((view.fov * RAD) / 2)); gl.uniform1f(u.uAspect, L.aspect);
  gl.uniform1f(u.uSpan, p.span * RAD); gl.uniform1f(u.uTop, p.top * RAD); gl.uniform1f(u.uBottom, p.bottom * RAD);
  gl.uniform1i(u.uSkyTex, 1); gl.uniform1f(u.uHasSky, p.sky && view.skyTex ? 1 : 0);
  gl.uniform1f(u.uMix, view.tex ? view.mix : 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

// ---------- Управление ----------
function bind() {
  const c = $('pano-canvas'), touches = new Map();
  let last = null, lastT = 0, pinch = 0;
  const gap = () => { const [a, b] = [...touches.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; };
  const perPx = () => view.fov / Math.max(1, c.clientHeight); // сколько градусов в одной точке экрана
  c.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    try { c.setPointerCapture(e.pointerId); } catch { /* указатель уже отпущен */ }
    view.dragging = true; view.auto = false; view.vel = [0, 0];
    if (touches.size === 2) { pinch = gap(); return; }
    last = [e.clientX, e.clientY]; lastT = performance.now();
    c.classList.add('grab');
  });
  c.addEventListener('pointermove', (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && touches.size >= 2) { const d = gap(); view.fov *= pinch / d; pinch = d; return; }
    if (!last) return;
    const now = performance.now(), dt = Math.max(1, now - lastT) / 1000;
    // Тянем картинку за собой: палец вправо — взгляд поворачивается влево.
    const dx = -(e.clientX - last[0]) * perPx(), dy = (e.clientY - last[1]) * perPx();
    view.yaw += dx;
    if (view.gyro) { if (view.gyroOffset != null) view.gyroOffset += dx; } else view.pitch += dy;
    view.vel = view.gyro ? [0, 0] : [view.vel[0] * 0.5 + (dx / dt) * 0.5, view.vel[1] * 0.5 + (dy / dt) * 0.5];
    last = [e.clientX, e.clientY]; lastT = now;
  });
  const end = (e) => {
    if (!touches.delete(e.pointerId)) return;
    if (pinch) { pinch = 0; view.vel = [0, 0]; last = touches.size ? [...touches.values()][0] : null; lastT = performance.now(); }
    if (touches.size) return;
    view.dragging = false; last = null; c.classList.remove('grab');
    if (performance.now() - lastT > 120) view.vel = [0, 0];
    const s = Math.hypot(...view.vel);
    if (s > 240) view.vel = view.vel.map((x) => (x / s) * 240);
  };
  c.addEventListener('pointerup', end);
  c.addEventListener('pointercancel', end);
  c.addEventListener('wheel', (e) => {
    e.preventDefault();
    view.auto = false;
    view.fov *= Math.exp((e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY) * (e.ctrlKey ? 0.01 : 0.0012));
  }, { passive: false });
  c.addEventListener('dblclick', (e) => { view.auto = false; view.fov *= e.shiftKey ? 1.5 : 0.66; });
  c.addEventListener('keydown', (e) => {
    const step = view.fov * 0.12;
    const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (map[e.key]) { e.preventDefault(); view.auto = false; view.yaw += map[e.key][0]; view.pitch += map[e.key][1]; }
    if (e.key === '+' || e.key === '=') { view.auto = false; view.fov *= 0.8; }
    if (e.key === '-' || e.key === '_') { view.auto = false; view.fov *= 1.25; }
  });
}

// ---------- Поворот телефоном ----------
// Датчики сообщают, как телефон повёрнут в пространстве. Берём направление, в которое смотрит его задняя
// сторона: так экран работает как окно. На iPhone доступ к датчикам нужно один раз разрешить.
function onOrientation(e) {
  if (!view.gyro || e.alpha == null || e.beta == null || e.gamma == null) return;
  const a = e.alpha * RAD, b = e.beta * RAD, g = e.gamma * RAD;
  const cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
  // Третий столбец матрицы поворота телефона, взятый с минусом: куда направлена задняя сторона (восток, север, верх).
  const fx = -(cG * sA * sB + cA * sG), fy = -(sA * sG - cA * cG * sB), fz = -(cB * cG);
  const heading = Math.atan2(fx, fy) / RAD, pitch = Math.asin(clamp(fz, -1, 1)) / RAD;
  if (view.gyroOffset == null) view.gyroOffset = view.yaw - heading; // с чего начали, туда и смотрим: без рывка
  view.auto = false;
  view.yaw = heading + view.gyroOffset;
  view.pitch = pitch;
}
async function toggleGyro() {
  const btn = $('pano-gyro');
  if (view.gyro) {
    view.gyro = false; view.gyroOffset = null;
    window.removeEventListener('deviceorientation', onOrientation);
    btn.setAttribute('aria-pressed', 'false');
    return;
  }
  try {
    // На iPhone это покажет системный вопрос о доступе к датчикам движения.
    if (typeof DeviceOrientationEvent.requestPermission === 'function' && (await DeviceOrientationEvent.requestPermission()) !== 'granted') {
      $('pano-hint').textContent = 'Доступ к датчикам движения не разрешён: осматривайтесь пальцем.';
      return;
    }
  } catch (e) {
    $('pano-hint').textContent = 'Датчики движения недоступны: осматривайтесь пальцем.';
    return;
  }
  view.gyro = true; view.gyroOffset = null;
  window.addEventListener('deviceorientation', onOrientation);
  btn.setAttribute('aria-pressed', 'true');
  $('pano-hint').textContent = 'Поворачивайтесь вместе с телефоном, как будто смотрите в окно.';
}

// ---------- Окно ----------
let ready = false;
function init() {
  if (ready) return;
  ready = true;
  setup();
  const dlg = $('pano');
  if (!view.flat) bind();
  $('pano-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => {
    cancelAnimationFrame(view.raf); view.raf = 0;
    if (view.gyro) toggleGyro();
  });
  const gyro = $('pano-gyro');
  // Кнопку поворота телефоном показываем только на устройствах с сенсорным экраном и датчиками.
  gyro.hidden = view.flat || !('DeviceOrientationEvent' in window) || !matchMedia('(pointer: coarse)').matches;
  gyro.addEventListener('click', toggleGyro);
}

function show(p, all) {
  const token = ++view.token;
  view.pano = p;
  $('pano-title').textContent = p.title;
  $('pano-when').textContent = p.when || '';
  $('pano-text').textContent = p.text || '';
  const credit = $('pano-credit');
  credit.textContent = `Снимок: ${p.credit}. `;
  if (/^https:\/\//.test(p.page || '')) {
    const a = document.createElement('a');
    a.href = p.page; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'Источник';
    credit.appendChild(a);
  }
  $('pano-hint').textContent = p.span >= 359 ? 'Тяните, чтобы осмотреться. Колёсико или два пальца приближают.' : 'Тяните, чтобы осмотреться. Это не полный круг: у панорамы есть края.';
  $('pano-list').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === p.id)));
  $('pano-canvas').setAttribute('aria-label', `${p.title}. Панорама с поверхности: тяните или нажимайте стрелки, чтобы осмотреться`);
  const load = $('pano-load');
  load.hidden = false; load.textContent = 'Загружаю панораму…';

  if (view.flat) {
    // Запасной вид: просто широкая картинка, которую можно прокручивать.
    const img = $('pano-flat-img');
    img.onload = () => { if (token === view.token) load.hidden = true; };
    img.onerror = () => { if (token === view.token) load.textContent = 'Панорама не загрузилась.'; };
    img.alt = p.title; img.src = p.small || p.file;
    $('pano-flat').hidden = false; $('pano-canvas').hidden = true;
    return;
  }
  view.mix = 0; view.vel = [0, 0];
  view.yaw = p.start || 0;
  // На вытянутом вверх экране телефона берём угол обзора шире, иначе по горизонтали видно слишком мало.
  const canvas = $('pano-canvas'), aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
  view.fov = Math.max(62, (2 * Math.atan(Math.tan(27 * RAD) / Math.max(0.3, aspect))) / RAD);
  view.pitch = -6;
  view.auto = !reduceMotion && p.span >= 359;
  view.gyroOffset = null;
  // Сначала лёгкая версия, чтобы картинка появилась быстро; на большом экране затем подгружаем подробную.
  const wide = window.innerWidth * Math.min(window.devicePixelRatio || 1, 2) >= 1500;
  const first = p.small || p.file;
  loadImage(first).then((img) => {
    if (token !== view.token) return;
    if (p.sky) skyStrip(img, p);
    upload(img, p);
    load.hidden = true;
    if (wide && p.small && p.file !== first) {
      loadImage(p.file).then((big) => { if (token === view.token) upload(big, p); }).catch(() => {});
    }
  }).catch(() => { if (token === view.token) load.textContent = 'Панорама не загрузилась. Проверьте соединение.'; });
}

/** Открыть панораму по её id (без id — первую в списке). */
export async function openPano(id) {
  const dlg = $('pano');
  if (!dlg || typeof dlg.showModal !== 'function') return;
  const all = await loadPanos();
  const p = all.find((x) => x.id === id) || all[0];
  if (!p) return;
  init();
  // Список всех панорам внизу окна: можно перейти в другое место, не закрывая окно.
  const box = $('pano-list');
  if (!box.children.length) {
    for (const x of all) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'pv-chip'; b.dataset.id = x.id; b.dataset.t = x.body;
      b.textContent = x.name;
      b.addEventListener('click', () => show(x, all));
      box.appendChild(b);
    }
  }
  if (!dlg.open) dlg.showModal();
  show(p, all);
  if (!view.flat && !view.raf) { view.prev = 0; view.raf = requestAnimationFrame(frame); }
  $('pano-canvas').focus({ preventScroll: true });
}

// Поиск по сайту и кнопки с data-pano="id" открывают панораму.
document.addEventListener('mm:pano', (e) => openPano(e.detail?.id));
document.addEventListener('click', (e) => {
  const btn = e.target.closest?.('[data-pano]');
  if (btn) openPano(btn.dataset.pano);
});
