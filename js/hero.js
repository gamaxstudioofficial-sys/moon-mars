// Шапка: три планеты, которые можно крутить мышкой, и окно, где их можно рассмотреть вблизи.
// Каждая планета повёрнута к Солнцу так же, как на самом деле: к свету обращена та точка,
// над которой Солнце сейчас в зените. В режиме «Вращение» время ускорено,
// в режиме «Сейчас» планеты показывают настоящий момент.

import { Globe, facing, mul, rotY, norm, transpose, qFromMat, qToMat, qAxis, qSlerp } from './globe.js';
import { earth, moon, mars, earthMars, moonPoint } from './astro.js';
import { parseTLE, satellite } from './iss.js';
import { STATIONS, state as dsn, onDSN, tagOf, otherName, linkText, lightText } from './dsn.js';
import { loadPanos, openPano } from './pano.js';

const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const LIGHT = norm([0.74, 0.4, 0.54]);       // в шапке Солнце нарисовано справа сверху, свет идёт оттуда
const LIGHT_VIEW = norm([0.55, 0.38, 0.74]); // в окне осмотра свет падает ближе к зрителю, чтобы было видно больше
const SPEED = 864;                           // ускорение времени: земные сутки за 100 секунд
const KEY = 'moonmars-globes';

const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const mln = (km) => nf1.format(km / 1e6) + ' млн км';
const coord = (lat, lon) => `${nf1.format(Math.abs(lat))}° ${lat >= 0 ? 'с. ш.' : 'ю. ш.'}, ${nf1.format(Math.abs(lon))}° ${lon >= 0 ? 'в. д.' : 'з. д.'}`;

// Серверы, которые отдают снимок любого участка планеты нужного размера (все разрешают запросы с других сайтов).
const GIBS = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1&FORMAT=image/jpeg&SRS=EPSG:4326';
const USGS_MOON = 'https://planetarymaps.usgs.gov/cgi-bin/mapserv?map=/maps/earth/moon_simp_cyl.map&SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&STYLES=&SRS=EPSG:4326&FORMAT=image/jpeg';
const USGS_MARS = 'https://planetarymaps.usgs.gov/cgi-bin/mapserv?map=/maps/mars/mars_simp_cyl.map&SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&STYLES=&SRS=EPSG:4326&FORMAT=image/jpeg';
// Мозаика камеры CTX (аппарат Mars Reconnaissance Orbiter) на весь Марс, около 5 м на точку. Сервер отдаёт её
// не произвольными участками, а готовыми плитками 512×512; нужный участок склеивается из них (см. loadTiles).
const CTX_TILES = 'https://astro.arcgis.com/arcgis/rest/services/OnMars/CTX/MapServer/tile';

// sub: где на планете Солнце сейчас в зените, [широта, долгота на восток].
// Места для окна осмотра (космодромы, посадки, марсоходы) лежат в data/places.json.
const BODIES = {
  earth: {
    title: 'Земля', km: 6371, maxZoom: 256,
    // Подробные снимки участка по мере приближения (сервис NASA GIBS). from: с какого приближения слой включается;
    // native: сколько градусов в одной точке исходника (подробнее запрашивать бессмысленно).
    //   1) с облаками — спутниковая мозаика за тот же день, что и на шаре (250 м на точку);
    //      без облаков — Blue Marble (500 м на точку);
    //   2) совсем близко — годовая мозаика Landsat без облаков (30 м на точку).
    detail: [
      { from: 1.6, native: 0.00225, credit: 'NASA GIBS',
        url: (bbox, w, h, cl) => GIBS + (cl ? '&LAYERS=' + cl.layer + '&TIME=' + cl.date : '&LAYERS=BlueMarble_NextGeneration') + `&BBOX=${bbox}&WIDTH=${w}&HEIGHT=${h}` },
      { from: 26, native: 0.00027, key: true, credit: 'NASA GIBS, Landsat (мозаика без облаков)',
        url: (bbox, w, h) => GIBS + `&LAYERS=Landsat_WELD_CorrectedReflectance_TrueColor_Global_Annual&BBOX=${bbox}&WIDTH=${w}&HEIGHT=${h}` },
    ],
    sub: (t) => { const e = earth(t); return [e.sunLat, e.sunLon]; },
    opts: { day: 'assets/earth-base.jpg', night: 'assets/earth-night.jpg', radius: 0.84, ambient: 0.015, soft: 0.12, flat: 0.8, rim: 1, spec: 0.55, gain: 1.12, atm: [0.36, 0.62, 1] },
    text: (live) => `Линия дня и ночи проходит там же, где и на самом деле ${live ? 'в эту минуту' : 'в выбранный момент'}. На ночной стороне видны огни городов. Отмечены космодромы, с которых летают к Луне и Марсу: нажмите на подпись, чтобы узнать о месте.` + cloud.note,
    facts: (t) => { const e = earth(t); return [['Диаметр', '12 742 км'], ['До Солнца', mln(e.sunKm)], ['Скорость по орбите', nf1.format(e.speed) + ' км/с'], ['Солнце в зените над', coord(e.sunLat, e.sunLon)]]; },
  },
  moon: {
    title: 'Луна', km: 1737.4, maxZoom: 256,
    // Сервер карт USGS: мозаика широкоугольной камеры LRO (100 м на точку), а совсем близко — снимки
    // японского аппарата «Кагуя» (около 10 м на точку). Оба слоя чёрно-белые, поэтому слегка подкрашиваются.
    detail: [
      { from: 1.6, native: 0.0033, gray: true, tint: [1, 0.965, 0.92], credit: 'NASA/GSFC/ASU, USGS',
        url: (bbox, w, h) => USGS_MOON + `&LAYERS=LROC_WAC&BBOX=${bbox}&WIDTH=${w}&HEIGHT=${h}` },
      { from: 20, native: 0.00033, gray: true, key: true, tint: [1, 0.965, 0.92], credit: 'JAXA/SELENE («Кагуя»), USGS',
        url: (bbox, w, h) => USGS_MOON + `&LAYERS=KaguyaTC_Ortho&BBOX=${bbox}&WIDTH=${w}&HEIGHT=${h}` },
    ],
    sub: (t) => { const m = moon(t); return [m.sunLat, m.sunLon]; },
    // hrange: перепад высот на карте (20 км) в долях радиуса Луны
    opts: { day: 'assets/moon.jpg', radius: 0.96, ambient: 0.03, soft: 0.02, flat: 0.5, gain: 1.2, normal: 'assets/moon-normal-sm.jpg', height: 'assets/moon-height.jpg', bump: 3.2, shadow: 1, hrange: 0.01151 },
    big: { normal: 'assets/moon-normal.jpg' }, // в окне осмотра рельеф подробнее
    text: (live) => `Освещена та половина Луны, на которую Солнце светит ${live ? 'сейчас' : 'в выбранный момент'}. ` + 'С Земли всегда видна одна и та же сторона, а здесь можно повернуть к себе и обратную. Нажмите на подпись, чтобы узнать о месте.',
    facts: (t) => { const m = moon(t); return [['Диаметр', '3 474 км'], ['До Земли', nf0.format(Math.round(m.km / 10) * 10) + ' км'], ['Фаза', `${m.phase}, ${Math.round(m.illum * 100)}%`], ['Сила тяжести', '16,5% земной']]; },
  },
  mars: {
    title: 'Марс', km: 3389.5, maxZoom: 1500,
    // Сервер карт USGS: цветная мозаика аппаратов Viking (232 м на точку), а ближе — дневная тепловая съёмка
    // камеры THEMIS с аппарата Mars Odyssey (100 м на точку); она чёрно-белая и подкрашивается в цвет Марса.
    // Совсем близко — мозаика камеры CTX (5 м на точку): на ней различимы дюны и русла, по которым ездят марсоходы.
    detail: [
      { from: 1.6, native: 0.0039, credit: 'NASA/JPL/USGS',
        url: (bbox, w, h) => USGS_MARS + `&LAYERS=MDIM21_color&BBOX=${bbox}&WIDTH=${w}&HEIGHT=${h}` },
      { from: 13, native: 0.0017, gray: true, key: true, tint: [1.12, 0.8, 0.6], credit: 'NASA/JPL/ASU (THEMIS), USGS',
        url: (bbox, w, h) => USGS_MARS + `&LAYERS=THEMIS&BBOX=${bbox}&WIDTH=${w}&HEIGHT=${h}` },
      // tiles: плитки в градусах. res0: градусов в точке на нулевом уровне (каждый следующий вдвое подробнее).
      // stretch: снимки блёклые, поэтому после склейки растягиваем контраст.
      { from: 40, gray: true, key: true, stretch: true, tint: [1.12, 0.8, 0.6], credit: 'NASA/JPL/MSSS, Caltech Murray Lab, Esri (CTX)',
        tiles: { url: (z, row, col) => `${CTX_TILES}/${z}/${row}/${col}`, res0: 0.3515625, size: 512, max: 12 } },
    ],
    sub: (t) => { const m = mars(t); return [m.sunLat, m.sunLon]; },
    // hrange: перепад высот на карте (29,6 км) в долях радиуса Марса; тени мягче из-за атмосферы
    opts: { day: 'assets/mars.jpg', radius: 0.9, ambient: 0.03, soft: 0.07, flat: 0.72, rim: 0.4, gain: 1.45, atm: [1, 0.56, 0.36], normal: 'assets/mars-normal-sm.jpg', height: 'assets/mars-height.jpg', bump: 3.2, shadow: 0.8, hrange: 0.00873 },
    big: { normal: 'assets/mars-normal.jpg' },
    text: (live) => `День и ночь на Марсе ${live ? 'на эту минуту' : 'в выбранный момент'}. ` + 'Отмечены места, где работают марсоходы, и самые заметные детали рельефа: нажмите на подпись, чтобы узнать подробности. У марсоходов можно открыть весь пройденный маршрут.',
    facts: (t) => { const m = mars(t), em = earthMars(t); return [['Диаметр', '6 779 км'], ['До Земли', mln(em.km)], ['Время (MTC)', m.mtc.full], ['Сила тяжести', '38% земной']]; },
  },
};

// ---------- Свежий снимок Земли ----------
// NASA GIBS отдаёт мозаику спутника NOAA-20 за любой день: на ней настоящие облака.
// Берём вчерашний день (а в первые часы суток по UTC — позавчерашний, вчерашний ещё не готов).
const daily = { note: '', image: null, date: '', day: '' };
const ruDay = (d) => d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).replace(' г.', '');
daily.image = new Promise((resolve, reject) => {
  const d = new Date(Date.now() - 86400000 * (new Date().getUTCHours() < 7 ? 2 : 1));
  daily.day = d.toISOString().slice(0, 10); // самый поздний день, за который снимок уже готов
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    daily.date = d.toISOString().slice(0, 10);
    daily.note = ` Облака настоящие: это снимок со спутника за ${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })}.`;
    resolve(img);
  };
  img.onerror = () => reject(new Error('снимок Земли недоступен'));
  img.src = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1'
    + '&LAYERS=VIIRS_NOAA20_CorrectedReflectance_TrueColor&FORMAT=image/jpeg&SRS=EPSG:4326&BBOX=-180,-90,180,90&WIDTH=2048&HEIGHT=1024&TIME=' + d.toISOString().slice(0, 10);
});
daily.image.catch(() => { /* сервис недоступен: остаётся базовая карта */ });
// Проявить свежий снимок поверх базовой карты.
// В окне осмотра планету могут сменить, пока снимок грузится: тогда проявлять его уже нельзя (проверяем token).
function showDaily(g) {
  const token = g.token;
  return daily.image.then((img) => {
    if (g.token !== token) return;
    return g.load(img, 2).then(() => {
      g.liveReady = true;
      const t0 = performance.now();
      const fade = () => {
        if (g.token !== token) return;
        g.liveMix = Math.min(1, (performance.now() - t0) / 1600);
        if (g.liveMix < 1) requestAnimationFrame(fade);
      };
      fade();
    });
  }).catch(() => {});
}

const RAD = Math.PI / 180;
const pad2 = (n) => String(n).padStart(2, '0');
const ROUTE_COLOR = { perseverance: '#ffd15c', curiosity: '#7fe3ff' };

// ---------- Планеты в шапке ----------
const globes = [];
document.querySelectorAll('.orb[data-body]').forEach((orb, i) => {
  const body = BODIES[orb.dataset.body], canvas = orb.querySelector('canvas');
  if (!body || !canvas) return;
  const g = new Globe(canvas, body.opts);
  if (g.failed) { canvas.hidden = true; document.documentElement.classList.add('no-globe'); return; } // нет WebGL: остаётся обычная фотография
  g.body = orb.dataset.body;
  g.sub = body.sub;
  g.phase = i * 2.1;                               // чтобы планеты покачивались вразнобой
  g.last = null;
  if (!reduceMotion) g.user = qAxis([0, 1, 0], -2.4 + i * 0.5); // при загрузке планеты «докручиваются» до своего положения
  // Нажатие на планету открывает её крупно. Отличаем нажатие от поворота: палец или мышь почти не сдвинулись
  // и отпущены быстро. На телефоне двойного щелчка нет, поэтому раньше планету там было не увеличить.
  const press = new Map(); // активные касания: номер → [x, y]
  let tap = null, spread0 = 0;
  const gap = () => { const [p, q] = [...press.values()]; return Math.hypot(p[0] - q[0], p[1] - q[1]); };
  canvas.addEventListener('pointerdown', (e) => {
    press.set(e.pointerId, [e.clientX, e.clientY]);
    tap = press.size === 1 ? { x: e.clientX, y: e.clientY, t: performance.now(), moved: false } : null;
    spread0 = press.size === 2 ? gap() : 0;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!press.has(e.pointerId)) return;
    press.set(e.pointerId, [e.clientX, e.clientY]);
    if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8) tap.moved = true;
    // Два пальца разводят в стороны: тоже открываем планету крупно, там её можно приближать дальше.
    if (spread0 && press.size === 2 && gap() > spread0 * 1.25 + 12) { spread0 = 0; press.clear(); openViewer(g.body); }
  });
  const release = (e) => { press.delete(e.pointerId); if (e.type === 'pointercancel') tap = null; };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  // Окно открываем по событию click, а не по отпусканию: иначе тот же щелчок попал бы уже в окно и закрыл его.
  canvas.addEventListener('click', () => {
    const ok = tap && !tap.moved && performance.now() - tap.t < 600;
    tap = null;
    if (ok) openViewer(g.body);
  });
  canvas.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); openViewer(g.body); } });
  globes.push(g);
});

if (!globes.length) {
  $('scene-ctl')?.setAttribute('hidden', '');
} else {
  let mode = reduceMotion ? 'live' : 'spin';
  try { const saved = localStorage.getItem(KEY); if (!reduceMotion && (saved === 'live' || saved === 'spin')) mode = saved; } catch { /* приватный режим */ }
  let simOffset = 0; // на сколько миллисекунд показанное время убежало вперёд от настоящего

  const hint = $('g-hint');
  const paintMode = () => {
    $('g-live').setAttribute('aria-pressed', String(mode === 'live'));
    $('g-spin').setAttribute('aria-pressed', String(mode === 'spin'));
    hint.textContent = (mode === 'live' ? 'Освещение как в эту минуту.' : 'Сутки пролетают за 100 секунд.')
      + ' Потяните планету, чтобы повернуть; нажмите, чтобы рассмотреть вблизи.' + (daily.note ? ' Облака на Земле настоящие.' : '');
  };
  const setMode = (next) => {
    if (next === mode) return;
    if (next === 'live') {
      // Чтобы планеты не прыгнули, текущий поворот запоминаем как «поворот от руки» и плавно возвращаем к настоящему.
      const now = Date.now();
      for (const g of globes) {
        if (g.last) { const [lat, lon] = g.sub(now); g.user = qFromMat(mul(g.last, transpose(facing(lat, lon, LIGHT)))); }
        g.touched = 0;
      }
      simOffset = 0;
    }
    mode = next;
    try { localStorage.setItem(KEY, mode); } catch { /* приватный режим */ }
    paintMode();
  };
  $('g-live').addEventListener('click', () => setMode('live'));
  $('g-spin').addEventListener('click', () => setMode('spin'));
  $('g-open').addEventListener('click', () => openViewer('earth'));
  // Машина времени сразу открывается на самом известном моменте: посадке «Аполлона-11».
  $('g-time')?.addEventListener('click', () => openViewer('moon', null, 'apollo11-landing'));
  paintMode();

  const earthGlobe = globes.find((g) => g.body === 'earth');
  if (earthGlobe) showDaily(earthGlobe).then(paintMode);

  let prev = performance.now(), raf = 0, onScreen = true;
  const frame = (ts) => {
    raf = requestAnimationFrame(frame);
    // Если всё стоит на месте (режим «Сейчас» без покачивания), хватает пары кадров в секунду.
    if (reduceMotion && mode === 'live' && globes.every((g) => g.idle) && ts - prev < 500) return;
    const dt = Math.min(0.05, (ts - prev) / 1000);
    prev = ts;
    if (mode === 'spin') simOffset += dt * 1000 * (SPEED - 1);
    const t = Date.now() + simOffset;
    for (const g of globes) {
      g.step(dt, ts);
      const [lat, lon] = g.sub(t);
      // В режиме «Сейчас» камера слегка покачивается: свет и планета поворачиваются вместе, освещение остаётся настоящим.
      g.sw = (g.sw || 0) + ((mode === 'live' && !reduceMotion && g.idle ? 1 : 0) - (g.sw || 0)) * Math.min(1, dt * 3); // плавно включаем и выключаем
      const sway = g.sw > 0.001 ? rotY(0.14 * g.sw * Math.sin(ts / 2600 + g.phase)) : null;
      const light = sway ? [sway[0] * LIGHT[0] + sway[2] * LIGHT[2], LIGHT[1], sway[6] * LIGHT[0] + sway[8] * LIGHT[2]] : LIGHT;
      g.last = g.render(facing(lat, lon, LIGHT), light, sway);
    }
  };
  const start = () => { if (!raf && onScreen && !document.hidden) { prev = performance.now(); raf = requestAnimationFrame(frame); } };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; onScreen ? start() : stop(); }).observe($('scene'));
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  start();
}

// ---------- Окно осмотра: большая планета с подписями мест ----------
// В окне свет привязан к планете: когда её поворачивают, граница дня и ночи остаётся на своём месте
// на поверхности, как будто вокруг планеты облетает камера.
const viewer = { globe: null, body: null, raf: 0, marks: [], place: null, fly: null, lastFacts: 0, prev: 0, clouds: true, viewKey: '', movedAt: 0, patchKey: '', patchWant: '', loading: false,
  follow: 0, sub: null, moment: null, pending: null, extra: null, lastClock: 0, job: 0 };
const places = { earth: [], moon: [], mars: [] };
const SUN_POINT = {
  sun: true, lat: 0, lon: 0, name: 'Солнце в зените', title: 'Подсолнечная точка',
  text: 'В этой точке Солнце стоит точно над головой, и вертикальные предметы не отбрасывают тени. За сутки точка обегает всю планету с востока на запад, а за год смещается между тропиками.',
};
// Точка, над которой в зените Луна: если повернуть Землю этой точкой к себе, получится вид с Луны.
const MOON_POINT = {
  moonView: true, lat: 0, lon: 0, name: 'Вид с Луны', title: 'Земля, как её видно с Луны',
  text: 'К Луне обращена та сторона Земли, над которой Луна стоит в зените. На лунном небе Земля почти не движется, зато поворачивается вокруг оси и проходит все фазы, как Луна на нашем небе, только наоборот: когда у нас новолуние, с Луны видна «полная Земля». Запустите время и посмотрите.',
};

// ---------- Машина времени ----------
// В окне осмотра можно смотреть не только на текущую минуту. clock.t: показываемый момент (мс с 1970 года);
// live: часы идут вместе с настоящими; playing и rate: время запущено, и сколько секунд проходит за секунду.
const T_MIN = Date.UTC(1900, 0, 1), T_MAX = Date.UTC(2100, 11, 31, 23, 59);
const clock = { t: Date.now(), live: true, playing: false, rate: 3600 };
let moments = [];
// Облака на Земле за выбранный день. want: какой день нужен; shown: какой сейчас в текстуре ('daily' — свежий снимок).
const cloud = { want: '', since: 0, shown: '', src: null, loading: false, pending: null, failed: '', note: '' };
// За какие дни есть спутниковая мозаика всей Земли и с какого аппарата (слои NASA GIBS).
function cloudLayer(day) {
  if (!daily.day || day > daily.day) return null;
  if (day >= '2018-03-01') return 'VIIRS_NOAA20_CorrectedReflectance_TrueColor';
  if (day >= '2015-12-01') return 'VIIRS_SNPP_CorrectedReflectance_TrueColor';
  if (day >= '2000-02-25') return 'MODIS_Terra_CorrectedReflectance_TrueColor';
  return null;
}
function setCloudNote(note) {
  if (cloud.note === note) return;
  cloud.note = note;
  if (viewer.body === 'earth') $('pv-text').textContent = BODIES.earth.text(clock.live);
}
// Вызывается каждый кадр, пока открыта Земля: проявляет облака нужного дня и подгружает их, когда дата устоялась.
function earthClouds(g, ts, dt) {
  const want = clock.live ? 'daily' : new Date(clock.t).toISOString().slice(0, 10);
  if (want !== cloud.want) { cloud.want = want; cloud.since = ts; cloud.failed = ''; setCloudNote(''); }
  const match = cloud.shown === want && g.liveReady;
  g.liveMix += ((viewer.clouds && match ? 1 : 0) - g.liveMix) * Math.min(1, dt * 4);
  // Новый снимок кладём в текстуру, только когда старый уже погас: иначе облака сменились бы рывком.
  if (cloud.pending && g.liveMix < 0.03) {
    const p = cloud.pending;
    cloud.pending = null;
    if (p.day === cloud.want && !g.gl.isContextLost()) {
      g.load(p.img, 2);
      g.liveReady = true; cloud.shown = p.day; cloud.src = p.src; viewer.patchWant = '';
      setCloudNote(p.note);
    }
    return;
  }
  if (match || cloud.loading || cloud.pending || !g.ready || cloud.failed === want) return;
  if (want !== 'daily' && ts - cloud.since < 1200) return; // дата ещё меняется (время запущено или её листают)
  const token = g.token;
  const done = (img, src, note) => {
    cloud.loading = false;
    if (g.token !== token || viewer.body !== 'earth') return;
    if (img) cloud.pending = { img, day: want, src, note };
    else { cloud.failed = want; if (want === cloud.want) setCloudNote(note); }
  };
  cloud.loading = true;
  if (want === 'daily' || want === daily.date) {
    daily.image.then((img) => done(img, { layer: 'VIIRS_NOAA20_CorrectedReflectance_TrueColor', date: daily.date }, daily.note), () => done(null, null, ''));
    return;
  }
  const layer = cloudLayer(want);
  if (!layer) {
    done(null, null, want > (daily.day || want) ? ' Облаков нет: спутникового снимка за этот день ещё не существует.' : ' Облаков нет: спутники снимают всю Землю каждый день только с 2000 года.');
    return;
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => done(img, { layer, date: want }, ` Облака настоящие: это снимок со спутника за ${ruDay(new Date(want + 'T00:00:00Z'))}.`);
  img.onerror = () => done(null, null, ' Спутниковый снимок за этот день не загрузился, поэтому облаков нет.');
  img.src = GIBS + '&LAYERS=' + layer + '&BBOX=-180,-90,180,90&WIDTH=2048&HEIGHT=1024&TIME=' + want;
}
// Какие облака сейчас на шаре (для подробного снимка участка нужен тот же день).
const cloudNow = () => (viewer.clouds && cloud.shown && cloud.shown === cloud.want ? cloud.src : null);
// МКС: подвижная метка над Землёй. Положение считается по элементам орбиты из data/iss.json.
let issTLE = null;
const ISS_PLACE = {
  iss: true, lat: 0, lon: 0, name: 'МКС', title: 'Международная космическая станция',
  text: 'Станция облетает Землю каждые полтора часа. Первый постоянный экипаж прибыл на неё в ноябре 2000 года. Здесь отрабатывают то, что понадобится в дальних полётах: долгую жизнь в невесомости, системы жизнеобеспечения, стыковки.',
  photo: { src: 'https://images-assets.nasa.gov/image/iss066e080432/iss066e080432~medium.jpg', caption: 'МКС, снятая с корабля Crew Dragon 8 ноября 2021 года', credit: 'NASA', page: 'https://images.nasa.gov/details/iss066e080432' },
};
fetch('data/iss.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((j) => {
  const tle = parseTLE(j.line1, j.line2);
  if (satellite(tle, Date.now()).ageDays > 10) return; // старым элементам верить нельзя
  issTLE = tle;
  places.earth.unshift(ISS_PLACE); // станция всегда первая в списке мест
  if (viewer.body === 'earth') reloadBody();
}).catch(() => {});

// Комплексы Сети дальней космической связи NASA: метки на Земле и лучи к аппаратам (данные в js/dsn.js).
const DSN_TEXT = {
  gdscc: 'Комплекс антенн NASA в пустыне Мохаве. Вместе с Мадридом и Канберрой он образует Сеть дальней космической связи: станции стоят примерно через 120° долготы, поэтому при вращении Земли хотя бы одна из них всегда видит любой далёкий аппарат. Самая большая антенна здесь 70 метров в поперечнике.',
  mdscc: 'Комплекс антенн NASA в Робледо-де-Чавела, в 60 км к западу от Мадрида. Одна из трёх станций Сети дальней космической связи: через неё идут команды и данные аппаратов у Луны, Марса и дальше.',
  cdscc: 'Комплекс антенн NASA в Тидбинбилле под Канберрой, единственный в южном полушарии. Только отсюда можно передавать команды «Вояджеру-2», который ушёл далеко на юг от плоскости планет.',
};
const DSN_PLACES = Object.entries(STATIONS).map(([id, st]) => ({
  dsn: id, lat: st.lat, lon: st.lon, name: st.name, title: `${st.name}: антенны дальней космической связи`, text: DSN_TEXT[id],
}));
// Что станция делает в эту минуту (только для настоящего времени: прошлое и будущее поток не показывает).
function dsnNow(id) {
  if (!clock.live) return 'Кто на связи, известно только для текущей минуты: вернитесь в «сейчас».';
  if (!dsn.ok) return 'Данные о сеансах связи сейчас недоступны.';
  const links = dsn.links.filter((l) => l.station === id);
  if (!links.length) return 'В эту минуту антенны станции ни с кем не на связи.';
  return 'Прямо сейчас: ' + links.map((l) => {
    const own = tagOf(l.code), light = lightText(l.lightSec);
    return `${l.name} ${linkText(l)} — ${own ? `${own.name} (${own.tag === 'mars' ? 'Марс' : 'Луна'})` : otherName(l.code)}` + (light ? `, сигнал идёт ${light}` : '');
  }).join('; ') + '.';
}

// ---------- Маршруты марсоходов ----------
// data/routes.json: точки, где марсоход останавливался, [долгота, широта, сол, пройдено км, высота м].
// Маршрут рисуется поверх приближенного Марса и обрывается на выбранном в машине времени дне.
const routes = [];
const SOL_MS = 88775244; // марсианские сутки в миллисекундах
function linkRoutes() {
  for (const r of routes) { const place = places.mars.find((p) => p.name === r.place); if (place) place.route = r; }
}
// Номер сола у каждого марсохода в момент t (один расчёт на кадр).
let solCache = { t: NaN, rovers: null };
const roverSols = (t) => (solCache.t === t ? solCache.rovers : (solCache = { t, rovers: mars(t).rovers }).rovers);
// Сколько точек маршрута пройдено к моменту t (0: марсоход ещё не сел).
function routeAt(r, t) {
  if (t < r.landed) return 0;
  const sol = roverSols(t)[r.id]?.sol ?? Infinity;
  let lo = 0, hi = r.pts.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (r.pts[mid][2] <= sol) lo = mid + 1; else hi = mid; }
  return Math.max(1, lo);
}
// Файл с маршрутами довольно большой, а нужен только в окне осмотра: загружаем его при первом открытии окна.
let routesAsked = false;
const loadRoutes = () => routesAsked || (routesAsked = true, fetch('data/routes.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((j) => {
  const svg = $('pv-routes'), NS = 'http://www.w3.org/2000/svg';
  for (const it of j.items || []) {
    const pts = (it.points || []).filter((q) => Array.isArray(q) && q.length >= 4 && q.every(Number.isFinite));
    if (pts.length < 2 || !ROUTE_COLOR[it.id]) continue;
    // Заранее переводим широту и долготу в точки на единичном шаре: в кадре останется только поворот.
    const vec = new Float64Array(pts.length * 3);
    pts.forEach((q, i) => { const la = q[1] * RAD, lo = q[0] * RAD; vec[i * 3] = Math.cos(la) * Math.cos(lo); vec[i * 3 + 1] = Math.cos(la) * Math.sin(lo); vec[i * 3 + 2] = Math.sin(la); });
    const el = (name, cls) => { const e = document.createElementNS(NS, name); e.setAttribute('class', cls); svg?.appendChild(e); return e; };
    const r = { id: it.id, place: it.place, name: it.name, landed: Date.parse(it.landed), pts, vec, sx: new Float32Array(pts.length), sy: new Float32Array(pts.length), shown: 0, last: null,
      halo: el('polyline', 'halo'), line: el('polyline', 'line'), start: el('circle', 'start') };
    if (!Number.isFinite(r.landed)) continue;
    r.line.style.stroke = ROUTE_COLOR[it.id];
    r.start.setAttribute('r', '4');
    routes.push(r);
  }
  linkRoutes();
  // Карточка марсохода могла открыться раньше, чем пришёл маршрут: показываем кнопку маршрута.
  if (viewer.place?.route) { $('pv-route').hidden = false; viewer.lastFacts = 0; }
}).catch(() => { /* без маршрутов всё остальное работает */ }));

fetch('data/places.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((j) => {
  for (const x of j.items || []) places[x.body]?.push(x);
  places.earth.push(...DSN_PLACES, SUN_POINT, MOON_POINT);
  linkRoutes();
  if (viewer.body) reloadBody(); // окно уже открыто: дорисовываем подписи
}).catch(() => { /* без списка мест окно работает, просто без подписей */ });


// Что в этом месте в момент t: день или ночь, высота Солнца, местное солнечное время.
function placeNow(body, place, t) {
  const [sLat, sLon] = BODIES[body].sub(t);
  const w = clock.live ? 'Сейчас' : 'В этот момент';
  if (place.iss) {
    const p = satellite(issTLE, t, [sLat, sLon]);
    // Орбита станции известна только на несколько дней вокруг сегодняшнего: её постоянно поправляют двигателями.
    if (p.ageDays > 10) return { lat: 0, lon: 0, night: false, lift: 1, stale: true, text: 'Для этой даты положение станции не рассчитать: данные об орбите годятся только на несколько дней вокруг сегодняшнего.' };
    return {
      lat: p.lat, lon: p.lon, night: false, lift: 1 + p.alt / 6371,
      text: `${w} летит на высоте около ${Math.round(p.alt / 10) * 10} км со скоростью ${nf1.format(p.speed)} км/с. Один виток занимает около ${Math.round(p.period)} мин. Станция ${p.sunlit ? 'освещена Солнцем' : 'в тени Земли'}.`,
    };
  }
  if (place.moonView) {
    const mp = moonPoint(t), m = moon(t);
    return { lat: mp.subLat, lon: mp.subLon, night: false, text: `${w} Земля на лунном небе освещена на ${Math.round((1 - m.illum) * 100)}%. До Луны ${nf0.format(Math.round(m.km / 100) * 100)} км.` };
  }
  // Марсоход стоит там, куда доехал к этому моменту (до посадки показываем место посадки).
  const done = place.route ? routeAt(place.route, t) : 0, at = done ? place.route.pts[done - 1] : null;
  const lat = place.sun ? sLat : at ? at[1] : place.lat, lon = place.sun ? sLon : at ? at[0] : place.lon;
  const sinAlt = Math.sin(lat * RAD) * Math.sin(sLat * RAD) + Math.cos(lat * RAD) * Math.cos(sLat * RAD) * Math.cos((lon - sLon) * RAD);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt))) / RAD;
  let text = alt > 6 ? `${w} здесь день: Солнце на высоте ${Math.round(alt)}° над горизонтом.`
    : alt > -6 ? `${w} здесь сумерки: Солнце у самого горизонта.` : `${w} здесь ночь.`;
  if (body !== 'moon' && !place.sun) {
    const h = (12 + (((lon - sLon + 540) % 360) - 180) / 15 + 24) % 24;
    text += ` Местное солнечное время ${pad2(Math.floor(h))}:${pad2(Math.floor((h % 1) * 60))}.`;
  }
  if (place.dsn) text = dsnNow(place.dsn) + ' ' + text;
  if (place.route && !at) text = `В этот момент марсохода здесь ещё нет: он сядет ${ruDay(new Date(place.route.landed))}. ` + text;
  if (at) {
    const climb = at[4] - place.route.pts[0][4];
    text += ` К этому моменту пройдено ${nf1.format(at[3])} км` + (Math.abs(climb) >= 20 ? `, ${climb > 0 ? 'подъём' : 'спуск'} от места посадки ${nf0.format(Math.abs(climb))} м` : '') + ` (сол ${at[2]}).`;
  }
  return { text, lat, lon, night: alt <= -6 };
}
// Как повернуть планету, чтобы место оказалось в центре, севером вверх.
function placeTarget(place, t) {
  const here = placeNow(viewer.body, place, t), [sLat, sLon] = BODIES[viewer.body].sub(t);
  // Станцию связи ставим не в центр, а ближе к краю диска: так лучи антенн видны сбоку, а не смотрят на зрителя.
  const lat = place.dsn ? here.lat * 0.35 : here.lat, lon = place.dsn ? here.lon + 36 : here.lon;
  return qFromMat(mul(facing(lat, lon, [0, 0, 1]), transpose(facing(sLat, sLon, LIGHT_VIEW))));
}

function showOverview() {
  viewer.place = null;
  $('pv-overview').hidden = false;
  $('pv-place').hidden = true;
  viewer.marks.forEach((m) => m.node.classList.remove('on'));
}
// info: момент истории, если место открыли из машины времени (тогда заголовок и рассказ берутся из него).
function selectPlace(index, info) {
  const g = viewer.globe, place = viewer.marks[index]?.place;
  if (!place) return;
  viewer.place = place;
  viewer.marks.forEach((m, i) => m.node.classList.toggle('on', i === index));
  $('pv-overview').hidden = true;
  $('pv-place').hidden = false;
  $('pv-ptitle').textContent = (info || place).title;
  $('pv-ptext').textContent = (info || place).text;
  const fig = $('pv-fig'), img = $('pv-img'), cap = $('pv-cap');
  cap.textContent = '';
  if (place.photo) {
    fig.hidden = false;
    img.onerror = () => { fig.hidden = true; };
    img.alt = place.photo.caption || place.title;
    img.src = place.photo.src;
    cap.appendChild(document.createTextNode((place.photo.caption ? place.photo.caption + '. ' : '') + 'Фото: ' + place.photo.credit + '. '));
    if (/^https:\/\//.test(place.photo.page || '')) {
      const a = document.createElement('a');
      a.href = place.photo.page; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'Источник';
      cap.appendChild(a);
    }
  } else {
    fig.hidden = true; img.removeAttribute('src'); img.alt = '';
  }
  viewer.lastFacts = 0;
  $('pv-route').hidden = !place.route;
  showPanos(place);
  // Плавно поворачиваем планету так, чтобы место оказалось в центре, севером вверх.
  const target = placeTarget(place, clock.t);
  g.vel = [0, 0];
  if (reduceMotion) g.user = target;
  else viewer.fly = { from: g.user.slice(), to: target, t0: performance.now() };
  // За подвижными точками (МКС, Солнце в зените, вид с Луны) камера следит, пока планету не тронут.
  const moving = place.iss || place.sun || place.moonView;
  viewer.follow = moving ? performance.now() : 0;
  // К месту на поверхности заодно приближаемся; на подвижные точки и на виды из космоса смотрим издалека.
  const zoom = info?.zoom || (moving || place.dsn ? 0 : 3);
  if ((moving && (info || place.moonView)) || place.dsn) { if (g.zoom > 1.02) g.zoomBy(1 / g.zoom); }
  else if (zoom && g.zoom < zoom) g.zoomBy(zoom / g.zoom);
  // На телефоне карточка места находится под планетой: прокручиваем ровно настолько, чтобы она стала видна.
  $('pv-place').scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
}

// Круговые панорамы (js/pano.js): кнопки в карточке места и значки на маршруте марсохода.
let panos = [];
loadPanos().then((all) => {
  panos = all;
  if (viewer.place) showPanos(viewer.place);
  if (viewer.body) buildPins(viewer.body);
});
function showPanos(place) {
  const box = $('pv-panos'), mine = panos.filter((p) => p.body === viewer.body && p.place === place.name);
  box.hidden = !mine.length;
  box.textContent = '';
  if (!mine.length) return;
  const row = document.createElement('div');
  box.appendChild(Object.assign(document.createElement('b'), { textContent: 'Осмотреться на месте' }));
  for (const p of mine) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'pv-chip'; b.textContent = p.name + (p.sol ? `, сол ${p.sol}` : '');
    b.addEventListener('click', () => openPano(p.id));
    row.appendChild(b);
  }
  box.appendChild(row);
}
// Значки панорам на маршруте: стоят в той точке, где марсоход был в день съёмки.
function buildPins(name) {
  viewer.pins?.forEach((x) => x.node.remove());
  viewer.pins = [];
  if (name !== 'mars') return;
  for (const p of panos.filter((x) => x.body === 'mars' && x.route && Number.isFinite(x.sol))) {
    const node = document.createElement('button');
    node.type = 'button'; node.tabIndex = -1; node.className = 'pv-m panopt';
    node.textContent = p.name; node.title = 'Осмотреться здесь: ' + p.title;
    node.style.visibility = 'hidden';
    node.addEventListener('click', () => openPano(p.id));
    $('pv-marks').appendChild(node);
    viewer.pins.push({ pano: p, node, vec: null, index: -1 });
  }
}
// Расставить значки панорам. Видны на приближенном Марсе и только если марсоход к этому дню туда доехал.
function drawPins(g, R, size, rad, t) {
  if (!viewer.pins?.length) return;
  const on = viewer.body === 'mars' && g.zoom >= 60 && $('pv-labels').checked;
  for (const pin of viewer.pins) {
    const r = routes.find((x) => x.id === pin.pano.route);
    if (r && pin.index < 0) {
      // Последняя точка маршрута с солом не позже дня съёмки.
      let i = 0;
      while (i + 1 < r.pts.length && r.pts[i + 1][2] <= pin.pano.sol) i++;
      pin.index = i; pin.vec = [r.vec[i * 3], r.vec[i * 3 + 1], r.vec[i * 3 + 2]];
    }
    const reached = r && pin.vec && routeAt(r, t) > pin.index;
    let show = false;
    if (on && reached) {
      const [a, b, c] = pin.vec;
      const x = R[0] * a + R[1] * b + R[2] * c, y = R[3] * a + R[4] * b + R[5] * c, z = R[6] * a + R[7] * b + R[8] * c;
      const sx = size / 2 + x * rad, sy = size / 2 - y * rad;
      show = z > 0.1 && sx > -40 && sx < size + 40 && sy > -20 && sy < size + 20;
      if (show) {
        const left = sx > size * 0.6;
        pin.node.classList.toggle('left', left);
        pin.node.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(${left ? '-100%' : '0'}, -50%)`;
      }
    }
    pin.node.style.visibility = show ? 'visible' : 'hidden';
    pin.node.style.opacity = show ? '1' : '0';
  }
}

// Подписи на шаре и список тех же мест сбоку (до списка можно добраться с клавиатуры).
function buildMarks(name) {
  const box = $('pv-marks'), chips = $('pv-places');
  box.textContent = ''; chips.textContent = '';
  // extra: временная подпись для момента истории, у которого нет своего места в списке.
  const list = places[name].concat(viewer.extra && viewer.extra.body === name ? [viewer.extra] : []);
  viewer.marks = list.map((place, i) => {
    const node = document.createElement('button');
    node.type = 'button'; node.tabIndex = -1;
    node.className = 'pv-m' + (place.sun ? ' sunpt' : place.iss ? ' isspt' : place.moonView ? ' moonpt' : place.dsn ? ' dsnpt' : place.temp ? ' temp' : '') + (place === viewer.place ? ' on' : '');
    node.textContent = place.name;
    node.addEventListener('click', () => selectPlace(i));
    box.appendChild(node);
    if (!place.temp) {
      const chip = document.createElement('button');
      chip.type = 'button'; chip.className = 'pv-chip'; chip.textContent = place.name;
      chip.addEventListener('click', () => selectPlace(i));
      chips.appendChild(chip);
    }
    return { place, node };
  });
  buildPins(name); // значки панорам живут в том же слое, что и подписи: после очистки ставим их заново
}
// Моменты истории для выбранной планеты.
function buildMoments(name) {
  const box = $('pv-moments');
  box.textContent = '';
  for (const m of moments.filter((x) => x.body === name)) {
    const chip = document.createElement('button');
    chip.type = 'button'; chip.className = 'pv-chip' + (m === viewer.moment ? ' on' : ''); chip.textContent = m.name;
    chip.dataset.id = m.id;
    chip.addEventListener('click', () => applyMoment(m));
    box.appendChild(chip);
  }
}
// Перенестись в момент истории: ставим время, открываем нужную планету и летим к месту события.
function applyMoment(m) {
  clock.live = false; clock.playing = false; clock.t = Date.parse(m.time);
  viewer.moment = m; viewer.pending = m;
  viewer.extra = m.lat != null ? { body: m.body, name: m.mark || m.name, title: m.title, text: m.text, lat: m.lat, lon: m.lon, temp: true } : null;
  if (viewer.body !== m.body) setBody(m.body);
  else { if (viewer.place?.temp) viewer.place = null; buildMarks(m.body); showMoment(); }
  syncClock(true);
}
// Открыть карточку момента. Если список мест ещё не загрузился, момент дождётся его в viewer.pending.
function showMoment() {
  const m = viewer.pending;
  if (!m || m.body !== viewer.body) return;
  const index = viewer.marks.findIndex(({ place }) => (m.view === 'sun' ? place.sun : m.view === 'moon' ? place.moonView : m.lat != null ? place === viewer.extra : place.name === m.place));
  if (index < 0) return;
  viewer.pending = null;
  selectPlace(index, m);
}
// Данные о местах пришли, когда окно уже открыто: перерисовываем планету и возвращаем открытый момент истории.
function reloadBody() {
  if (viewer.moment && viewer.moment.body === viewer.body) viewer.pending = viewer.moment;
  setBody(viewer.body);
}
function setBody(name) {
  const b = BODIES[name], g = viewer.globe;
  viewer.body = name;
  viewer.fly = null; viewer.follow = 0; viewer.sub = null;
  viewer.patchWant = ''; viewer.loading = false;
  g.maxZoom = b.maxZoom; g.liveReady = false;
  Object.assign(cloud, { want: '', shown: '', src: null, loading: false, pending: null, failed: '', note: '' });
  $('pv-detail').textContent = '';
  $('pv-clouds-l').hidden = name !== 'earth';
  showOverview();
  $('pv-title').textContent = b.title;
  $('pv-text').textContent = b.text(clock.live);
  document.querySelectorAll('#pv-tabs button').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.body === name)));
  viewer.lastFacts = 0;
  buildMarks(name);
  buildMoments(name);
  g.use({ ...b.opts, ...(b.big || {}) }).catch(() => {}); // сбрасывает поворот и приближение, поэтому идёт до выбора места
  // Если окно открыли кнопкой «Показать на шаре», сразу выбираем нужное место.
  if (viewer.want) {
    const index = viewer.marks.findIndex((x) => x.place.name === viewer.want);
    if (index >= 0) { viewer.want = null; selectPlace(index); }
  }
  showMoment();
}

// ---------- Управление временем ----------
const clampT = (t) => Math.max(T_MIN, Math.min(T_MAX, t));
const plural = (n, forms) => forms[n % 10 === 1 && n % 100 !== 11 ? 0 : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 1 : 2];
const fmtDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
const fmtHM = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const fmtHMS = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const fmtUTC = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
// «57 лет назад», «через 3 дня»
function ago(t) {
  const diff = t - Date.now(), a = Math.abs(diff), H = 3600000, D = 86400000;
  let n, text;
  if (a < 90000) return '';
  if (a < 2 * H) { n = Math.round(a / 60000); text = `${n} ${plural(n, ['минуту', 'минуты', 'минут'])}`; }
  else if (a < 2 * D) { n = Math.round(a / H); text = `${n} ${plural(n, ['час', 'часа', 'часов'])}`; }
  else if (a < 60 * D) { n = Math.round(a / D); text = `${n} ${plural(n, ['день', 'дня', 'дней'])}`; }
  else if (a < 730 * D) { n = Math.round(a / (30.44 * D)); text = `${n} ${plural(n, ['месяц', 'месяца', 'месяцев'])}`; }
  else { n = Math.round(a / (365.25 * D)); text = `${n} ${plural(n, ['год', 'года', 'лет'])}`; }
  return diff < 0 ? text + ' назад' : 'через ' + text;
}
// Обновить подпись времени и кнопки. full: состояние сменилось (а не просто пошло время).
function syncClock(full) {
  const set = (id, text) => { const e = $(id); if (e.textContent !== text) e.textContent = text; };
  const d = new Date(clock.t), day = fmtDay.format(d).replace(' г.', '');
  const fast = !clock.live && clock.playing && clock.rate >= 3600;
  if (clock.live) {
    set('pv-t-date', 'Сейчас, ' + fmtHMS.format(d));
    set('pv-t-sub', `${day} · ${fmtUTC.format(d)} UTC`);
  } else {
    set('pv-t-date', `${day}, ${(fast ? fmtHM : fmtHMS).format(d)}`);
    const rel = ago(clock.t);
    set('pv-t-sub', `по вашим часам · ${fmtUTC.format(d)} UTC${rel ? ' · ' + rel : ''}`);
  }
  const input = $('pv-t-input');
  if (document.activeElement !== input) {
    const local = `${String(d.getFullYear()).padStart(4, '0')}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    if (input.value !== local) input.value = local;
  }
  if (!full) return;
  $('pv-time').classList.toggle('past', !clock.live);
  $('pv-t-now').hidden = clock.live;
  const play = $('pv-t-play'), running = !clock.live && clock.playing;
  play.setAttribute('aria-pressed', String(running));
  play.setAttribute('aria-label', running ? 'Остановить время' : 'Запустить время');
  document.querySelectorAll('#pv-moments .pv-chip').forEach((c) => c.classList.toggle('on', c.dataset.id === viewer.moment?.id));
  if (viewer.body) $('pv-text').textContent = BODIES[viewer.body].text(clock.live);
  viewer.lastFacts = 0;
}
// Пользователь сам сменил время: момент истории больше не выбран (карточка места при этом остаётся).
function userTime(change) {
  clock.live = false;
  change();
  clock.t = clampT(clock.t);
  viewer.moment = null;
  syncClock(true);
}
function backToNow() {
  clock.live = true; clock.playing = false; clock.t = Date.now();
  viewer.moment = null; viewer.pending = null;
  if (viewer.extra) {
    if (viewer.place === viewer.extra) showOverview();
    viewer.extra = null;
    if (viewer.body) buildMarks(viewer.body);
  }
  syncClock(true);
}

// Какая часть планеты сейчас видна: границы по широте и долготе (градусы). margin > 1 добавляет запас по краям.
function viewBox(R, zoom, margin) {
  const lat = Math.asin(Math.max(-1, Math.min(1, R[8]))) / RAD, lon = Math.atan2(R[7], R[6]) / RAD; // точка планеты в центре экрана
  const th = (Math.asin(Math.min(1, Math.SQRT2 / zoom)) / RAD) * margin;                          // угловой радиус видимого, с углами экрана
  const lat0 = Math.max(-90, lat - th), lat1 = Math.min(90, lat + th);
  const dl = th / Math.max(0.02, Math.cos(Math.max(Math.abs(lat0), Math.abs(lat1)) * RAD));
  if (lat0 <= -89 || lat1 >= 89 || dl >= 180) return [-180, lat0, 180, lat1]; // виден полюс: нужны все долготы
  let lon0 = lon - dl, lon1 = lon + dl;
  // У 180-го меридиана снимок одним куском не запросить: берём ту часть, что больше.
  if (lon0 < -180) { if (lon1 + 180 >= -180 - lon0) lon0 = -180; else { lon0 += 360; lon1 = 180; } }
  if (lon1 > 180) { if (180 - lon0 >= lon1 - 180) lon1 = 180; else { lon1 -= 360; lon0 = -180; } }
  return [lon0, lat0, lon1, lat1];
}
// Когда планету приблизили и перестали двигать, запрашиваем подробный снимок видимого участка.
function detail(g, b, R, ts) {
  const key = `${viewer.body}|${viewer.clouds}|${cloud.shown}|${R[6].toFixed(3)},${R[7].toFixed(3)},${R[8].toFixed(3)}|${g.zoom.toFixed(2)}`;
  if (key !== viewer.viewKey) { viewer.viewKey = key; viewer.movedAt = ts; }
  if (!g.ready || g.zoom < 1.6 || g.dragging || viewer.fly || g.zoomAnim || ts - viewer.movedAt < 350 || viewer.loading) return;
  // Нынешний снимок годится, если покрывает всё видимое и сделан не для намного меньшего приближения.
  const need = viewBox(R, g.zoom, 1), p = g.patch;
  const level = b.detail.reduce((best, l, i) => (g.zoom >= l.from ? i : best), 0), src = b.detail[level];
  const cl = viewer.body === 'earth' && level === 0 ? cloudNow() : null; // облака на снимке участка того же дня, что и на шаре
  const source = viewer.body + '|' + level + '|' + (cl ? cl.date : '');
  if (p && p.source === source && p.zoom >= g.zoom / 1.7
    && need[0] >= p.rect[0] && need[1] >= p.rect[1] && need[2] <= p.rect[0] + p.rect[2] && need[3] <= p.rect[1] + p.rect[3]) return;
  const box = viewBox(R, g.zoom, 1.35), lonSpan = box[2] - box[0], latSpan = box[3] - box[1];
  const want = source + '|' + box.map((n) => n.toFixed(4)).join(',');
  if (want === viewer.patchWant) return; // этот участок уже запрашивали (например, он упирается в 180-й меридиан)
  viewer.patchWant = want;
  // Размер картинки: не больше 2048 точек по длинной стороне и не подробнее, чем сам исходник.
  const side = Math.min(2048, Math.round(g.canvas.width * 1.5));
  const aspect = Math.max(0.4, Math.min(4, lonSpan / latSpan));
  let w = aspect >= 1 ? side : Math.round(side * aspect), h = aspect >= 1 ? Math.round(side / aspect) : side;
  const cap = Math.min(1, lonSpan / src.native / w, latSpan / src.native / h);
  w = Math.max(64, Math.round(w * cap)); h = Math.max(64, Math.round(h * cap));
  const token = g.token, zoom = g.zoom, job = ++viewer.job;
  viewer.loading = true;
  $('pv-detail').textContent = 'Загружаю подробный снимок…';
  const task = src.tiles ? loadTiles(src, box, side)
    : loadImage(src.url(box.map((n) => n.toFixed(5)).join(','), w, h, cl)).then((img) => ({ img, rect: [box[0], box[1], lonSpan, latSpan] }));
  const timer = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 25000));
  Promise.race([task, timer]).then(({ img, rect }) => {
    if (job !== viewer.job) return; // планету сменили, эта загрузка уже не нужна
    viewer.loading = false;
    if (g.token !== token || viewer.body === null || g.gl.isContextLost()) return;
    // key: чёрные точки снимка (там нет данных) не закрывают карту под ним
    g.setPatch(img, rect, { source, zoom, gray: src.gray, tint: src.tint, key: src.key || !!cl });
    $('pv-detail').textContent = 'Подробный снимок: ' + src.credit;
  }).catch((e) => {
    if (job !== viewer.job) return;
    viewer.loading = false;
    // Сервер молчит слишком долго: не держим очередь, можно попробовать ещё раз, сдвинув планету.
    $('pv-detail').textContent = e.message === 'timeout' ? 'Подробный снимок не загрузился: сервер отвечает слишком долго' : 'Подробный снимок сейчас недоступен';
  });
}
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('не загрузилась картинка'));
    img.src = url;
  });
}
// Склеить участок карты из плиток. Уровень подбирается так, чтобы плиток было немного, а картинка не мельче экрана.
function loadTiles(src, box, side) {
  const T = src.tiles;
  let z = Math.max(0, Math.min(T.max, Math.ceil(Math.log2(T.res0 / (Math.max(box[2] - box[0], box[3] - box[1]) / side)))));
  let span, c0, c1, r0, r1;
  for (; ; z--) {
    span = (T.size * T.res0) / 2 ** z; // сколько градусов занимает одна плитка
    const cols = Math.round(360 / span), rows = Math.round(180 / span);
    c0 = Math.max(0, Math.floor((box[0] + 180) / span)); c1 = Math.min(cols - 1, Math.floor((box[2] + 180) / span));
    r0 = Math.max(0, Math.floor((90 - box[3]) / span)); r1 = Math.min(rows - 1, Math.floor((90 - box[1]) / span));
    if ((c1 - c0 + 1) * (r1 - r0 + 1) <= 20 || z === 0) break;
  }
  const nc = c1 - c0 + 1, nr = r1 - r0 + 1, jobs = [];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) jobs.push(loadImage(T.url(z, r, c)).then((img) => ({ img, r, c }), () => null));
  return Promise.all(jobs).then((tiles) => {
    const got = tiles.filter(Boolean);
    if (!got.length) throw new Error('плитки не загрузились');
    const canvas = document.createElement('canvas');
    canvas.width = nc * T.size; canvas.height = nr * T.size;
    const ctx = canvas.getContext('2d', { willReadFrequently: !!src.stretch });
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const t of got) ctx.drawImage(t.img, (t.c - c0) * T.size, (t.r - r0) * T.size, T.size, T.size);
    if (src.stretch) stretch(ctx, canvas.width, canvas.height);
    return { img: canvas, rect: [c0 * span - 180, 90 - (r1 + 1) * span, nc * span, nr * span] };
  });
}
// Растянуть контраст серого снимка: 2% самых тёмных и самых светлых точек уходят к краям шкалы.
function stretch(ctx, w, h) {
  const im = ctx.getImageData(0, 0, w, h), d = im.data, hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < d.length; i += 28) { const v = d[i]; if (v > 6) { hist[v]++; n++; } } // каждая седьмая точка; чёрное (нет данных) не считаем
  if (n < 500) return;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= n * 0.02) { hi = v; break; } }
  if (hi - lo < 6) return;
  const lut = new Uint8ClampedArray(256);
  // Нижняя граница 44: темнее нельзя, иначе шейдер примет точку за «нет данных» и покажет вместо неё общую карту.
  for (let v = 0; v < 256; v++) lut[v] = v <= 6 ? v : Math.max(44, v * 0.2 + (40 + ((v - lo) / (hi - lo)) * 200) * 0.8);
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  ctx.putImageData(im, 0, 0);
}

// Нарисовать маршруты марсоходов поверх планеты. R: поворот планеты, rad: радиус диска в точках экрана.
function drawRoutes(g, R, size, rad, t) {
  const on = viewer.body === 'mars' && g.zoom >= 10 && $('pv-labels').checked;
  for (const r of routes) {
    const n = on ? routeAt(r, t) : 0;
    // Маршрут на обратной стороне планеты или ещё не начат: прячем.
    const v = r.vec, zc = R[6] * v[0] + R[7] * v[1] + R[8] * v[2];
    const show = n >= 2 && zc > 0.3;
    const display = show ? '' : 'none';
    if (r.line.style.display !== display) { r.line.style.display = r.halo.style.display = r.start.style.display = display; }
    if (!show) { r.shown = 0; r.last = null; continue; }
    // Если ни поворот, ни приближение, ни длина маршрута не менялись, перерисовывать нечего.
    const L = r.last;
    if (L && L.n === n && L.rad === rad && L.size === size && L.R.every((x, i) => x === R[i])) continue;
    r.last = { n, rad, size, R: R.slice(0, 6) };
    $('pv-tip').hidden = true; // маршрут сдвинулся: подсказка у старой точки больше не к месту
    let str = '';
    for (let i = 0; i < n; i++) {
      const a = v[i * 3], b = v[i * 3 + 1], c = v[i * 3 + 2];
      const x = size / 2 + (R[0] * a + R[1] * b + R[2] * c) * rad, y = size / 2 - (R[3] * a + R[4] * b + R[5] * c) * rad;
      r.sx[i] = x; r.sy[i] = y;
      str += x.toFixed(1) + ',' + y.toFixed(1) + ' ';
    }
    r.shown = n;
    r.line.setAttribute('points', str); r.halo.setAttribute('points', str);
    r.start.setAttribute('cx', r.sx[0].toFixed(1)); r.start.setAttribute('cy', r.sy[0].toFixed(1));
  }
}
// Лучи от антенн к аппаратам. Направление берём настоящее: поток NASA сообщает, куда повёрнута каждая антенна
// (азимут и высота над горизонтом). Рисуем только для текущей минуты и только на Земле.
const beams = { key: '', items: [], at: -1, list: [], want: '' };
const BEAM_COLOR = { mars: '#ffb070', moon: '#cfe1ff', '': '#8fa3bd' };
function drawBeams(g, R, size, rad) {
  const svg = $('pv-routes');
  if (!svg) return;
  const on = viewer.body === 'earth' && clock.live && dsn.ok && $('pv-labels').checked;
  // Набор лучей пересобираем, только когда пришли свежие данные (или лучи включили и выключили).
  const stamp = on ? dsn.at : 0;
  if (stamp !== beams.at) {
    beams.at = stamp;
    const links = on ? dsn.links.filter((l) => l.el > 3) : [];
    // Антенны одной станции, которые смотрят в одну сторону (например, на два аппарата у Марса), сливаем
    // в один луч с общей подписью: иначе лучи и подписи легли бы точно друг на друга.
    const groups = new Map();
    for (const l of links) {
      const own = tagOf(l.code), id = `${l.station}|${Math.round(l.az / 2)}|${Math.round(l.el / 2)}`;
      const name = own ? own.name : otherName(l.code).replace(/ \(.*\)$/, '');
      const grp = groups.get(id) || groups.set(id, { l, tag: '', own: [], other: [], rx: false }).get(id);
      if (own) { if (!grp.own.includes(name)) grp.own.push(name); grp.tag ||= own.tag; } else if (!grp.other.includes(name)) grp.other.push(name);
      grp.rx ||= l.down;
    }
    beams.list = [...groups.values()].map((x) => ({ ...x, names: [...x.own, ...x.other] }));
    beams.want = beams.list.map((x) => `${x.l.station}${x.l.az},${x.l.el}${x.tag}${x.rx}${x.names.join('+')}`).join('|');
  }
  const list = beams.list, key = beams.want;
  if (key !== beams.key) {
    beams.key = key;
    beams.items.forEach((b) => { b.line.remove(); b.text.remove(); });
    const NS = 'http://www.w3.org/2000/svg';
    beams.items = list.map(({ l, tag, own, names, rx }) => {
      const st = STATIONS[l.station], la = st.lat * RAD, lo = st.lon * RAD, az = l.az * RAD, el = l.el * RAD;
      // Точка станции и направление антенны в системе планеты: «вверх», «на север» и «на восток» в этом месте.
      const up = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
      const east = [-Math.sin(lo), Math.cos(lo), 0], north = [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)];
      const dir = [0, 1, 2].map((i) => Math.cos(el) * (Math.sin(az) * east[i] + Math.cos(az) * north[i]) + Math.sin(el) * up[i]);
      const line = document.createElementNS(NS, 'polyline'), text = document.createElementNS(NS, 'text');
      line.setAttribute('class', 'beam' + (rx ? '' : ' up') + (own.length ? '' : ' far'));
      line.style.stroke = BEAM_COLOR[tag];
      text.setAttribute('class', 'beam-t' + (own.length ? '' : ' far'));
      svg.appendChild(line); svg.appendChild(text);
      return { up, dir, line, text, names, shown: '', w: 0, fit: 0 };
    });
  }
  const placed = []; // прямоугольники уже поставленных подписей: следующие их обходят
  for (const b of beams.items) {
    // Луч длиной в половину радиуса Земли. Часть за краем диска с обратной стороны не рисуем.
    let str = '', tip = null;
    for (let i = 0; i <= 14; i++) {
      const k = (i / 14) * 0.5, p = [b.up[0] + b.dir[0] * k, b.up[1] + b.dir[1] * k, b.up[2] + b.dir[2] * k];
      const x = R[0] * p[0] + R[1] * p[1] + R[2] * p[2], y = R[3] * p[0] + R[4] * p[1] + R[5] * p[2], z = R[6] * p[0] + R[7] * p[1] + R[8] * p[2];
      if (z <= 0 && x * x + y * y < 1) continue;
      const sx = size / 2 + x * rad, sy = size / 2 - y * rad;
      str += sx.toFixed(1) + ',' + sy.toFixed(1) + ' ';
      // Подпись ставим у самой дальней точки луча, которая ещё видна в окне.
      if (sx > 10 && sx < size - 10 && sy > 18 && sy < size - 10) tip = [sx, sy];
    }
    const show = str.split(' ').length > 3;
    b.line.style.display = show ? '' : 'none';
    b.text.style.display = show && tip ? '' : 'none';
    if (!show) continue;
    b.line.setAttribute('points', str);
    if (!tip) continue;
    // Если все названия не помещаются по ширине окна, оставляем первое и число остальных.
    if (b.fit !== size) {
      b.fit = size;
      let label = b.names.join(', ');
      for (let keep = b.names.length; ; keep--) {
        label = keep >= b.names.length ? b.names.join(', ') : `${b.names.slice(0, keep).join(', ')} и ещё ${b.names.length - keep}`;
        b.text.textContent = label;
        b.w = b.text.getComputedTextLength();
        if (b.w <= size - 16 || keep <= 1) break;
      }
    }
    // Пишем в сторону от центра планеты; если там подпись упирается в край окна, переносим на другую сторону.
    const w = b.w, left = tip[0] < size / 2;
    let x0 = left ? tip[0] - 6 - w : tip[0] + 6;
    if (x0 < 8) x0 = tip[0] + 6;
    if (x0 + w > size - 8) x0 = tip[0] - 6 - w;
    x0 = Math.max(8, Math.min(size - 8 - w, x0));
    let y0 = tip[1] - 6;
    for (let tries = 0; tries < 6 && placed.some((r) => x0 < r[0] + r[2] + 6 && r[0] < x0 + w + 6 && Math.abs(r[1] - y0) < 15); tries++) y0 += 15;
    placed.push([x0, y0, w]);
    b.text.setAttribute('x', x0.toFixed(1)); b.text.setAttribute('y', Math.min(size - 8, y0).toFixed(1));
  }
}
onDSN(() => { viewer.lastFacts = 0; });

// Подсказка у маршрута: какой это сол, какая дата и сколько к этому месту пройдено.
function routeTip(e) {
  const tip = $('pv-tip'), stage = tip.parentElement;
  if (e.type !== 'pointermove' || e.pointerType !== 'mouse' || viewer.globe.dragging) { tip.hidden = true; return; }
  const box = stage.getBoundingClientRect(), mx = e.clientX - box.left, my = e.clientY - box.top;
  let best = null, bestD = 14 * 14;
  for (const r of routes) {
    for (let i = 0; i < r.shown; i++) {
      const dx = r.sx[i] - mx, dy = r.sy[i] - my, dd = dx * dx + dy * dy;
      if (dd < bestD) { bestD = dd; best = { r, i }; }
    }
  }
  if (!best) { tip.hidden = true; return; }
  const q = best.r.pts[best.i];
  const text = best.i === 0 ? `${best.r.name}: место посадки, ${ruDay(new Date(best.r.landed))}`
    : `${best.r.name}: сол ${q[2]}, ${ruDay(new Date(best.r.landed + q[2] * SOL_MS))}. Пройдено ${nf1.format(q[3])} км`;
  if (tip.textContent !== text) tip.textContent = text;
  tip.hidden = false;
  const left = best.r.sx[best.i] > box.width * 0.55;
  tip.style.transform = `translate(${best.r.sx[best.i].toFixed(0)}px, ${best.r.sy[best.i].toFixed(0)}px) translate(${left ? 'calc(-100% - 12px)' : '12px'}, -130%)`;
}
// Показать весь маршрут марсохода: повернуть планету к его середине и приблизить так, чтобы он занял экран.
function fitRoute(r) {
  const g = viewer.globe, n = routeAt(r, clock.t);
  if (n < 2 || viewer.body !== 'mars') return;
  let la0 = 90, la1 = -90, lo0 = 180, lo1 = -180;
  for (let i = 0; i < n; i++) { const q = r.pts[i]; la0 = Math.min(la0, q[1]); la1 = Math.max(la1, q[1]); lo0 = Math.min(lo0, q[0]); lo1 = Math.max(lo1, q[0]); }
  const lat = (la0 + la1) / 2, lon = (lo0 + lo1) / 2;
  const extent = Math.max(0.01, la1 - la0, (lo1 - lo0) * Math.cos(lat * RAD)) * RAD; // размах маршрута в радианах
  const [sLat, sLon] = BODIES.mars.sub(clock.t);
  const to = qFromMat(mul(facing(lat, lon, [0, 0, 1]), transpose(facing(sLat, sLon, LIGHT_VIEW))));
  viewer.follow = 0; g.vel = [0, 0];
  if (reduceMotion) g.user = to;
  else viewer.fly = { from: g.user.slice(), to, t0: performance.now(), fixed: true };
  g.zoomBy(Math.min(g.maxZoom, 1.25 / (extent * g.o.radius)) / g.zoom);
  // Ночью маршрут лёг бы на чёрный фон: включаем полное освещение.
  if (!g.full && placeNow('mars', viewer.place?.route === r ? viewer.place : { lat, lon }, clock.t).night) document.querySelector('#pv-light [data-full="1"]')?.click();
}
// Масштабная линейка: сколько километров в отрезке на экране (верно для центра диска).
function scaleBar(g, b, size) {
  const kmPerPx = (2 * b.km) / (size * g.o.radius * g.zoom);
  const raw = kmPerPx * 90, pow = Math.pow(10, Math.floor(Math.log10(raw))), nice = [1, 2, 5, 10].find((n) => n * pow >= raw) * pow;
  const bar = $('pv-scale');
  const label = nice >= 1 ? `${nf0.format(nice)} км` : `${Math.round(nice * 1000)} м`;
  if (bar.lastChild.textContent !== label) bar.lastChild.textContent = label;
  bar.firstChild.style.width = (nice / kmPerPx).toFixed(0) + 'px';
  const z = g.zoom < 1.05 ? '' : `×${g.zoom < 10 ? g.zoom.toFixed(1).replace('.', ',') : Math.round(g.zoom)}`;
  if ($('pv-zlabel').textContent !== z) $('pv-zlabel').textContent = z;
}

function viewerFrame(ts) {
  viewer.raf = requestAnimationFrame(viewerFrame);
  const g = viewer.globe, b = BODIES[viewer.body];
  const dt = Math.min(0.05, (ts - (viewer.prev || ts)) / 1000);
  viewer.prev = ts;
  // Часы машины времени: настоящие, остановленные или запущенные с выбранной скоростью.
  if (clock.live) clock.t = Date.now();
  else if (clock.playing) {
    clock.t += dt * 1000 * clock.rate;
    if (clock.t <= T_MIN || clock.t >= T_MAX) { clock.t = clampT(clock.t); clock.playing = false; syncClock(true); }
  }
  const now = clock.t;
  if (ts - viewer.lastClock > (clock.playing && !clock.live ? 60 : 250)) { viewer.lastClock = ts; syncClock(false); }
  // Перелёт к выбранному месту. Если планету схватили мышкой, перелёт отменяется.
  if (viewer.fly && g.dragging) viewer.fly = null;
  g.step(dt, ts);
  const [lat, lon] = b.sub(now);
  // Солнце движется над планетой. Свет на экране закреплён, поэтому издалека видно, как планета поворачивается
  // под ним. Но если планету приблизили или выбрали место, держим на экране тот же участок: движется свет.
  const prevSub = viewer.sub;
  viewer.sub = [lat, lon];
  if (prevSub && (viewer.place || g.zoom > 1.5) && (prevSub[0] !== lat || prevSub[1] !== lon)) {
    g.user = qFromMat(mul(mul(qToMat(g.user), facing(prevSub[0], prevSub[1], LIGHT_VIEW)), transpose(facing(lat, lon, LIGHT_VIEW))));
  }
  // За подвижной точкой камера следит, пока планету не тронули (мышью, пальцем или клавишами).
  if (viewer.follow && (g.dragging || !viewer.place || g.touched > viewer.follow + 1300)) viewer.follow = 0;
  if (viewer.fly) {
    const k = Math.min(1, (ts - viewer.fly.t0) / 900), ease = k * k * (3 - 2 * k);
    // Цель считаем заново каждый кадр: пока идёт перелёт, время может быть запущено.
    g.user = qSlerp(viewer.fly.from, viewer.place && !viewer.fly.fixed ? placeTarget(viewer.place, now) : viewer.fly.to, ease);
    if (k >= 1) viewer.fly = null;
  } else if (viewer.follow) {
    g.user = placeTarget(viewer.place, now);
  }
  // Облака на Земле и подробный снимок проявляются и гаснут плавно.
  if (viewer.body === 'earth') earthClouds(g, ts, dt);
  g.patchMix += ((g.patch && g.zoom >= 1.35 ? 1 : 0) - g.patchMix) * Math.min(1, dt * 4);
  // Свет поворачивается вместе с планетой: освещение на поверхности остаётся настоящим.
  const Q = qToMat(g.user);
  const light = [Q[0] * LIGHT_VIEW[0] + Q[1] * LIGHT_VIEW[1] + Q[2] * LIGHT_VIEW[2], Q[3] * LIGHT_VIEW[0] + Q[4] * LIGHT_VIEW[1] + Q[5] * LIGHT_VIEW[2], Q[6] * LIGHT_VIEW[0] + Q[7] * LIGHT_VIEW[1] + Q[8] * LIGHT_VIEW[2]];
  const R = g.render(facing(lat, lon, LIGHT_VIEW), light);

  // Подписи: переводим широту и долготу в точку на экране. За краем диска подпись гаснет.
  const size = g.canvas.clientWidth, rad = (size * g.o.radius * g.zoom) / 2, show = $('pv-labels').checked;
  detail(g, b, R, ts);
  scaleBar(g, b, size);
  drawRoutes(g, R, size, rad, now);
  drawBeams(g, R, size, rad);
  drawPins(g, R, size, rad, now);
  g.canvas.parentElement.classList.toggle('zoomed', g.zoom > 1.12);
  for (const m of viewer.marks) {
    // У МКС и у точки под Луной положение всё время меняется; станция ещё и летит выше поверхности (lift > 1).
    const dyn = m.place.iss || m.place.moonView || m.place.route ? placeNow(viewer.body, m.place, now) : null;
    const moving = m.place.iss ? dyn : null;
    const la = (m.place.sun ? lat : dyn ? dyn.lat : m.place.lat) * RAD, lo = (m.place.sun ? lon : dyn ? dyn.lon : m.place.lon) * RAD;
    const k = moving ? moving.lift : 1;
    const p = [Math.cos(la) * Math.cos(lo) * k, Math.cos(la) * Math.sin(lo) * k, Math.sin(la) * k];
    const x = R[0] * p[0] + R[1] * p[1] + R[2] * p[2], y = R[3] * p[0] + R[4] * p[1] + R[5] * p[2], z = R[6] * p[0] + R[7] * p[1] + R[8] * p[2];
    // Метка видна на обращённой к нам стороне; станция видна ещё и тогда, когда выглядывает из-за края диска.
    const alpha = !show || dyn?.stale ? 0 : moving && z <= 0.08 ? (x * x + y * y > 1.01 ? 1 : 0) : Math.max(0, Math.min(1, (z - 0.08) * 5));
    m.node.style.opacity = alpha.toFixed(2);
    m.node.style.visibility = alpha > 0.05 ? 'visible' : 'hidden';
    // Справа от центра подпись ставим слева от точки, чтобы она не уезжала за край.
    const left = x > 0.15;
    m.node.classList.toggle('left', left);
    m.node.style.transform = `translate(${(size / 2 + x * rad).toFixed(1)}px, ${(size / 2 - y * rad).toFixed(1)}px) translate(${left ? '-100%' : '0'}, -50%)`;
  }
  // Показатели сбоку обновляем раз в секунду, а когда время запущено — чаще.
  if (ts - viewer.lastFacts > (clock.playing && !clock.live ? 150 : 1000)) {
    viewer.lastFacts = ts;
    if (viewer.place) {
      const here = placeNow(viewer.body, viewer.place, now);
      const set = (id, text) => { const e = $(id); if (e.textContent !== text) e.textContent = text; };
      set('pv-pnow', here.text + (here.night && !g.full ? ' Чтобы рассмотреть место, включите «Осветить всё».' : ''));
      set('pv-pmeta', coord(here.lat, here.lon));
    } else {
      const ul = $('pv-facts'), facts = b.facts(now);
      if (ul.children.length !== facts.length) {
        ul.textContent = '';
        facts.forEach(() => { const li = document.createElement('li'); li.appendChild(document.createElement('b')); li.appendChild(document.createTextNode('')); ul.appendChild(li); });
      }
      facts.forEach(([label, value], i) => {
        const li = ul.children[i];
        if (li.firstChild.textContent !== value) li.firstChild.textContent = value;
        if (li.lastChild.textContent !== label) li.lastChild.textContent = label;
      });
    }
  }
}

function openViewer(name, placeName, momentId) {
  const dlg = $('pv');
  if (!dlg || typeof dlg.showModal !== 'function') return;
  if (!viewer.globe) {
    const g = new Globe($('pv-canvas'));
    if (g.failed) return; // без WebGL окно не открываем
    viewer.globe = g;
    document.querySelectorAll('#pv-tabs button').forEach((btn) => btn.addEventListener('click', () => {
      // Время при смене планеты остаётся тем же, а карточка момента истории закрывается.
      viewer.pending = null; viewer.extra = null; viewer.moment = null;
      setBody(btn.dataset.body);
    }));
    // Машина времени
    document.querySelectorAll('#pv-time [data-step]').forEach((btn) => btn.addEventListener('click', () => userTime(() => { clock.t += Number(btn.dataset.step); })));
    $('pv-t-play').addEventListener('click', () => userTime(() => { clock.playing = !clock.playing; }));
    $('pv-t-rate').addEventListener('change', (e) => { clock.rate = Number(e.target.value) || 1; syncClock(true); });
    $('pv-t-input').addEventListener('change', (e) => {
      const t = new Date(e.target.value).getTime();
      if (Number.isFinite(t)) userTime(() => { clock.t = t; clock.playing = false; });
    });
    $('pv-t-now').addEventListener('click', backToNow);
    clock.rate = Number($('pv-t-rate').value) || 3600;
    const lights = document.querySelectorAll('#pv-light button');
    lights.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.full === '0'));
      btn.addEventListener('click', () => {
        g.full = btn.dataset.full === '1';
        lights.forEach((x) => x.setAttribute('aria-pressed', String(x === btn)));
        viewer.lastFacts = 0;
      });
    });
    $('pv-back').addEventListener('click', showOverview);
    $('pv-route').addEventListener('click', () => { if (viewer.place?.route) fitRoute(viewer.place.route); });
    for (const type of ['pointermove', 'pointerleave', 'pointerdown']) $('pv-tip').parentElement.addEventListener(type, routeTip);
    $('pv-zin').addEventListener('click', () => g.zoomBy(1.8));
    $('pv-zout').addEventListener('click', () => g.zoomBy(1 / 1.8));
    $('pv-zreset').addEventListener('click', () => g.zoomBy(1 / g.zoom));
    $('pv-clouds').addEventListener('change', (e) => { viewer.clouds = e.target.checked; viewer.patchWant = ''; });
    $('pv-close').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { cancelAnimationFrame(viewer.raf); viewer.raf = 0; });
  }
  if (!dlg.open) dlg.showModal();
  loadRoutes();
  // Окно всегда открывается на текущей минуте, если не просили момент истории.
  const moment = momentId ? moments.find((m) => m.id === momentId) : null;
  backToNow();
  viewer.want = moment ? null : placeName || null;
  viewer.wantMoment = momentId && !moment ? momentId : null; // список моментов ещё грузится: применим, когда придёт
  if (moment) { viewer.body = null; applyMoment(moment); } else setBody(name);
  const g = viewer.globe;
  if (placeName || moment) {
    g.sticky = true; // сразу летим к месту, без вступительного поворота
  } else {
    // Планета въезжает с небольшим поворотом, потом остаётся так, как её повернут.
    g.sticky = false; g.touched = 0;
    if (!reduceMotion) g.user = qAxis([0, 1, 0], -0.9);
    setTimeout(() => { g.sticky = true; }, 2400);
  }
  if (!viewer.raf) { viewer.prev = 0; viewer.raf = requestAnimationFrame(viewerFrame); }
}

// Поиск по сайту просит показать место таким событием.
document.addEventListener('mm:show', (e) => { if (BODIES[e.detail?.body]) openViewer(e.detail.body, e.detail.place, e.detail.moment); });

fetch('data/moments.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((j) => {
  moments = (j.items || []).filter((m) => BODIES[m.body] && Number.isFinite(Date.parse(m.time)));
  if (!viewer.body) return;
  const wanted = viewer.wantMoment && moments.find((m) => m.id === viewer.wantMoment);
  viewer.wantMoment = null;
  if (wanted) applyMoment(wanted); else buildMoments(viewer.body);
}).catch(() => { /* без списка моментов машина времени работает, просто без готовых дат */ });

// Кнопки «Показать на шаре» по всему сайту: data-show="планета:место".
document.addEventListener('click', (e) => {
  const btn = e.target.closest?.('[data-show]');
  if (!btn) return;
  const [body, place] = btn.dataset.show.split(':');
  if (BODIES[body]) openViewer(body, place);
});
