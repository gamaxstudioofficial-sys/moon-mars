// «Прямо сейчас»: живые цифры, фаза Луны, карта орбит, задержка сигнала, калькулятор веса.
// Вся астрономия считается в js/astro.js, здесь только вывод на страницу.

import {
  earth, earthMars, earthMarsRate, heliocentric, moon, mars,
  nextMoonPhase, nextClosestApproach, nextLaunchWindow, inLaunchWindow, nextSeasonTurn, nextApsis,
} from './astro.js';

const $ = (id) => document.getElementById(id);
const DAY = 86400000;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- Форматирование ----------
const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plural = (n, forms) => {
  n = Math.abs(n) % 100; const d = n % 10;
  return n > 10 && n < 20 ? forms[2] : d === 1 ? forms[0] : d >= 2 && d <= 4 ? forms[1] : forms[2];
};
const DAYS = ['день', 'дня', 'дней'];
const fmtMoonKm = (km) => nf0.format(Math.round(km / 10) * 10) + ' км';
const fmtMarsKm = (km) => nf1.format(km / 1e6) + ' млн км';
const fmtDelay = (s) => (s < 60 ? nf2.format(s) + ' с' : `${Math.floor(s / 60)} мин ${String(Math.floor(s % 60)).padStart(2, '0')} с`);
const fmtClock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function fmtDate(ms, opts = { day: 'numeric', month: 'long', year: 'numeric' }) {
  return new Date(ms).toLocaleDateString('ru-RU', opts).replace(/\s?г\.$/, '');
}
const fmtDay = (ms) => fmtDate(ms, new Date(ms).getFullYear() === new Date().getFullYear() ? { day: 'numeric', month: 'long' } : undefined);
function inDays(ms, from = Date.now()) {
  const n = Math.round((ms - from) / DAY);
  return n <= 0 ? 'сегодня' : n === 1 ? 'завтра' : `через ${nf0.format(n)} ${plural(n, DAYS)}`;
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// Координаты по-русски: «22,8° ю. ш.», «38,5° в. д.»
const fmtLat = (v) => `${nf1.format(Math.abs(v))}° ${v >= 0 ? 'с. ш.' : 'ю. ш.'}`;
const fmtLon = (v) => `${nf1.format(Math.abs(v))}° ${v >= 0 ? 'в. д.' : 'з. д.'}`;
const pad2 = (n) => String(n).padStart(2, '0');
function set(id, text) {
  const e = $(id);
  if (e && e.textContent !== text) e.textContent = text;
}

// ---------- Фаза Луны: рисунок ----------
// Берём тот же снимок Луны, что и в шапке, и обрезаем его по освещённой части:
// дуга края диска плюс эллиптическая дуга терминатора.
const MOON_PHOTO = 'assets/disc-moon.jpg';
// Луна на снимке: диаметр 40% высоты кадра, центр в точке (54,2%; 55%). Радиус диска на рисунке: 50.
const MOON_IMG = `<image href="${MOON_PHOTO}" x="-203.25" y="-137.5" width="375" height="250"/>`;
function drawPhase(m) {
  const svg = $('phase');
  if (!svg) return;
  const R = 50, rx = (R * Math.abs(1 - 2 * m.illum)).toFixed(2);
  const sweep = m.illum > 0.5 ? 1 : 0;
  const lit = `M0 ${-R}A${R} ${R} 0 0 1 0 ${R}A${rx} ${R} 0 0 ${sweep} 0 ${-R}Z`;
  const flip = m.waxing ? '' : ' transform="scale(-1 1)"'; // растущая Луна освещена справа (для северного полушария)
  svg.innerHTML = `<clipPath id="ph-disc"><circle r="${R}"/></clipPath><clipPath id="ph-lit"${flip}><path d="${lit}"/></clipPath>`
    + `<circle r="${R}" class="dark"/><g clip-path="url(#ph-disc)" class="shade">${MOON_IMG}</g>`
    + `<g clip-path="url(#ph-lit)"><circle r="${R}" class="lit"/><g clip-path="url(#ph-disc)">${MOON_IMG}</g></g>`;
  svg.setAttribute('aria-label', `Фаза Луны: ${m.phase}, освещено ${Math.round(m.illum * 100)}% диска`);
}

// ---------- Живые цифры ----------
let slowAt = 0;
function tick() {
  const now = Date.now();
  const mn = moon(now), em = earthMars(now), ma = mars(now), ea = earth(now);

  const d = new Date(now);
  set('e-clock', `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`);
  set('e-dist', fmtMarsKm(ea.sunKm));
  set('e-light', `свет идёт ${fmtDelay(ea.lightSec)}`);
  set('h-earth', fmtMarsKm(ea.sunKm));
  set('e-speed', `${nf1.format(ea.speed)} км/с`);
  set('e-speed2', `около ${nf0.format(Math.round(ea.speed * 3.6))} тыс. км/ч`);
  set('e-sub', fmtLat(ea.sunLat));
  set('e-sub2', fmtLon(ea.sunLon));
  set('e-season', `${cap(ea.season)} на севере`);
  set('m-noon', fmtLon(mn.sunLon));

  set('m-phase', cap(mn.phase));
  set('m-illum', `освещено ${Math.round(mn.illum * 100)}% диска`);
  set('m-dist', fmtMoonKm(mn.km));
  set('m-delay', fmtDelay(mn.lightSec));
  set('h-moon', fmtMoonKm(mn.km));

  set('r-clock', ma.mtc.full);
  set('r-dist', fmtMarsKm(em.km));
  set('r-delay', fmtDelay(em.lightSec));
  set('h-mars', fmtMarsKm(em.km));
  set('r-season', `${cap(ma.season)} на севере`);
  set('r-year', `марсианский год ${ma.year}`);
  const rover = (r) => `сол ${r.sol} · ${r.time.text} местного`;
  set('r-pers', rover(ma.rovers.perseverance));
  set('r-cur', rover(ma.rovers.curiosity));

  if (!signal.active) { set('s-moon', fmtDelay(mn.lightSec)); set('s-mars', fmtDelay(em.lightSec)); }

  // То, что меняется медленно, пересчитываем раз в минуту.
  if (now - slowAt > 60000) {
    slowAt = now;
    drawPhase(mn);
    const rate = earthMarsRate(now);
    set('r-rate', `${rate < 0 ? 'сближается' : 'удаляется'} на ${nf1.format(Math.abs(rate))} км/с`);
    const full = nextMoonPhase(now, 180), newMoon = nextMoonPhase(now, 0);
    if (full) { set('m-full', fmtDay(full)); set('m-full-in', inDays(full)); }
    if (newMoon) { set('m-new', fmtDay(newMoon)); set('m-new-in', inDays(newMoon)); }
    const turn = nextSeasonTurn(now), apsis = nextApsis(now);
    if (turn) set('e-turn', `${turn.name}: ${fmtDay(turn.ms)}`);
    if (apsis) {
      set('e-apsis-l', apsis.kind === 'перигелий' ? 'Ближе всего к Солнцу' : 'Дальше всего от Солнца');
      set('e-apsis', `около ${fmtDay(apsis.ms)}`);
      set('e-apsis2', `${apsis.kind}, ${fmtMarsKm(apsis.km)}`);
    }
  }
}

// ---------- Карта орбит ----------
const SCALE = 98; // пикселей на астрономическую единицу
const orbit = { offset: 0, playing: false, raf: 0, window: null, close: null };

function orbitPath(body, periodDays, now) {
  let d = '';
  for (let i = 0; i <= 96; i++) {
    const p = heliocentric(body, now + (i / 96) * periodDays * DAY);
    d += `${i ? 'L' : 'M'}${(p.x * SCALE).toFixed(1)} ${(-p.y * SCALE).toFixed(1)}`;
  }
  return d + 'Z';
}
function drawOrbit() {
  const now = Date.now(), t = now + orbit.offset * DAY;
  const em = earthMars(t);
  const ex = em.earth.x * SCALE, ey = -em.earth.y * SCALE, mx = em.mars.x * SCALE, my = -em.mars.y * SCALE;
  $('o-earth').setAttribute('transform', `translate(${ex.toFixed(1)} ${ey.toFixed(1)})`);
  $('o-mars').setAttribute('transform', `translate(${mx.toFixed(1)} ${my.toFixed(1)})`);
  const line = $('o-line');
  line.setAttribute('x1', ex); line.setAttribute('y1', ey); line.setAttribute('x2', mx); line.setAttribute('y2', my);

  set('o-date', orbit.offset === 0 ? 'сегодня' : fmtDate(t));
  set('o-dist', fmtMarsKm(em.km));
  set('o-delay', fmtDelay(em.lightSec));

  const status = $('o-status');
  const open = inLaunchWindow(t);
  let text;
  if (open) text = 'Окно запуска к Марсу открыто: планеты стоят удобно для перелёта.';
  else {
    const w = nextLaunchWindow(t);
    text = w ? `Окно запуска закрыто. До следующего около ${nf0.format(Math.round((w.ms - t) / DAY))} ${plural(Math.round((w.ms - t) / DAY), DAYS)}.` : 'Окно запуска закрыто.';
  }
  status.classList.toggle('open', open);
  set('o-status', text);
  $('o-range').value = orbit.offset;
}
function stopPlay() {
  orbit.playing = false;
  cancelAnimationFrame(orbit.raf);
  set('o-play', 'Прокрутить');
}
function play() {
  if (orbit.playing) return stopPlay();
  orbit.playing = true;
  set('o-play', 'Остановить');
  const max = +$('o-range').max;
  if (orbit.offset >= max) orbit.offset = 0;
  let last = performance.now();
  const step = (ts) => {
    if (!orbit.playing) return;
    orbit.offset = Math.min(max, orbit.offset + (ts - last) * 0.12); // около 120 суток в секунду
    last = ts;
    drawOrbit();
    if (orbit.offset >= max) return stopPlay();
    orbit.raf = requestAnimationFrame(step);
  };
  orbit.raf = requestAnimationFrame(step);
}
function initOrbit() {
  if (!$('orbit')) return;
  const now = Date.now(), range = $('o-range'), max = +range.max;
  $('o-pe').setAttribute('d', orbitPath('earth', 365.256, now));
  $('o-pm').setAttribute('d', orbitPath('mars', 686.98, now));

  orbit.close = nextClosestApproach(now);
  orbit.window = nextLaunchWindow(now);
  const ticks = $('o-ticks');
  const tick = (ms, cls, label) => {
    const days = (ms - now) / DAY;
    if (days < 0 || days > max) return;
    const s = document.createElement('span');
    s.className = cls; s.style.left = (days / max) * 100 + '%'; s.textContent = label;
    ticks.appendChild(s);
  };
  if (orbit.close) {
    set('k-close', `${fmtDate(orbit.close.ms)} · ${fmtMarsKm(orbit.close.km)} · ${inDays(orbit.close.ms)}`);
    tick(orbit.close.ms, 't-close', 'сближение');
  }
  if (orbit.window) {
    set('k-window', `примерно ${fmtDate(orbit.window.ms, { month: 'long', year: 'numeric' })} · перелёт около ${Math.round(orbit.window.tofDays / 30.4)} мес.`);
    tick(orbit.window.ms, 't-win', 'окно запуска');
  }

  range.addEventListener('input', () => { stopPlay(); orbit.offset = +range.value; drawOrbit(); });
  $('o-play').addEventListener('click', play);
  $('o-reset').addEventListener('click', () => { stopPlay(); orbit.offset = 0; drawOrbit(); });
  drawOrbit();
}

// ---------- Задержка сигнала ----------
const signal = { active: false, raf: 0 }; // active: сигнал отправлен и ещё не сброшен
function initSignal() {
  const go = $('s-go');
  if (!go) return;
  const lanes = { moon: document.querySelector('.lane[data-t="moon"] .beam'), mars: document.querySelector('.lane[data-t="mars"] .beam') };
  const show = (beam, p, on) => { beam.style.setProperty('--p', p); beam.style.setProperty('--on', on); };
  const reset = () => {
    signal.active = false;
    cancelAnimationFrame(signal.raf);
    show(lanes.moon, 0, 0); show(lanes.mars, 0, 0);
    set('s-go', 'Отправить сигнал');
    set('s-note', ' ');
  };
  go.addEventListener('click', () => {
    if (signal.active) return reset();
    const now = Date.now();
    const delays = { moon: moon(now).lightSec, mars: earthMars(now).lightSec };
    signal.active = true;
    set('s-go', 'Сбросить');
    const start = performance.now();
    const frame = (ts) => {
      if (!signal.active) return;
      const speed = $('s-fast').checked ? 60 : 1;
      // Ускорение можно включить на лету: считаем прошедшее «сигнальное» время по шагам.
      frame.elapsed = (frame.elapsed || 0) + ((ts - (frame.last || start)) / 1000) * speed;
      frame.last = ts;
      const e = frame.elapsed;
      const pm = Math.min(1, e / delays.moon), pr = Math.min(1, e / delays.mars);
      show(lanes.moon, pm, 1); show(lanes.mars, pr, 1);
      set('s-moon', pm >= 1 ? `доставлен за ${fmtDelay(delays.moon)}` : `${nf2.format(e)} с из ${fmtDelay(delays.moon)}`);
      set('s-mars', pr >= 1 ? `доставлен за ${fmtDelay(delays.mars)}` : `в пути ${fmtClock(e)} из ${fmtClock(delays.mars)}`);
      if (pm >= 1 && pr < 1) set('s-note', 'До Луны сигнал уже дошёл. До Марса он всё ещё летит, а ответ вернётся через столько же.');
      if (pr >= 1) {
        set('s-note', `Сигнал на Марсе. Ответ придёт на Землю ещё через ${fmtDelay(delays.mars)}: разговор в реальном времени невозможен.`);
        return;
      }
      signal.raf = requestAnimationFrame(frame);
    };
    signal.raf = requestAnimationFrame(frame);
  });
}

// ---------- Вес на Луне и Марсе ----------
function initWeight() {
  const input = $('w-in');
  if (!input) return;
  const upd = () => {
    const kg = Math.min(500, Math.max(0, parseFloat(String(input.value).replace(',', '.')) || 0));
    set('w-moon', nf1.format(kg * 1.62 / 9.81) + ' кг');
    set('w-mars', nf1.format(kg * 3.72 / 9.81) + ' кг');
  };
  input.addEventListener('input', upd);
  upd();
}

// ---------- Запуск ----------
tick();
setInterval(tick, 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
initOrbit();
initSignal();
initWeight();
if (reduceMotion) $('o-play')?.setAttribute('hidden', '');
