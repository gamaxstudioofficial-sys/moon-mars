// Астрономические расчёты «на сейчас». Всё считается в браузере, сеть не нужна.
//
// Источники формул:
//  - положения Земли и Марса: приближённые кеплеровы элементы JPL (Standish), годятся на 1800–2050 годы;
//  - Луна: сокращённый ряд из Meeus, «Astronomical Algorithms», гл. 47–48;
//  - марсианское время и сезон: алгоритм Mars24 (Allison & McEwen, NASA GISS).
// Точность проверяется скриптом scripts/check-astro.mjs по эфемеридам JPL Horizons.

const DEG = Math.PI / 180;
export const AU_KM = 149597870.7;
export const C_KMS = 299792.458;
// Разница между равномерным «земным временем» TT, в котором считаются формулы, и временем на часах (UTC).
// С 1972 года она растёт скачками, когда вводят секунду координации; до этого берём плавную оценку.
// Для машины времени это важно: в 1969 году разница была на полминуты меньше нынешней.
const LEAPS = [ // [дата, TAI−UTC в секундах]
  ['1972-01-01', 10], ['1972-07-01', 11], ['1973-01-01', 12], ['1974-01-01', 13], ['1975-01-01', 14], ['1976-01-01', 15],
  ['1977-01-01', 16], ['1978-01-01', 17], ['1979-01-01', 18], ['1980-01-01', 19], ['1981-07-01', 20], ['1982-07-01', 21],
  ['1983-07-01', 22], ['1985-07-01', 23], ['1988-01-01', 24], ['1990-01-01', 25], ['1991-01-01', 26], ['1992-07-01', 27],
  ['1993-07-01', 28], ['1994-07-01', 29], ['1996-01-01', 30], ['1997-07-01', 31], ['1999-01-01', 32], ['2006-01-01', 33],
  ['2009-01-01', 34], ['2012-07-01', 35], ['2015-07-01', 36], ['2017-01-01', 37],
].map(([d, s]) => [Date.parse(d + 'T00:00:00Z'), s]);
function ttMinusUtc(ms) {
  if (ms < LEAPS[0][0]) return 42.184 - ((LEAPS[0][0] - ms) / (365.25 * 86400000)) * 0.75; // до 1972 года: примерно 0,75 с в год
  let tai = 10;
  for (const [from, s] of LEAPS) { if (ms >= from) tai = s; else break; }
  return tai + 32.184;
}
const DAY = 86400000;

const norm360 = (x) => ((x % 360) + 360) % 360;
const norm180 = (x) => { x = norm360(x); return x > 180 ? x - 360 : x; };
const jdTT = (ms) => ms / DAY + 2440587.5 + ttMinusUtc(ms) / 86400;

// ---------- Земля и Марс вокруг Солнца ----------
// [значение на эпоху J2000, изменение за столетие]
const ELEMENTS = {
  earth: { a: [1.00000261, 0.00000562], e: [0.01671123, -0.00004392], I: [-0.00001531, -0.01294668], L: [100.46457166, 35999.37244981], peri: [102.93768193, 0.32327364], node: [0, 0] },
  mars: { a: [1.52371034, 0.00001847], e: [0.09339410, 0.00007882], I: [1.84969142, -0.00813131], L: [-4.55343205, 19140.30268499], peri: [-23.94362959, 0.44441088], node: [49.55953891, -0.29257343] },
};

// Гелиоцентрические координаты в а. е. (эклиптика J2000). body: 'earth' | 'mars'.
export function heliocentric(body, ms) {
  const T = (jdTT(ms) - 2451545.0) / 36525;
  const el = ELEMENTS[body];
  const v = (k) => el[k][0] + el[k][1] * T;
  const a = v('a'), e = v('e'), I = v('I') * DEG, node = v('node') * DEG;
  const w = (v('peri') - v('node')) * DEG;
  const M = norm180(v('L') - v('peri')) * DEG;
  let E = M + e * Math.sin(M);
  for (let i = 0; i < 8; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  const xp = a * (Math.cos(E) - e), yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const cw = Math.cos(w), sw = Math.sin(w), cO = Math.cos(node), sO = Math.sin(node), cI = Math.cos(I), sI = Math.sin(I);
  return {
    x: (cw * cO - sw * sO * cI) * xp + (-sw * cO - cw * sO * cI) * yp,
    y: (cw * sO + sw * cO * cI) * xp + (-sw * sO + cw * cO * cI) * yp,
    z: sw * sI * xp + cw * sI * yp,
  };
}

// Расстояние Земля — Марс и взаимное положение планет.
export function earthMars(ms) {
  const e = heliocentric('earth', ms), m = heliocentric('mars', ms);
  const au = Math.hypot(m.x - e.x, m.y - e.y, m.z - e.z);
  const km = au * AU_KM;
  return {
    earth: e, mars: m, au, km,
    lightSec: km / C_KMS,
    // На сколько градусов Марс опережает Землю на орбите (−180…180).
    lead: norm180((Math.atan2(m.y, m.x) - Math.atan2(e.y, e.x)) / DEG),
  };
}

// Скорость изменения расстояния, км/с (минус: планеты сближаются).
export function earthMarsRate(ms) {
  return (earthMars(ms + 3600000).km - earthMars(ms - 3600000).km) / 7200;
}

// Ближайшее по времени минимальное расстояние (противостояние), поиск вперёд от ms.
export function nextClosestApproach(ms) {
  let prev = earthMars(ms).km, falling = false;
  for (let t = ms + DAY; t < ms + 900 * DAY; t += DAY) {
    const d = earthMars(t).km;
    if (d < prev) falling = true;
    else if (falling) {
      // уточняем по часам вокруг найденных суток
      let best = { ms: t - DAY, km: prev };
      for (let h = t - 2 * DAY; h <= t; h += 3600000) { const k = earthMars(h).km; if (k < best.km) best = { ms: h, km: k }; }
      return best;
    }
    prev = d;
  }
  return null;
}

// Окно запуска к Марсу. Самый экономный перелёт (гомановский) занимает половину
// вытянутого эллипса: корабль стартует от Земли и прилетает в точку орбиты Марса
// на противоположной стороне от Солнца. Окно открыто, когда Марс окажется в этой
// точке как раз к моменту прилёта. Функция возвращает промах в градусах (0 = идеальный
// день старта) и длительность перелёта в сутках.
// Это оценка: на прошлых окнах (2011–2026) она расходится с реальными датами
// запусков не больше чем на месяц, обычно на одну-две недели.
export function launchWindowMiss(ms) {
  const e = heliocentric('earth', ms);
  const r1 = Math.hypot(e.x, e.y, e.z);
  let tof = 259, m;
  for (let i = 0; i < 6; i++) {
    m = heliocentric('mars', ms + tof * DAY);
    tof = 0.5 * Math.pow((r1 + Math.hypot(m.x, m.y, m.z)) / 2, 1.5) * 365.25; // третий закон Кеплера
  }
  m = heliocentric('mars', ms + tof * DAY);
  return { deg: norm180((Math.atan2(m.y, m.x) - Math.atan2(e.y, e.x)) / DEG - 180), tofDays: tof };
}
export const WINDOW_HALF_WIDTH = 15; // градусов: примерно ±1 месяц вокруг лучшего дня
export function inLaunchWindow(ms) {
  return Math.abs(launchWindowMiss(ms).deg) <= WINDOW_HALF_WIDTH;
}
// Ближайший будущий «лучший день» для старта.
export function nextLaunchWindow(ms) {
  let prev = launchWindowMiss(ms).deg;
  for (let t = ms + DAY; t < ms + 900 * DAY; t += DAY) {
    const cur = launchWindowMiss(t);
    if (prev > 0 && cur.deg <= 0 && prev - cur.deg < 5) return { ms: t, tofDays: cur.tofDays };
    prev = cur.deg;
  }
  return null;
}

// ---------- Земля и Солнце ----------
// Видимое положение Солнца (Meeus, гл. 25, упрощённо) и точка на Земле, над которой оно в зените.
export function sun(ms) {
  const T = (jdTT(ms) - 2451545.0) / 36525;
  const M = (357.52911 + 35999.05029 * T - 0.0001537 * T * T) * DEG;
  const C = (1.914602 - 0.004817 * T) * Math.sin(M) + (0.019993 - 0.000101 * T) * Math.sin(2 * M) + 0.000289 * Math.sin(3 * M);
  const omega = (125.04 - 1934.136 * T) * DEG;
  const lambda = norm360(280.46646 + 36000.76983 * T + 0.0003032 * T * T + C - 0.00569 - 0.00478 * Math.sin(omega));
  const eps = (23.439291 - 0.0130042 * T + 0.00256 * Math.cos(omega)) * DEG;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda * DEG), Math.cos(lambda * DEG)) / DEG;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda * DEG)) / DEG;
  const dUT = ms / DAY + 2440587.5 - 2451545.0;
  const gmst = norm360(280.46061837 + 360.98564736629 * dUT + 0.000387933 * T * T); // гринвичское звёздное время
  return { lambda, dec, subLon: norm180(ra - gmst), subLat: dec };
}

const EARTH_SEASONS = ['весна', 'лето', 'осень', 'зима'];
const SEASON_TURNS = ['весеннее равноденствие', 'летнее солнцестояние', 'осеннее равноденствие', 'зимнее солнцестояние'];
export function earth(ms) {
  const p = heliocentric('earth', ms), au = Math.hypot(p.x, p.y, p.z), s = sun(ms);
  return {
    sunKm: au * AU_KM, lightSec: (au * AU_KM) / C_KMS,
    speed: 29.7847 * Math.sqrt(2 / au - 1 / 1.00000261), // км/с, из закона сохранения энергии на орбите
    sunLon: s.subLon, sunLat: s.subLat,
    season: EARTH_SEASONS[Math.floor(s.lambda / 90) % 4],   // сезон в северном полушарии
  };
}
// Ближайшее равноденствие или солнцестояние (названия для северного полушария).
export function nextSeasonTurn(ms) {
  const quarter = (t) => Math.floor(sun(t).lambda / 90);
  const q0 = quarter(ms);
  for (let t = ms + 3600000; t < ms + 100 * DAY; t += 3600000) {
    if (quarter(t) !== q0) {
      let lo = t - 3600000, hi = t;                       // уточняем момент делением пополам, до секунд
      for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (quarter(mid) === q0) lo = mid; else hi = mid; }
      return { ms: hi, name: SEASON_TURNS[quarter(t) % 4] };
    }
  }
  return null;
}
// Ближайший перигелий (Земля ближе всего к Солнцу) или афелий (дальше всего).
export function nextApsis(ms) {
  const r = (t) => { const p = heliocentric('earth', t); return Math.hypot(p.x, p.y, p.z); };
  let prev = r(ms), dir = Math.sign(r(ms + DAY) - prev);
  for (let t = ms + DAY; t < ms + 400 * DAY; t += DAY) {
    const cur = r(t), d = Math.sign(cur - prev);
    if (d && d !== dir) return { ms: t - DAY, km: prev * AU_KM, kind: dir < 0 ? 'перигелий' : 'афелий' };
    prev = cur;
  }
  return null;
}

// ---------- Луна ----------
// Члены ряда для расстояния: [D, M, M', F, коэффициент в метрах]
const MOON_R = [
  [0, 0, 1, 0, -20905355], [2, 0, -1, 0, -3699111], [2, 0, 0, 0, -2955968], [0, 0, 2, 0, -569925],
  [0, 1, 0, 0, 48888], [0, 0, 0, 2, -3149], [2, 0, -2, 0, 246158], [2, -1, -1, 0, -152138],
  [2, 0, 1, 0, -170733], [2, -1, 0, 0, -204586], [0, 1, -1, 0, -129620], [1, 0, 0, 0, 108743],
  [0, 1, 1, 0, 104755], [2, 0, 0, -2, 10321], [0, 0, 1, -2, 79661], [4, 0, -1, 0, -34782],
  [0, 0, 3, 0, -23210], [4, 0, -2, 0, -21636], [2, 1, -1, 0, 24208], [2, 1, 0, 0, 30824],
  [1, 0, -1, 0, -8379], [1, 1, 0, 0, -16675], [2, -1, 1, 0, -12831], [2, 0, 2, 0, -10445],
  [4, 0, 0, 0, -11650], [2, 0, -3, 0, 14403], [0, 1, -2, 0, -7003], [2, -1, -2, 0, 10056],
  [1, 0, 1, 0, 6322], [2, -2, 0, 0, -9884],
];

function moonArgs(ms) {
  const T = (jdTT(ms) - 2451545.0) / 36525;
  return {
    T,
    D: 297.8501921 + 445267.1114034 * T - 0.0018819 * T * T + (T * T * T) / 545868,
    M: 357.5291092 + 35999.0502909 * T - 0.0001536 * T * T,
    Mp: 134.9633964 + 477198.8675055 * T + 0.0087414 * T * T + (T * T * T) / 69699,
    F: 93.272095 + 483202.0175233 * T - 0.0036539 * T * T,
  };
}

const PHASES = [
  [6, 'новолуние'], [84, 'растущий серп'], [96, 'первая четверть'], [174, 'растущая Луна'],
  [186, 'полнолуние'], [264, 'убывающая Луна'], [276, 'последняя четверть'], [354, 'убывающий серп'], [360, 'новолуние'],
];

export function moon(ms) {
  const { T, D, M, Mp, F } = moonArgs(ms);
  const E = 1 - 0.002516 * T - 0.0000074 * T * T;
  let sum = 0;
  for (const [d, m, mp, f, c] of MOON_R) {
    const k = Math.abs(m) === 1 ? E : Math.abs(m) === 2 ? E * E : 1;
    sum += c * k * Math.cos((d * D + m * M + mp * Mp + f * F) * DEG);
  }
  const km = 385000.56 + sum / 1000;
  // Фазовый угол и освещённая доля диска
  const i = 180 - D - 6.289 * Math.sin(Mp * DEG) + 2.1 * Math.sin(M * DEG) - 1.274 * Math.sin((2 * D - Mp) * DEG)
    - 0.658 * Math.sin(2 * D * DEG) - 0.214 * Math.sin(2 * Mp * DEG) - 0.11 * Math.sin(D * DEG);
  const illum = (1 + Math.cos(i * DEG)) / 2;
  const elong = norm360(180 - i); // 0 = новолуние, 180 = полнолуние
  // Подсолнечная точка на Луне (селенографическая долгота, восток со знаком плюс).
  // Луна вращается равномерно, поэтому долгота растёт вместе со средней элонгацией D;
  // поправка: неравномерность видимого движения Солнца. Широта всегда в пределах ±1,6°, берём 0.
  const sunLon = norm180(180 - D + 1.9146 * Math.sin(M * DEG) + 0.02 * Math.sin(2 * M * DEG));
  return {
    km, lightSec: km / C_KMS, illum, elong,
    waxing: elong < 180,
    phase: PHASES.find((p) => elong < p[0])[1],
    sunLon, sunLat: 0,
  };
}

// Точка на Земле, над которой Луна сейчас в зените (сокращённые ряды Meeus, гл. 47; точность около 0,1°).
export function moonPoint(ms) {
  const { T, D, M, Mp, F } = moonArgs(ms);
  const s = (x) => Math.sin(x * DEG);
  const lon = 218.3164477 + 481267.88123421 * T
    + 6.289 * s(Mp) + 1.274 * s(2 * D - Mp) + 0.658 * s(2 * D) + 0.214 * s(2 * Mp) - 0.186 * s(M) - 0.114 * s(2 * F)
    + 0.059 * s(2 * D - 2 * Mp) + 0.057 * s(2 * D - M - Mp) + 0.053 * s(2 * D + Mp) + 0.046 * s(2 * D - M)
    - 0.041 * s(Mp - M) - 0.035 * s(D) - 0.030 * s(M + Mp);
  const lat = 5.128 * s(F) + 0.281 * s(Mp + F) + 0.278 * s(Mp - F) + 0.173 * s(2 * D - F)
    + 0.055 * s(2 * D - Mp + F) + 0.046 * s(2 * D - Mp - F) + 0.033 * s(2 * D + F) + 0.017 * s(2 * Mp + F);
  const eps = (23.439291 - 0.0130042 * T) * DEG, l = lon * DEG, b = lat * DEG;
  const ra = Math.atan2(Math.sin(l) * Math.cos(eps) - Math.tan(b) * Math.sin(eps), Math.cos(l)) / DEG;
  const dec = Math.asin(Math.sin(b) * Math.cos(eps) + Math.cos(b) * Math.sin(eps) * Math.sin(l)) / DEG;
  const dUT = ms / DAY + 2440587.5 - 2451545.0;
  const gmst = norm360(280.46061837 + 360.98564736629 * dUT);
  return { ra: norm360(ra), dec, subLon: norm180(ra - gmst), subLat: dec };
}

// Ближайший момент, когда Луна достигнет заданной фазы (0 = новолуние, 180 = полнолуние).
export function nextMoonPhase(ms, target) {
  const diff = (t) => norm180(moon(t).elong - target);
  let prev = diff(ms);
  for (let t = ms + 3600000; t < ms + 31 * DAY; t += 3600000) {
    const d = diff(t);
    if (prev < 0 && d >= 0 && d - prev < 10) return t - 3600000 * (d / (d - prev));
    prev = d;
  }
  return null;
}

// ---------- Марс: время, сезон, марсоходы ----------
const SOL_SEC = 88775.244; // длина солнечных суток на Марсе в секундах
// Константы подобраны по метаданным снимков NASA: floor(MSD + долгота/360 − offset) = номер сола.
// lon: восточная долгота места посадки в градусах.
export const ROVERS = {
  perseverance: { name: 'Perseverance', place: 'кратер Езеро', lon: 77.45, offset: 52304 },
  curiosity: { name: 'Curiosity', place: 'кратер Гейл', lon: 137.44, offset: 49269 },
};

const SEASONS = ['весна', 'лето', 'осень', 'зима'];
const MY39_START = Date.UTC(2026, 8, 30); // начало 39-го марсианского года (весеннее равноденствие севера)
const MARS_YEAR_DAYS = 686.9726;

function hms(hours) {
  const s = Math.floor(hours * 3600);
  const p = (n) => String(n).padStart(2, '0');
  return { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60), s: s % 60, text: `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}`, full: `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}` };
}

export function mars(ms) {
  const jd = jdTT(ms);
  const msd = (jd - 2405522.0028779) / 1.0274912517; // Mars Sol Date
  const mtc = ((msd % 1) + 1) % 1 * 24;             // координированное марсианское время, часы

  // Ареоцентрическая долгота Солнца Ls: 0° = весеннее равноденствие северного полушария
  const d = jd - 2451545.0;
  const M = norm360(19.3871 + 0.52402073 * d) * DEG;
  const A = [0.0071, 0.0057, 0.0039, 0.0037, 0.0021, 0.002, 0.0018];
  const tau = [2.2353, 2.7543, 1.1177, 15.7866, 2.1354, 2.4694, 32.8493];
  const phi = [49.409, 168.173, 191.837, 21.736, 15.704, 95.528, 49.095];
  let pbs = 0;
  for (let i = 0; i < 7; i++) pbs += A[i] * Math.cos(((0.985626 * d) / tau[i] + phi[i]) * DEG);
  const eoc = (10.691 + 3e-7 * d) * Math.sin(M) + 0.623 * Math.sin(2 * M) + 0.05 * Math.sin(3 * M)
    + 0.005 * Math.sin(4 * M) + 0.0005 * Math.sin(5 * M) + pbs;
  const ls = norm360(270.3871 + 0.524038496 * d + eoc);

  const rovers = {};
  for (const [id, r] of Object.entries(ROVERS)) {
    const local = msd + r.lon / 360;
    rovers[id] = { ...r, sol: Math.floor(local - r.offset), time: hms(((local % 1) + 1) % 1 * 24) };
  }
  // Подсолнечная точка: где на Марсе сейчас полдень (долгота на восток) и склонение Солнца.
  const L = ls * DEG;
  const eot = 2.861 * Math.sin(2 * L) - 0.071 * Math.sin(4 * L) + 0.002 * Math.sin(6 * L) - eoc; // уравнение времени, градусы
  const sunLon = norm180(-(mtc * 15 + eot + 180));
  const sunLat = Math.asin(0.42565 * Math.sin(L)) / DEG + 0.25 * Math.sin(L);
  return {
    msd, mtc: hms(mtc), ls, sunLon, sunLat,
    season: SEASONS[Math.floor(ls / 90) % 4],        // сезон в северном полушарии
    year: 39 + Math.floor((ms - MY39_START) / (MARS_YEAR_DAYS * DAY)),
    rovers,
  };
}
export { SOL_SEC };
