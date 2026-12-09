// Трёхмерная планета на WebGL без сторонних библиотек.
// Планета рисуется одним прямоугольником: для каждого пикселя шейдер сам считает,
// какая точка шара под ним, берёт цвет из карты (долгота × широта) и освещает её.
// Поворот задаётся матрицей 3×3 «из системы планеты в систему экрана»
// (оси экрана: x вправо, y вверх, z на зрителя; оси планеты: z на северный полюс, x на нулевой меридиан).

const VS = `#version 300 es
in vec2 p; out vec2 v;
void main(){ v = p; gl_Position = vec4(p, 0., 1.); }`;

const FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform mat3 uInv;                 // из системы экрана в систему планеты
uniform vec3 uL;                   // направление на Солнце в системе экрана
uniform sampler2D uDay, uNight, uLive;
uniform float uHasNight, uLiveMix; // есть ли карта ночных огней; насколько проявлен свежий снимок
uniform float uR, uPx;             // радиус планеты в долях полуширины холста; размер пикселя
uniform float uAmb, uSoft, uFlat, uRim, uSpec, uGain;
uniform vec3 uAtm;
uniform sampler2D uNormal, uHeight; // рельеф: карта наклонов поверхности и карта высот
uniform sampler2D uPatch;           // подробный снимок участка, на который смотрят при приближении
uniform vec4 uPatchRect;            // его границы: западная долгота, южная широта, ширина, высота (радианы)
uniform float uPatchMix, uPatchGray, uPatchKey; // насколько проявлен; чёрно-белый ли; пропускать ли чёрные пиксели
uniform vec3 uPatchTint;
uniform float uRelief, uBump, uShadow, uHRange; // есть ли рельеф; его выразительность; сила теней; перепад высот в долях радиуса
const float PI = 3.14159265;

void main(){
  vec2 q = v / uR;
  float r = length(q);
  vec3 col = vec3(0.); float a = 0.;

  // Свечение атмосферы за краем диска: только с освещённой стороны.
  if (uRim > 0. && r > 1.) {
    vec3 nl = vec3(q / r, 0.);
    float lit = clamp(dot(nl, uL) * .9 + .42, 0., 1.);
    float g = exp(-(r - 1.) * 15.) * lit * uRim;
    col = uAtm * g; a = g;
  }

  if (r < 1. + uPx) {
    float z = sqrt(max(0., 1. - r * r));
    vec3 n = vec3(q, z);
    vec3 b = uInv * n;
    float lon = atan(b.y, b.x), lat = asin(clamp(b.z, -1., 1.));
    // Долгота рвётся на 180-м меридиане; чтобы там не было шва, производные берём
    // от второго варианта координаты, сдвинутого на пол-оборота.
    float u1 = lon / (2. * PI) + .5, u2 = fract(u1 + .5) - .5;
    vec2 uv = vec2(u1, .5 - lat / PI);
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    if (fwidth(u1) > fwidth(u2)) { dx.x = dFdx(u2); dy.x = dFdy(u2); }

    vec3 c = textureGrad(uDay, uv, dx, dy).rgb;
    if (uLiveMix > 0.) {
      // Свежий спутниковый снимок. Там, где на нём нет данных (полярная ночь, чёрные пиксели), остаётся базовая карта.
      vec3 live = textureGrad(uLive, uv, dx, dy).rgb;
      float have = smoothstep(.03, .10, max(live.r, max(live.g, live.b)));
      c = mix(c, live, have * uLiveMix);
    }
    if (uPatchMix > 0.) {
      // Подробный снимок лежит прямоугольником «долгота × широта»: внутри него берём цвет оттуда.
      vec2 pq = vec2((lon - uPatchRect.x) / uPatchRect.z, (uPatchRect.y + uPatchRect.w - lat) / uPatchRect.w);
      float inside = min(min(pq.x, 1. - pq.x), min(pq.y, 1. - pq.y));
      if (inside > 0.) {
        vec2 sc = vec2(2. * PI / uPatchRect.z, PI / uPatchRect.w);
        vec3 pc = textureGrad(uPatch, pq, dx * sc, dy * sc).rgb;
        float have = uPatchKey > .5 ? smoothstep(.03, .10, max(pc.r, max(pc.g, pc.b))) : 1.;
        if (uPatchGray > .5) pc = vec3(dot(pc, vec3(.3333))) * uPatchTint;
        c = mix(c, pc, smoothstep(0., .05, inside) * have * uPatchMix); // к краям снимок плавно растворяется
      }
    }

    float ndl = dot(n, uL);
    float day = smoothstep(-uSoft, uSoft, ndl);
    float lit = ndl;    // освещённость с учётом наклона поверхности
    float shade = 1.;   // 0 там, куда падает тень от горы или вала кратера
    if (uRelief > .5) {
      // Местные направления «на восток» и «на север» в этой точке планеты
      vec3 east = normalize(vec3(-b.y, b.x, 0.) + vec3(1e-6, 0., 0.));
      vec3 north = cross(b, east);
      vec3 t = textureGrad(uNormal, uv, dx, dy).rgb * 2. - 1.;
      vec3 nb = normalize(b * t.z + (east * t.x + north * t.y) * uBump);
      vec3 lb = uInv * uL;                               // направление на Солнце в системе планеты
      lit = dot(nb, lb);
      // Тени. Идём по поверхности в сторону Солнца и смотрим, не поднимается ли рельеф выше луча.
      float up = dot(lb, b);                             // синус высоты Солнца над горизонтом
      vec2 hor = vec2(dot(lb, east), dot(lb, north));
      float hl = length(hor);
      if (uShadow > 0. && up > -.06 && up < .5 && hl > 1e-3) {
        float tanE = up / hl;
        vec3 dir = (east * hor.x + north * hor.y) / hl;
        float h0 = textureLod(uHeight, uv, 0.).r * uHRange;
        float far = min(.14, uHRange / max(tanE, .02)); // дальше тень даже от самой высокой горы не дотянется
        float occ = 0.;
        for (int i = 1; i <= 16; i++) {
          float f = float(i) / 16., d = far * f * f;     // шаги чаще вблизи точки
          vec3 pp = normalize(b + dir * d);
          vec2 puv = vec2(atan(pp.y, pp.x) / (2. * PI) + .5, .5 - asin(clamp(pp.z, -1., 1.)) / PI);
          float h = textureLod(uHeight, puv, 0.).r * uHRange;
          float ray = h0 + d * tanE + d * d * .5;        // луч поднимается, а поверхность из-за кривизны уходит вниз
          occ = max(occ, (h - ray - uHRange * .008) / (uHRange * .012 + d * .02));
        }
        shade = 1. - clamp(occ, 0., 1.) * uShadow;
      }
    }
    float lam = pow(max(lit, 0.), uFlat);
    vec3 s = c * uGain * (uAmb + (1. - uAmb) * lam * day * shade);
    s *= mix(.74, 1., pow(z, .45));                                   // потемнение к краю

    if (uSpec > 0.) {                                                 // солнечный блик на тёмной воде
      float lum = dot(c, vec3(.3, .5, .2));
      vec3 h = normalize(uL + vec3(0., 0., 1.));
      s += vec3(1., .96, .86) * pow(max(dot(n, h), 0.), 70.) * (1. - smoothstep(.10, .26, lum)) * uSpec * day;
    }
    if (uHasNight > .5) {                                             // огни городов на ночной стороне
      vec3 nt = textureGrad(uNight, uv, dx, dy).rgb;
      s += nt * nt * 2.6 * (1. - day);
    }
    if (uRim > 0.) {                                                  // дымка атмосферы у края диска
      float fres = pow(1. - z, 2.6);
      s += uAtm * fres * uRim * (.12 + .88 * smoothstep(-.3, .35, ndl));
    }
    float edge = 1. - smoothstep(1. - uPx, 1. + uPx, r);              // сглаженный край
    col = mix(col, s, edge); a = mix(a, 1., edge);
  }
  o = vec4(col, a);
}`;

// ---------- Матрицы и кватернионы (минимум, нужный для поворотов) ----------
export const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
// Произведение матриц 3×3 (записаны по строкам).
export function mul(A, B) {
  const C = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
  return C;
}
export const transpose = (A) => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
export const rotY = (t) => { const c = Math.cos(t), s = Math.sin(t); return [c, 0, s, 0, 1, 0, -s, 0, c]; };

export const qIdent = () => [1, 0, 0, 0];
export function qAxis(axis, angle) { const s = Math.sin(angle / 2); return [Math.cos(angle / 2), axis[0] * s, axis[1] * s, axis[2] * s]; }
export function qMul(a, b) {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}
export function qNorm(q) { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; }
export function qToMat([w, x, y, z]) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
}
export function qFromMat(m) {
  const t = m[0] + m[4] + m[8];
  let q;
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [s / 4, (m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s]; }
  else if (m[0] > m[4] && m[0] > m[8]) { const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2; q = [(m[7] - m[5]) / s, s / 4, (m[1] + m[3]) / s, (m[2] + m[6]) / s]; }
  else if (m[4] > m[8]) { const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2; q = [(m[2] - m[6]) / s, (m[1] + m[3]) / s, s / 4, (m[5] + m[7]) / s]; }
  else { const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2; q = [(m[3] - m[1]) / s, (m[2] + m[6]) / s, (m[5] + m[7]) / s, s / 4]; }
  return qNorm(q);
}
// Уменьшить поворот: k = 1 оставляет как есть, k = 0 даёт «без поворота».
export function qScale(q, k) {
  let [w, x, y, z] = q[0] < 0 ? q.map((n) => -n) : q;
  const half = Math.acos(Math.min(1, w)), s = Math.sin(half);
  if (s < 1e-6) return qIdent();
  const h2 = half * k, k2 = Math.sin(h2) / s;
  return [Math.cos(h2), x * k2, y * k2, z * k2];
}
export const qAngle = (q) => 2 * Math.acos(Math.min(1, Math.abs(q[0])));
// Плавный переход от поворота a к повороту b: t = 0 даёт a, t = 1 даёт b (по кратчайшему пути).
export function qSlerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (d < 0) { b = b.map((n) => -n); d = -d; }
  if (d > 0.9995) return qNorm(a.map((n, i) => n + (b[i] - n) * t));
  const th = Math.acos(d), s = Math.sin(th), wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return a.map((n, i) => n * wa + b[i] * wb);
}

// Поворот, при котором точка планеты с координатами (широта, долгота) смотрит вдоль light,
// а северный полюс наклонён в сторону «верха» экрана настолько, насколько это возможно.
export function facing(latDeg, lonDeg, light) {
  const la = (latDeg * Math.PI) / 180, lo = (lonDeg * Math.PI) / 180;
  const e1 = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  const pole = [0, 0, 1], k = dot(pole, e1);
  const e2 = norm([pole[0] - k * e1[0], pole[1] - k * e1[1], pole[2] - k * e1[2]]);
  const e3 = cross(e1, e2);
  const f1 = norm(light), up = [0, 1, 0], m = dot(up, f1);
  const f2 = norm([up[0] - m * f1[0], up[1] - m * f1[1], up[2] - m * f1[2]]);
  const f3 = cross(f1, f2);
  const R = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R[i * 3 + j] = f1[i] * e1[j] + f2[i] * e2[j] + f3[i] * e3[j];
  return R;
}

// ---------- Планета ----------
const DEFAULTS = { radius: 0.9, ambient: 0.03, soft: 0.06, flat: 0.75, rim: 0, spec: 0, gain: 1, atm: [0.4, 0.6, 1], bump: 3, shadow: 1, hrange: 0.01 };

export class Globe {
  // canvas: элемент <canvas>; opts: { day, night, radius, ambient, soft, flat, rim, spec, gain, atm,
  //   normal, height, bump, shadow, hrange } — последние пять задают рельеф (см. scripts/make-relief.mjs)
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.o = { ...DEFAULTS, ...(opts || {}) };
    this.ready = false;
    this.liveMix = 0;
    this.user = qIdent();          // поворот, заданный мышью или клавиатурой
    this.vel = [0, 0];             // остаточная скорость вращения после броска, радиан в секунду
    this.dragging = false;
    this.touched = 0;              // когда планету трогали в последний раз
    this.zoom = 1;                 // приближение: 1 — планета целиком
    this.maxZoom = 1;              // предел приближения; больше 1 только в окне осмотра
    this.zoomAnim = null;          // плавное приближение: { left, cx, cy }
    this.patch = null;             // подробный снимок: { rect: [запад, юг, ширина, высота] в градусах, gray, key, tint }
    this.patchMix = 0;
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, premultipliedAlpha: true });
    if (!gl) { this.failed = true; return; }
    this.gl = gl;
    try { this.init(); } catch (e) { this.failed = true; return; }
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.ready = false; canvas.closest('.globe')?.classList.remove('ready'); });
    this.bind();
  }

  init() {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    this.u = {};
    for (const n of ['uInv', 'uL', 'uDay', 'uNight', 'uLive', 'uHasNight', 'uLiveMix', 'uR', 'uPx', 'uAmb', 'uSoft', 'uFlat', 'uRim', 'uSpec', 'uGain', 'uAtm', 'uNormal', 'uHeight', 'uRelief', 'uBump', 'uShadow', 'uHRange', 'uPatch', 'uPatchRect', 'uPatchMix', 'uPatchGray', 'uPatchKey', 'uPatchTint']) this.u[n] = gl.getUniformLocation(prog, n);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(this.u.uDay, 0); gl.uniform1i(this.u.uNight, 1); gl.uniform1i(this.u.uLive, 2);
    gl.uniform1i(this.u.uNormal, 3); gl.uniform1i(this.u.uHeight, 4); gl.uniform1i(this.u.uPatch, 5);
    // Пока карты не загрузились, в каждом слоте лежит чёрная точка.
    this.tex = [0, 1, 2, 3, 4, 5].map((unit) => this.texture(unit, null));
    if (!this.o.day) return; // карту зададут позже через use()
    this.load(this.o.day, 0).then(() => { this.ready = true; this.canvas.closest('.globe')?.classList.add('ready'); }).catch(() => { this.failed = true; });
    if (this.o.night) this.load(this.o.night, 1).then(() => { this.hasNight = true; }).catch(() => {});
    this.loadRelief();
  }

  // Рельеф грузится после основной карты и включается, когда готовы обе его части.
  loadRelief() {
    const o = this.o, token = this.token;
    this.hasRelief = false;
    if (!o.normal || !o.height) return;
    Promise.all([this.load(o.normal, 3), this.load(o.height, 4)])
      .then(() => { if (token === this.token && this.o === o) this.hasRelief = true; })
      .catch(() => {});
  }

  texture(unit, img) {
    const gl = this.gl, t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (img) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      const ext = gl.getExtension('EXT_texture_filter_anisotropic');
      if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  // Сменить планету на этом же холсте (для окна осмотра).
  use(opts) {
    this.o = { ...DEFAULTS, ...opts };
    this.ready = false; this.hasNight = false; this.hasRelief = false; this.liveMix = 0;
    this.user = qIdent(); this.vel = [0, 0];
    this.zoom = 1; this.zoomAnim = null; this.patch = null; this.patchMix = 0;
    const token = (this.token = (this.token || 0) + 1); // если планету сменили ещё раз, старая загрузка не должна сработать
    return this.load(opts.day, 0).then(() => {
      if (token !== this.token) return;
      this.ready = true;
      if (opts.night) this.load(opts.night, 1).then(() => { if (token === this.token) this.hasNight = true; }).catch(() => {});
      this.loadRelief();
    });
  }

  // Загрузить карту в слот: 0 — дневная, 1 — ночные огни, 2 — свежий снимок.
  // Можно передать адрес или уже загруженную картинку.
  load(url, unit) {
    if (typeof url !== 'string') {
      this.gl.deleteTexture(this.tex[unit]);
      this.tex[unit] = this.texture(unit, url);
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => {
        if (this.gl.isContextLost()) return reject(new Error('context lost'));
        this.gl.deleteTexture(this.tex[unit]);
        this.tex[unit] = this.texture(unit, img);
        resolve();
      };
      img.onerror = () => reject(new Error('не загрузилась карта ' + url));
      img.src = url;
    });
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.round(this.canvas.clientWidth * dpr));
    if (this.canvas.width !== w) { this.canvas.width = w; this.canvas.height = w; }
  }

  // Нарисовать планету. base — поворот «как на самом деле», light — направление на Солнце.
  // Возвращает полную матрицу поворота (с учётом того, как планету повернул пользователь).
  render(base, light, extra) {
    const R = mul(qToMat(this.user), base);
    const M = extra ? mul(extra, R) : R;
    if (!this.ready || this.failed) return R;
    const gl = this.gl, u = this.u, o = this.o;
    this.resize();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniformMatrix3fv(u.uInv, false, new Float32Array(M)); // матрица по строкам = транспонированная по столбцам, то есть обратная
    gl.uniform3fv(u.uL, light);
    gl.uniform1f(u.uHasNight, this.hasNight && !this.full ? 1 : 0);
    gl.uniform1f(u.uLiveMix, this.liveMix);
    const rad = o.radius * this.zoom;
    gl.uniform1f(u.uR, rad); gl.uniform1f(u.uPx, 2 / (this.canvas.width * rad));
    const pt = this.patch, D = Math.PI / 180;
    gl.uniform1f(u.uPatchMix, pt ? this.patchMix : 0);
    if (pt) {
      gl.uniform4f(u.uPatchRect, pt.rect[0] * D, pt.rect[1] * D, pt.rect[2] * D, pt.rect[3] * D);
      gl.uniform1f(u.uPatchGray, pt.gray ? 1 : 0); gl.uniform1f(u.uPatchKey, pt.key ? 1 : 0);
      gl.uniform3fv(u.uPatchTint, pt.tint || [1, 1, 1]);
    }
    gl.uniform1f(u.uAmb, this.full ? 1 : o.ambient); gl.uniform1f(u.uSoft, o.soft); gl.uniform1f(u.uFlat, o.flat); // full: осветить всю планету
    gl.uniform1f(u.uRim, o.rim); gl.uniform1f(u.uSpec, this.full ? 0 : o.spec); gl.uniform1f(u.uGain, o.gain); gl.uniform3fv(u.uAtm, o.atm);
    gl.uniform1f(u.uRelief, this.hasRelief && !this.full ? 1 : 0); // при полном освещении рельеф не нужен: теней нет
    gl.uniform1f(u.uBump, o.bump); gl.uniform1f(u.uShadow, o.shadow); gl.uniform1f(u.uHRange, o.hrange);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return R;
  }

  // Шаг физики: инерция после броска и плавный возврат в исходное положение.
  step(dt, now) {
    if (this.zoomAnim) {
      // Плавное приближение кнопками и двойным щелчком: за кадр проходим часть оставшегося пути.
      const a = this.zoomAnim, part = Math.pow(a.left, Math.min(1, dt * 9));
      this.zoomAt(part, a.cx, a.cy);
      a.left /= part;
      // Останавливаемся у цели или у предела в ту сторону, куда двигались (в первом кадре dt бывает нулевым).
      if (Math.abs(Math.log(a.left)) < 0.004 || (a.left < 1 && this.zoom <= 1) || (a.left > 1 && this.zoom >= this.maxZoom)) this.zoomAnim = null;
      this.touched = now;
    }
    if (this.dragging) return;
    const speed = Math.hypot(this.vel[0], this.vel[1]);
    if (speed > 0.02) {
      this.turn(this.vel[0] * dt, this.vel[1] * dt);
      const k = Math.exp(-dt * 1.6);
      this.vel = [this.vel[0] * k, this.vel[1] * k];
      this.touched = now;
    } else if (!this.sticky && now - this.touched > 2200 && qAngle(this.user) > 1e-4) { // sticky: оставить так, как повернул пользователь
      this.user = qScale(this.user, Math.exp(-dt * 2.4));
    }
  }

  // Приблизить в factor раз так, чтобы точка под курсором осталась под курсором.
  // cx, cy: положение курсора относительно центра холста в пикселях (y вверх).
  zoomAt(factor, cx = 0, cy = 0) {
    const z0 = this.zoom, z1 = Math.max(1, Math.min(this.maxZoom, z0 * factor));
    if (z1 === z0) return;
    const rpx = (this.canvas.clientWidth * this.o.radius * z0) / 2;
    const x = cx / rpx, y = cy / rpx, r2 = x * x + y * y, k = z0 / z1;
    if (r2 > 1e-8 && r2 < 0.98 && r2 * k * k < 0.98) {
      // Точка шара под курсором после приближения уехала бы от него: доворачиваем планету обратно.
      const v0 = [x, y, Math.sqrt(1 - r2)], v1 = [x * k, y * k, Math.sqrt(1 - r2 * k * k)];
      const axis = cross(v0, v1), len = Math.hypot(axis[0], axis[1], axis[2]);
      if (len > 1e-9) this.user = qNorm(qMul(qAxis(norm(axis), Math.asin(Math.min(1, len))), this.user));
    }
    this.zoom = z1;
  }
  // Плавно приблизить в factor раз (для кнопок и двойного щелчка).
  zoomBy(factor, cx = 0, cy = 0) {
    // Если прошлое приближение ещё не доехало, считаем от его цели: несколько нажатий подряд складываются.
    const from = this.zoomAnim ? this.zoom * this.zoomAnim.left : this.zoom;
    const target = Math.max(1, Math.min(this.maxZoom, from * factor));
    this.zoomAnim = target !== this.zoom ? { left: target / this.zoom, cx, cy } : null;
  }

  // Положить поверх карты подробный снимок участка. rect: [запад, юг, ширина, высота] в градусах.
  setPatch(img, rect, opts = {}) {
    this.load(img, 5);
    this.patch = { rect, ...opts };
    this.patchMix = 0;
  }

  // Повернуть вокруг вертикальной (ax) и горизонтальной (ay) осей экрана, радианы.
  turn(ax, ay) {
    this.user = qNorm(qMul(qMul(qAxis([0, 1, 0], ax), qAxis([1, 0, 0], ay)), this.user));
  }

  get idle() { return !this.dragging && Math.hypot(this.vel[0], this.vel[1]) <= 0.02 && qAngle(this.user) <= 1e-4; }

  bind() {
    const c = this.canvas;
    const touches = new Map();     // активные касания: номер → [x, y]
    let last = null, lastT = 0, pinch = 0; // pinch: расстояние между двумя пальцами при щипке
    const radiusPx = () => (c.clientWidth * this.o.radius * this.zoom) / 2;
    // Положение относительно центра холста, y вверх
    const rel = (x, y) => { const r = c.getBoundingClientRect(); return [x - (r.left + r.width / 2), r.top + r.height / 2 - y]; };
    const spread = () => { const [a, b] = [...touches.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; };

    c.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      try { c.setPointerCapture(e.pointerId); } catch { /* указатель уже отпущен: обойдёмся без захвата */ }
      this.zoomAnim = null;
      this.dragging = true; this.vel = [0, 0];
      if (touches.size === 2 && this.maxZoom > 1) { pinch = spread(); return; } // второй палец: начинается щипок
      last = [e.clientX, e.clientY]; lastT = performance.now();
      c.classList.add('grab');
    });
    c.addEventListener('pointermove', (e) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      const now = performance.now();
      if (pinch && touches.size >= 2) {
        const [a, b] = [...touches.values()], dist = spread();
        this.zoomAt(dist / pinch, ...rel((a[0] + b[0]) / 2, (a[1] + b[1]) / 2));
        pinch = dist; this.touched = now;
        return;
      }
      if (!last) return;
      const dt = Math.max(1, now - lastT) / 1000;
      const ax = (e.clientX - last[0]) / radiusPx(), ay = (e.clientY - last[1]) / radiusPx();
      this.turn(ax, ay);
      // сглаженная скорость, чтобы планета продолжила крутиться после броска
      this.vel = [this.vel[0] * 0.5 + (ax / dt) * 0.5, this.vel[1] * 0.5 + (ay / dt) * 0.5];
      last = [e.clientX, e.clientY]; lastT = now; this.touched = now;
    });
    const end = (e) => {
      if (!touches.delete(e.pointerId)) return;
      if (pinch) {
        // Щипок закончился. Если один палец остался на экране, им можно дальше вращать планету.
        pinch = 0; this.vel = [0, 0];
        last = touches.size ? [...touches.values()][0] : null; lastT = performance.now();
      }
      if (touches.size) return;
      this.dragging = false; c.classList.remove('grab'); last = null;
      if (performance.now() - lastT > 120) this.vel = [0, 0]; // остановили и отпустили: без инерции
      const s = Math.hypot(this.vel[0], this.vel[1]);
      if (s > 9) this.vel = [(this.vel[0] / s) * 9, (this.vel[1] / s) * 9];
      this.touched = performance.now();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);

    // Колёсико и жест «щипок» на тачпаде приближают к точке под курсором.
    // В шапке (maxZoom = 1) колёсико, как обычно, прокручивает страницу.
    c.addEventListener('wheel', (e) => {
      if (this.maxZoom <= 1) return;
      e.preventDefault();
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      this.zoomAnim = null;
      this.zoomAt(Math.exp(-delta * (e.ctrlKey ? 0.012 : 0.0022)), ...rel(e.clientX, e.clientY));
      this.touched = performance.now();
    }, { passive: false });
    c.addEventListener('dblclick', (e) => {
      if (this.maxZoom > 1) this.zoomBy(e.shiftKey ? 0.5 : 2, ...rel(e.clientX, e.clientY));
    });
    c.addEventListener('keydown', (e) => {
      const step = 0.22 / this.zoom;
      const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (map[e.key]) { e.preventDefault(); this.turn(...map[e.key]); this.touched = performance.now(); }
      if (e.key === 'Escape' || e.key === 'Home') { this.touched = 0; this.vel = [0, 0]; }
      if (this.maxZoom > 1) {
        if (e.key === '+' || e.key === '=') { e.preventDefault(); this.zoomBy(1.6); }
        if (e.key === '-' || e.key === '_') { e.preventDefault(); this.zoomBy(1 / 1.6); }
        if (e.key === '0') { e.preventDefault(); this.zoomBy(1 / this.zoom); }
      }
    });
  }
}
