#!/usr/bin/env node
// Проверка расчётов из js/astro.js по независимым данным NASA.
// Запуск: npm run check
//  1) расстояния до Марса и Луны и фаза Луны сверяются с эфемеридами JPL Horizons;
//  2) сол и местное время марсоходов сверяются с метаданными их свежих снимков.

import { earthMars, moon, mars, sun, earth, moonPoint, AU_KM } from '../js/astro.js';
import { parseTLE, satellite } from '../js/iss.js';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const UA = 'Mozilla/5.0 (compatible; moon-mars-site/1.0)';
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

async function horizons(command, start, stop, step) {
  const q = new URLSearchParams({
    format: 'text', COMMAND: `'${command}'`, OBJ_DATA: "'NO'", MAKE_EPHEM: "'YES'", EPHEM_TYPE: "'OBSERVER'",
    CENTER: "'500@399'", START_TIME: `'${start}'`, STOP_TIME: `'${stop}'`, STEP_SIZE: `'${step}'`,
    QUANTITIES: "'10,20'", CSV_FORMAT: "'YES'",
  });
  const r = await fetch('https://ssd.jpl.nasa.gov/api/horizons.api?' + q, { headers: { 'user-agent': UA } });
  const txt = await r.text();
  const body = txt.split('$$SOE')[1]?.split('$$EOE')[0];
  if (!body) throw new Error('Horizons не вернул таблицу');
  return body.trim().split('\n').map((line) => {
    const c = line.split(',').map((s) => s.trim());
    const m = c[0].match(/(\d{4})-(\w{3})-(\d{2}) (\d{2}):(\d{2})/);
    return { ms: Date.UTC(+m[1], MONTHS[m[2]], +m[3], +m[4], +m[5]), illum: +c[3] / 100, km: +c[4] * AU_KM };
  });
}

let failed = false;
function report(name, worst, limit, unit) {
  const ok = worst <= limit;
  if (!ok) failed = true;
  console.log(`${ok ? '✓' : '✗'} ${name}: наибольшее расхождение ${worst.toFixed(unit === '%' || unit === '°' ? 2 : 0)} ${unit} (допуск ${limit} ${unit})`);
}

const today = new Date().toISOString().slice(0, 10);
const plus = (days) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

// --- Марс: три года вперёд, шаг 20 суток ---
const marsRows = await horizons('499', today, plus(1100), '20d');
report('Земля — Марс', Math.max(...marsRows.map((r) => Math.abs(earthMars(r.ms).km - r.km))), 60000, 'км');

// --- Луна: два месяца, шаг 6 часов ---
const moonRows = await horizons('301', today, plus(60), '6h');
report('Земля — Луна', Math.max(...moonRows.map((r) => Math.abs(moon(r.ms).km - r.km))), 60, 'км');
report('Освещённость Луны', Math.max(...moonRows.map((r) => Math.abs(moon(r.ms).illum - r.illum))) * 100, 1, '%');

// --- Где Солнце в зените: от этого зависит, как освещены планеты в шапке ---
async function subsolar(command) {
  const q = new URLSearchParams({
    format: 'text', COMMAND: `'${command}'`, OBJ_DATA: "'NO'", MAKE_EPHEM: "'YES'", EPHEM_TYPE: "'OBSERVER'",
    CENTER: "'500@399'", START_TIME: `'${today}'`, STOP_TIME: `'${plus(40)}'`, STEP_SIZE: "'2d'", QUANTITIES: "'15'", CSV_FORMAT: "'YES'",
  });
  const txt = await (await fetch('https://ssd.jpl.nasa.gov/api/horizons.api?' + q, { headers: { 'user-agent': UA } })).text();
  return txt.split('$$SOE')[1].split('$$EOE')[0].trim().split('\n').map((line) => {
    const c = line.split(',').map((x) => x.trim());
    const m = c[0].match(/(\d{4})-(\w{3})-(\d{2}) (\d{2}):(\d{2})/);
    return { ms: Date.UTC(+m[1], MONTHS[m[2]], +m[3], +m[4], +m[5]), lon: +c[3], lat: +c[4] };
  });
}
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
try {
  // Луна: у Horizons долгота на восток, как и у нас.
  const rows = await subsolar('301');
  report('Полдень на Луне (долгота)', Math.max(...rows.map((r) => angDiff(moon(r.ms).sunLon, r.lon))), 1, '°');
  // Марс: у Horizons долгота на запад и на момент, когда свет ушёл от планеты, поэтому сдвигаем время на задержку света.
  const mrows = await subsolar('499');
  report('Полдень на Марсе (долгота)', Math.max(...mrows.map((r) => { const t = r.ms - earthMars(r.ms).lightSec * 1000; return angDiff(-mars(t).sunLon, r.lon); })), 1, '°');
  report('Склонение Солнца на Марсе', Math.max(...mrows.map((r) => Math.abs(mars(r.ms).sunLat - r.lat))), 0.5, '°');
} catch (e) { console.log('? Подсолнечные точки: не удалось сверить —', e.message); }
// Земля: 9 декабря 2026 года в 12:00 UTC уравнение времени около +7,5 минуты, то есть полдень примерно на 1,9° з. д.
{
  const s0 = sun(Date.UTC(2026, 11, 9, 12));
  report('Полдень на Земле (контрольная дата)', Math.hypot(s0.subLon + 1.9, s0.subLat + 22.85), 0.2, '°');
}

// --- МКС: сравниваем расчёт по элементам орбиты с независимым сервисом слежения ---
try {
  const j = JSON.parse(await readFile(new URL('../data/iss.json', import.meta.url), 'utf8'));
  const el = parseTLE(j.line1, j.line2);
  // curl надёжнее встроенного fetch: у сервиса бывают проблемы с соединением по IPv6
  const live = JSON.parse(execFileSync('curl', ['-s', '-m', '20', 'https://api.wheretheiss.at/v1/satellites/25544'], { encoding: 'utf8' }));
  const p = satellite(el, live.timestamp * 1000);
  const dLon = ((p.lon - live.longitude + 540) % 360) - 180;
  const km = Math.hypot(p.lat - live.latitude, dLon * Math.cos((live.latitude * Math.PI) / 180)) * 111.2;
  console.log(`  элементам орбиты ${p.ageDays.toFixed(1)} сут.`);
  report('МКС, положение над Землёй', km, 60, 'км');
  report('МКС, высота', Math.abs(p.alt - live.altitude), 15, 'км');
} catch (e) { console.log('? МКС: не удалось сверить —', e.message); }

// --- Марсоходы: сол и местное время по метаданным снимков ---
// Машина времени: расчёт должен работать и для прошлого. В момент наибольшей фазы полного солнечного затмения
// Солнце и Луна стоят в зените почти над одной точкой Земли; сеть для этой проверки не нужна.
{
  const eclipses = ['1999-08-11T11:03:00Z', '2017-08-21T18:26:00Z', '2024-04-08T18:17:00Z'];
  const worst = Math.max(...eclipses.map((iso) => {
    const t = Date.parse(iso), e = earth(t), m = moonPoint(t);
    return Math.hypot(angDiff(e.sunLon, m.subLon) * Math.cos((e.sunLat * Math.PI) / 180), e.sunLat - m.subLat);
  }));
  report('Затмения 1999, 2017 и 2024 годов: Солнце и Луна над одной точкой', worst, 1, '°');
  // Посадка «Аполлона-11»: Солнце стояло примерно на 10,8° над горизонтом (отчёт NASA о полёте).
  const t = Date.parse('1969-07-20T20:17:40Z'), m = moon(t), R = Math.PI / 180;
  const alt = Math.asin(Math.sin(0.674 * R) * Math.sin(m.sunLat * R) + Math.cos(0.674 * R) * Math.cos(m.sunLat * R) * Math.cos((23.473 - m.sunLon) * R)) / R;
  report('Посадка «Аполлона-11»: высота Солнца', Math.abs(alt - 10.8), 1, '°');
}

function lmstDiff(calc, sol, hhmmss) {
  const [h, m, s] = hhmmss.split(':').map(Number);
  const want = h * 3600 + m * 60 + s, got = calc.time.h * 3600 + calc.time.m * 60 + calc.time.s;
  return { solOk: calc.sol === sol, sec: Math.abs(want - got) };
}
try {
  const j = await (await fetch('https://mars.nasa.gov/rss/api/?feed=raw_images&category=mars2020&feedtype=json&ver=1.2&num=50&page=0&order=sol+desc', { headers: { 'user-agent': UA } })).json();
  let worst = 0, sols = true;
  for (const im of j.images) {
    const m = im.date_taken_mars.match(/Sol-(\d+)M([\d:]+)/);
    const r = lmstDiff(mars(Date.parse(im.date_taken_utc + 'Z')).rovers.perseverance, +m[1], m[2]);
    worst = Math.max(worst, r.sec); sols = sols && r.solOk;
  }
  if (!sols) { failed = true; console.log('✗ Perseverance: номер сола не совпал'); }
  report(`Perseverance, местное время (${j.images.length} снимков)`, worst, 120, 'с');
} catch (e) { console.log('? Perseverance: не удалось получить снимки —', e.message); }
try {
  const j = await (await fetch('https://mars.nasa.gov/api/v1/raw_image_items/?order=sol%20desc%2Cdate_taken%20desc&per_page=50&page=0&condition_1=msl%3Amission', { headers: { 'user-agent': UA } })).json();
  let worst = 0, sols = true, n = 0;
  for (const im of j.items) {
    const m = (im.extended?.lmst || '').match(/Sol-(\d+)M([\d:]+)/);
    if (!m) continue;
    const r = lmstDiff(mars(Date.parse(im.date_taken)).rovers.curiosity, +m[1], m[2]);
    worst = Math.max(worst, r.sec); sols = sols && r.solOk; n++;
  }
  if (!sols) { failed = true; console.log('✗ Curiosity: номер сола не совпал'); }
  report(`Curiosity, местное время (${n} снимков)`, worst, 120, 'с');
} catch (e) { console.log('? Curiosity: не удалось получить снимки —', e.message); }

// --- Справочно: что сейчас ---
const now = Date.now(), em = earthMars(now), mn = moon(now), ma = mars(now);
console.log(`\nСейчас: Марс ${(em.km / 1e6).toFixed(2)} млн км, сигнал ${(em.lightSec / 60).toFixed(1)} мин; Луна ${Math.round(mn.km)} км, ${mn.phase}, ${(mn.illum * 100).toFixed(0)}%`);
console.log(`Марс: MTC ${ma.mtc.full}, Ls ${ma.ls.toFixed(1)}°, ${ma.season}, год ${ma.year}; Perseverance сол ${ma.rovers.perseverance.sol} ${ma.rovers.perseverance.time.text}; Curiosity сол ${ma.rovers.curiosity.sol} ${ma.rovers.curiosity.time.text}`);
process.exit(failed ? 1 : 0);
