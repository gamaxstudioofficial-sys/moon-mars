// «Земля на связи»: кто из аппаратов у Луны и Марса прямо сейчас разговаривает с Землёй.
// NASA публикует состояние своей Сети дальней космической связи (DSN): три комплекса антенн
// в Калифорнии, Испании и Австралии. Поток обновляется каждые несколько секунд и открыт для чтения
// с других сайтов. Страница опрашивает его сама, пока вкладка на экране.
// Аппараты Китая и часть аппаратов других стран работают через свои сети: о них здесь данных нет.

const FEED = 'https://eyes.nasa.gov/dsn/data/dsn.xml';
const EVERY = 10000;   // как часто спрашивать, мс
const STALE = 45000;   // после стольких миллисекунд без свежих данных считаем, что связи с потоком нет

export const STATIONS = {
  gdscc: { name: 'Голдстоун', where: 'Калифорния, США', lat: 35.2444, lon: -116.8895 },
  mdscc: { name: 'Мадрид', where: 'Испания', lat: 40.2414, lon: -4.248 },
  cdscc: { name: 'Канберра', where: 'Австралия', lat: -35.2209, lon: 148.9813 },
};
// Служебные «цели» антенн: проверки, радиоастрономия, калибровка. Это не аппараты.
const NOT_CRAFT = new Set(['DSN', 'DSS', 'TEST', 'CASS', 'GBRA', 'VLBI', 'RFC', 'GSSR', 'EGS', 'ATOT', 'SGP', 'RSTS', 'HCRA', 'GVRT', 'NONE', '']);
// Как назвать по-русски аппараты, которых нет в нашем списке (остальные показываем кодом NASA).
const OTHERS = {
  VGR1: '«Вояджер-1»', VGR2: '«Вояджер-2»', JNO: '«Юнона» (Юпитер)', JWST: 'телескоп «Джеймс Уэбб»', SPP: 'Parker Solar Probe (Солнце)',
  NHPC: 'New Horizons', EURC: 'Europa Clipper', PSYC: 'Psyche', LUCY: 'Lucy', BEPI: 'BepiColombo (Меркурий)', SOHO: 'SOHO (Солнце)',
  STA: 'STEREO-A (Солнце)', ORX: 'OSIRIS-APEX', CHDR: 'телескоп «Чандра»', TESS: 'телескоп TESS', ACE: 'ACE', WIND: 'Wind', DSCO: 'DSCOVR',
  HYB2: '«Хаябуса-2»', RST: 'телескоп «Роман»', IMAP: 'IMAP', XMM: 'телескоп XMM-Newton', GAIA: 'Gaia', PLC: '«Акацуки»', SWFO: 'SWFO-L1', CGO: 'Carruthers',
  EM1: 'Artemis I', EM2: 'Artemis II', EM3: 'Artemis III', MMS1: 'MMS', MMS2: 'MMS', MMS3: 'MMS', MMS4: 'MMS', HST: 'телескоп «Хаббл»',
};

// state.links: по одной записи на пару «антенна — аппарат», только те, где сейчас идёт сигнал.
export const state = { ok: false, at: 0, links: [] };
const subs = new Set();
/** Подписаться на обновления. Функция вызывается сразу и после каждого свежего ответа. */
export function onDSN(fn) { subs.add(fn); fn(state); }
const emit = () => subs.forEach((fn) => { try { fn(state); } catch (e) { /* чужая ошибка не должна останавливать опрос */ } });

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
function parse(xml) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (!doc.documentElement || doc.documentElement.nodeName !== 'dsn') throw new Error('неожиданный ответ');
  const links = [];
  let station = null;
  for (const node of doc.documentElement.children) {
    if (node.nodeName === 'station') { station = node.getAttribute('name'); continue; }
    if (node.nodeName !== 'dish' || !STATIONS[station]) continue;
    const dish = { station, name: (node.getAttribute('name') || '').replace(/^DSS/, 'DSS-'), az: num(node.getAttribute('azimuthAngle')), el: num(node.getAttribute('elevationAngle')) };
    const by = {};
    const get = (code) => (by[code] ||= { code, ...dish, up: false, down: false, rate: 0, km: 0, lightSec: 0 });
    for (const sig of node.children) {
      const code = (sig.getAttribute('spacecraft') || sig.getAttribute('name') || '').toUpperCase();
      if (NOT_CRAFT.has(code)) continue;
      if (sig.nodeName === 'target') {
        const t = get(code), rtlt = num(sig.getAttribute('rtlt')), km = num(sig.getAttribute('downlegRange'));
        if (km > 0) t.km = km;
        if (rtlt > 0) t.lightSec = rtlt / 2; // в потоке время туда и обратно
        continue;
      }
      const on = sig.getAttribute('active') === 'true' && sig.getAttribute('signalType') !== 'none';
      if (!on) continue;
      const t = get(code);
      if (sig.nodeName === 'upSignal') t.up = true;
      if (sig.nodeName === 'downSignal') { t.down = true; t.rate = Math.max(t.rate, num(sig.getAttribute('dataRate'))); }
    }
    for (const t of Object.values(by)) if (t.up || t.down) links.push(t);
  }
  return links;
}

let failures = 0, busy = false;
async function poll() {
  if (busy || document.hidden) return;
  busy = true;
  try {
    const r = await fetch(`${FEED}?r=${Math.floor(Date.now() / 5000)}`, { signal: AbortSignal.timeout(8000), cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    state.links = parse(await r.text());
    state.ok = true; state.at = Date.now(); failures = 0;
  } catch (e) {
    // Одна неудача ещё ничего не значит; данные считаются устаревшими позже, по времени.
    if (++failures >= 3 || Date.now() - state.at > STALE) state.ok = false;
  }
  busy = false;
  emit();
}
if (typeof AbortSignal.timeout === 'function') {
  setTimeout(poll, 1200); // не мешаем первой отрисовке страницы
  setInterval(poll, EVERY);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}

// ---------- Слова ----------
const nf1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
export function rateText(bps) {
  if (!(bps > 0)) return '';
  if (bps >= 1e6) return nf1.format(bps / 1e6) + ' Мбит/с';
  if (bps >= 1e3) return nf1.format(bps / 1e3) + ' кбит/с';
  return nf0.format(bps) + ' бит/с';
}
export function lightText(sec) {
  if (!(sec > 0)) return '';
  if (sec < 10) return nf1.format(sec) + ' с';
  if (sec < 90) return Math.round(sec) + ' с';
  if (sec < 5400) return `${Math.floor(sec / 60)} мин ${String(Math.round(sec % 60)).padStart(2, '0')} с`;
  return `${Math.floor(sec / 3600)} ч ${String(Math.round((sec % 3600) / 60)).padStart(2, '0')} мин`;
}
export const otherName = (code) => OTHERS[code] || code;
/** Что сейчас делает антенна с аппаратом: «принимает данные (3 Мбит/с) и передаёт команды». */
export function linkText(l) {
  const rate = rateText(l.rate);
  const down = l.down ? 'принимает ' + (rate ? `данные (${rate})` : 'сигнал') : '';
  const up = l.up ? 'передаёт команды' : '';
  return [down, up].filter(Boolean).join(' и ');
}

// ---------- Раздел «Аппараты» ----------
// У строк аппаратов в data-dsn записаны их коды в сети NASA (поле dsn в data/spacecraft.json).
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
/** Какие аппараты из нашего списка сейчас на связи: [{ row, name, tag, links }]. */
export function ours() {
  const out = [];
  document.querySelectorAll('.fl-row[data-dsn]').forEach((row) => {
    const codes = row.dataset.dsn.split(' ');
    const links = state.ok ? state.links.filter((l) => codes.includes(l.code)) : [];
    out.push({ row, name: row.dataset.key, tag: row.closest('[data-t]')?.dataset.t || '', links });
  });
  return out;
}
/** К какому телу летит сигнал этого аппарата: moon, mars или '' (не из нашего списка). */
export function tagOf(code) {
  const row = [...document.querySelectorAll('.fl-row[data-dsn]')].find((r) => r.dataset.dsn.split(' ').includes(code));
  return row ? { tag: row.closest('[data-t]')?.dataset.t || '', name: row.dataset.key } : null;
}
function describe(links) {
  return links.map((l) => `антенна ${l.name} (${STATIONS[l.station].name}, ${STATIONS[l.station].where}) ${linkText(l)}`).join('; ');
}
function paint() {
  const box = $('dsn');
  if (!box) return;
  const list = ours(), live = list.filter((x) => x.links.length);
  // Отметки в строках аппаратов
  for (const x of list) {
    let badge = x.row.querySelector('.fl-live'), info = x.row.querySelector('.fl-link');
    if (!x.links.length) { badge?.remove(); info?.remove(); continue; }
    if (!badge) { badge = el('span', 'fl-live'); badge.appendChild(el('i')); badge.appendChild(document.createTextNode('на связи с Землёй')); x.row.querySelector('summary').appendChild(badge); }
    if (!info) { info = el('p', 'fl-link'); x.row.querySelector('summary + div').prepend(info); }
    const light = lightText(Math.max(...x.links.map((l) => l.lightSec)));
    const text = `Прямо сейчас: ${describe(x.links)}.` + (light ? ` Сигнал идёт ${light} в одну сторону.` : '');
    if (info.textContent !== text) info.textContent = text;
  }
  // Сводная карточка над списком
  box.hidden = !state.ok || !list.length;
  if (box.hidden) { const b = $('bf-live'); if (b) b.hidden = true; return; }
  const n = live.length, pl = (k, f) => f[k % 10 === 1 && k % 100 !== 11 ? 0 : k % 10 >= 2 && k % 10 <= 4 && (k % 100 < 12 || k % 100 > 14) ? 1 : 2];
  $('dsn-lede').textContent = n
    ? `Антенны NASA прямо сейчас работают с ${n} ${pl(n, ['аппаратом', 'аппаратами', 'аппаратами'])} из нашего списка.`
    : 'В эту минуту антенны NASA не работают ни с одним аппаратом из нашего списка. Так бывает: сеансы связи идут по расписанию, по несколько часов в сутки.';
  const ul = $('dsn-list');
  const key = live.map((x) => x.name + '|' + x.links.map((l) => `${l.name},${l.up},${l.down},${l.rate},${Math.round(l.lightSec)}`).join('/')).join(';');
  if (ul.dataset.key !== key) {
    ul.dataset.key = key;
    ul.textContent = '';
    for (const x of live) {
      const li = el('li'), btn = el('button', 'dsn-item');
      btn.type = 'button';
      btn.dataset.t = x.tag;
      btn.appendChild(el('b', '', x.name));
      btn.appendChild(el('span', 'dsn-where', x.tag === 'mars' ? 'Марс' : 'Луна'));
      const l = x.links[0], light = lightText(l.lightSec);
      btn.appendChild(el('span', 'dsn-what', [l.down ? '↓ ' + (rateText(l.rate) || 'сигнал') : '', l.up ? '↑ команды' : ''].filter(Boolean).join(' · ')));
      btn.appendChild(el('span', 'dsn-via', `${STATIONS[l.station].name}, ${l.name}` + (x.links.length > 1 ? ` и ещё ${x.links.length - 1}` : '') + (light ? ` · сигнал идёт ${light}` : '')));
      btn.addEventListener('click', () => { x.row.open = true; x.row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); });
      li.appendChild(btn);
      ul.appendChild(li);
    }
  }
  // Чем заняты остальные антенны: самые далёкие собеседники первыми.
  const mine = new Set(list.flatMap((x) => x.row.dataset.dsn.split(' ')));
  const rest = new Map();
  for (const l of state.links) if (!mine.has(l.code)) rest.set(otherName(l.code), Math.max(rest.get(otherName(l.code)) || 0, l.lightSec));
  const others = [...rest].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, sec], i) => name + (i === 0 && sec > 3600 ? ` (сигнал идёт ${lightText(sec)})` : ''));
  const other = $('dsn-other');
  other.hidden = !others.length;
  other.textContent = others.length ? `Другие антенны в это время заняты: ${others.join(', ')}.` : '';
  const b = $('bf-live');
  if (b) { b.hidden = !n; b.textContent = n ? `${n} на связи с Землёй` : ''; }
}
onDSN(paint);
// Список аппаратов рисуется после загрузки данных: тогда отметки нужно расставить заново.
document.addEventListener('mm:fleet', paint);
