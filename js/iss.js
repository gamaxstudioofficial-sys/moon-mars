// Где сейчас МКС. Положение считается в браузере по элементам орбиты (TLE),
// которые раз в сутки обновляет scripts/update-data.mjs (файл data/iss.json).
//
// Модель упрощённая: эллипс, который медленно поворачивается из-за сплюснутости Земли
// (вековые поправки J2), плюс торможение в атмосфере из самого TLE. Мелкие колебания орбиты
// не учитываются. На карте это ошибка в десятые доли градуса, пока элементам не больше нескольких суток.
// Точность проверяет scripts/check-astro.mjs по независимому сервису слежения.

const MU = 398600.4418;      // гравитационный параметр Земли, км³/с²
const RE = 6378.137;         // экваториальный радиус Земли, км
const J2 = 1.08262668e-3;    // сплюснутость
const E2 = 6.69437999014e-3; // квадрат эксцентриситета земного эллипсоида
const DEG = Math.PI / 180, TAU = 2 * Math.PI, DAY = 86400000;

// Разбор двух строк TLE.
export function parseTLE(line1, line2) {
  const yy = +line1.slice(18, 20), doy = +line1.slice(20, 32);
  return {
    epoch: Date.UTC(yy < 57 ? 2000 + yy : 1900 + yy, 0, 1) + (doy - 1) * DAY, // момент, на который даны элементы
    ndot2: +line1.slice(33, 43),            // половина ускорения среднего движения, оборотов в сутки²
    inc: +line2.slice(8, 16) * DEG,         // наклонение
    raan: +line2.slice(17, 25) * DEG,       // долгота восходящего узла
    ecc: +('0.' + line2.slice(26, 33)),     // эксцентриситет
    argp: +line2.slice(34, 42) * DEG,       // аргумент перигея
    ma: +line2.slice(43, 51) * DEG,         // средняя аномалия
    n: +line2.slice(52, 63),                // среднее движение, оборотов в сутки
  };
}

// Гринвичское звёздное время, радианы.
function gmst(ms) {
  const d = ms / DAY + 2440587.5 - 2451545.0;
  return ((((280.46061837 + 360.98564736629 * d) % 360) + 360) % 360) * DEG;
}

// Положение спутника на момент ms. sunPoint: [широта, долгота] точки, где Солнце в зените
// (если передать, функция скажет, освещена ли станция Солнцем).
export function satellite(el, ms, sunPoint) {
  const dt = (ms - el.epoch) / 1000, e = el.ecc, cosi = Math.cos(el.inc), sini = Math.sin(el.inc);
  // Среднее движение в TLE дано в «условном» виде: приводим его к настоящей большой полуоси.
  const n0 = (el.n * TAU) / 86400, k2 = 0.5 * J2 * RE * RE, x = 3 * cosi * cosi - 1, beta = Math.pow(1 - e * e, 1.5);
  const a1 = Math.cbrt(MU / (n0 * n0));
  const d1 = (1.5 * k2 * x) / (a1 * a1 * beta);
  const a0 = a1 * (1 - d1 / 3 - d1 * d1 - (134 / 81) * d1 * d1 * d1);
  const d0 = (1.5 * k2 * x) / (a0 * a0 * beta);
  const n = n0 / (1 + d0), a = a0 / (1 - d0);

  // Сплюснутость Земли медленно поворачивает плоскость орбиты и сам эллипс.
  const p = a * (1 - e * e), f = 1.5 * J2 * (RE / p) ** 2 * n;
  const raan = el.raan - f * cosi * dt;
  const argp = el.argp + 0.5 * f * (5 * cosi * cosi - 1) * dt;
  const days = dt / 86400;
  const M = el.ma + (n + 0.5 * f * Math.sqrt(1 - e * e) * x) * dt + TAU * el.ndot2 * days * days;

  let E = M;
  for (let i = 0; i < 8; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  const nu = 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
  const r = a * (1 - e * Math.cos(E)), u = argp + nu;

  // Координаты в невращающейся системе, затем поворот вместе с Землёй.
  const cu = Math.cos(u), su = Math.sin(u), cO = Math.cos(raan), sO = Math.sin(raan);
  const xi = r * (cO * cu - sO * su * cosi), yi = r * (sO * cu + cO * su * cosi), zi = r * su * sini;
  const g = gmst(ms), cg = Math.cos(g), sg = Math.sin(g);
  const xe = xi * cg + yi * sg, ye = -xi * sg + yi * cg;

  // Широта и высота над земным эллипсоидом.
  const rho = Math.hypot(xe, ye);
  let lat = Math.atan2(zi, rho * (1 - E2)), N = RE, alt = 0;
  for (let i = 0; i < 4; i++) {
    N = RE / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
    alt = rho / Math.cos(lat) - N;
    lat = Math.atan2(zi, rho * (1 - (E2 * N) / (N + alt)));
  }
  const out = {
    lat: lat / DEG, lon: Math.atan2(ye, xe) / DEG, alt,
    speed: Math.sqrt(MU * (2 / r - 1 / a)),     // км/с
    period: TAU / n / 60,                        // минут на виток
    ageDays: Math.abs(dt) / 86400,               // насколько старые элементы орбиты
  };
  if (sunPoint) {
    // Станция в тени, если она за Землёй относительно Солнца и ближе к оси тени, чем радиус планеты.
    const la = sunPoint[0] * DEG, lo = sunPoint[1] * DEG;
    const s = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
    const along = xe * s[0] + ye * s[1] + zi * s[2];
    out.sunlit = along > 0 || Math.hypot(xe - along * s[0], ye - along * s[1], zi - along * s[2]) > RE;
  }
  return out;
}
