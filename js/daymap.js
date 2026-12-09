// Карта дня и ночи на Земле с положением МКС.
// Тень считается по положению Солнца на эту минуту (js/astro.js), станция — по элементам её орбиты (js/iss.js).
// Карта рисуется на обычном холсте: ночная сторона — снимок с огнями городов, поверх неё дневная,
// которая плавно гаснет к линии сумерек.

import { sun, moonPoint } from './astro.js';
import { parseTLE, satellite } from './iss.js';

const $ = (id) => document.getElementById(id);
const canvas = $('dm-canvas');

if (canvas && canvas.getContext) {
  const RAD = Math.PI / 180;
  const nf1 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const nf2 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const coord = (lat, lon) => `${nf1.format(Math.abs(lat))}° ${lat >= 0 ? 'с. ш.' : 'ю. ш.'}, ${nf1.format(Math.abs(lon))}° ${lon >= 0 ? 'в. д.' : 'з. д.'}`;
  const pad2 = (n) => String(n).padStart(2, '0');
  const set = (id, text) => { const e = $(id); if (e && e.textContent !== text) e.textContent = text; };

  // Высота Солнца над горизонтом в точке (градусы).
  const sunAlt = (lat, lon, s) => Math.asin(Math.max(-1, Math.min(1,
    Math.sin(lat * RAD) * Math.sin(s.subLat * RAD) + Math.cos(lat * RAD) * Math.cos(s.subLat * RAD) * Math.cos((lon - s.subLon) * RAD)))) / RAD;

  // ---------- Сама карта ----------
  const W = canvas.width, H = canvas.height, ctx = canvas.getContext('2d');
  const dayLayer = document.createElement('canvas'); dayLayer.width = W; dayLayer.height = H;
  const mask = document.createElement('canvas'); mask.width = 360; mask.height = 180;
  const dayCtx = dayLayer.getContext('2d'), maskCtx = mask.getContext('2d');
  const img = { day: new Image(), night: new Image() };
  let loaded = 0;

  function draw() {
    if (loaded < 2) return;
    const s = sun(Date.now()), data = maskCtx.createImageData(360, 180);
    // Маска: 1 там, где день, 0 там, где ночь; между ними полоса сумерек (Солнце от −6° до +3°).
    for (let y = 0; y < 180; y++) {
      const lat = 89.5 - y;
      for (let x = 0; x < 360; x++) {
        let a = (sunAlt(lat, x - 179.5, s) + 6) / 9;
        a = a < 0 ? 0 : a > 1 ? 1 : a;
        data.data[(y * 360 + x) * 4 + 3] = Math.round(a * a * (3 - 2 * a) * 255);
      }
    }
    maskCtx.putImageData(data, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(img.night, 0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';           // огни городов делаем ярче
    ctx.drawImage(img.night, 0, 0, W, H);
    dayCtx.globalCompositeOperation = 'source-over';
    dayCtx.drawImage(img.day, 0, 0, W, H);
    dayCtx.globalCompositeOperation = 'destination-in'; // оставляем дневную карту только там, где маска непрозрачна
    dayCtx.imageSmoothingEnabled = true;
    dayCtx.drawImage(mask, 0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(dayLayer, 0, 0);
  }
  for (const [key, src] of [['day', 'assets/earth-base.jpg'], ['night', 'assets/earth-night.jpg']]) {
    img[key].onload = () => { loaded++; draw(); $('dm-map').classList.add('ready'); };
    img[key].src = src;
  }
  setInterval(draw, 60000); // граница дня и ночи сдвигается на четверть градуса в минуту

  // ---------- Значки: Солнце, Луна, МКС ----------
  const place = (el, lat, lon) => { el.style.left = ((lon + 180) / 360) * 100 + '%'; el.style.top = ((90 - lat) / 180) * 100 + '%'; };
  let tle = null, trackAt = 0;

  // След станции: пунктир за последние 10 минут и линия на виток вперёд. На краю карты линия рвётся.
  function track(now) {
    const build = (from, to) => {
      let d = '', prev = null;
      for (let t = from; t <= to; t += 20000) {
        const p = satellite(tle, t), x = p.lon + 180, y = 90 - p.lat;
        d += (prev === null || Math.abs(x - prev) > 180 ? 'M' : 'L') + x.toFixed(2) + ' ' + y.toFixed(2);
        prev = x;
      }
      return d;
    };
    const period = satellite(tle, now).period * 60000;
    $('dm-past').setAttribute('d', build(now - 600000, now));
    $('dm-future').setAttribute('d', build(now, now + period));
  }

  function tick() {
    const now = Date.now(), s = sun(now), m = moonPoint(now);
    place($('dm-sun'), s.subLat, s.subLon);
    place($('dm-moon'), m.subLat, m.subLon);
    set('dm-sunpt', coord(s.subLat, s.subLon));
    set('dm-moonpt', coord(m.subLat, m.subLon));
    const pin = $('dm-iss');
    if (tle) {
      const p = satellite(tle, now, [s.subLat, s.subLon]);
      if (p.ageDays > 10) {
        // Старым элементам верить нельзя: станцию могло унести на тысячи километров от расчётной точки.
        pin.hidden = true; $('dm-track').style.display = 'none';
        set('dm-isspt', 'нет свежих данных'); set('dm-isslit', 'запустите «npm run update»'); set('dm-issalt', '…'); set('dm-issv', ' ');
      } else {
        pin.hidden = false;
        pin.classList.toggle('dark', !p.sunlit);
        place(pin, p.lat, p.lon);
        set('dm-isspt', coord(p.lat, p.lon));
        set('dm-isslit', p.sunlit ? 'станция освещена Солнцем' : 'станция в тени Земли');
        set('dm-issalt', `около ${Math.round(p.alt / 10) * 10} км`);
        set('dm-issv', `${nf2.format(p.speed)} км/с, виток за ${Math.round(p.period)} мин`);
        if (now - trackAt > 20000) { trackAt = now; track(now); }
      }
    }
  }
  fetch('data/iss.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((j) => {
    tle = parseTLE(j.line1, j.line2);
    tick();
  }).catch(() => { set('dm-isspt', 'нет данных'); set('dm-isslit', ' '); });
  tick();
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { draw(); tick(); } });

  // ---------- Что сейчас в точке под курсором ----------
  const map = $('dm-map'), probe = $('dm-probe'), cross = $('dm-cross');
  const DEFAULT = probe.textContent;
  function show(e) {
    const r = map.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    const lon = x * 360 - 180, lat = 90 - y * 180, s = sun(Date.now()), alt = sunAlt(lat, lon, s);
    const h = (12 + (((lon - s.subLon + 540) % 360) - 180) / 15 + 24) % 24;
    const state = alt > 6 ? `день, Солнце на высоте ${Math.round(alt)}°` : alt > -6 ? 'сумерки, Солнце у горизонта' : 'ночь';
    probe.textContent = `${coord(lat, lon)}: ${state}. Местное солнечное время ${pad2(Math.floor(h))}:${pad2(Math.floor((h % 1) * 60))}.`;
    cross.hidden = false;
    place(cross, lat, lon);
  }
  map.addEventListener('pointermove', show);
  map.addEventListener('pointerdown', show);
  map.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { probe.textContent = DEFAULT; cross.hidden = true; } });
}
