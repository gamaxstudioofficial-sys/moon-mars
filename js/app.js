// Отрисовка данных из папки data/:
//   missions.json      — хроника (правится вручную)
//   photos.json        — подборка снимков (правится вручную)
//   watchlist.json     — пункты «За чем следить»
//   spacecraft.json    — действующие аппараты у Луны и Марса (правится вручную)
//   launches.json      — расписание запусков (генерирует scripts/update-data.mjs)
//   news.json          — новости (генерирует scripts/update-data.mjs)
//   latest-photos.json — свежие снимки (генерирует scripts/update-data.mjs)

const TAGS = { moon: 'Луна', mars: 'Марс', tech: 'Технологии' };
const STATS = [['done', 'состоялось'], ['active', 'идёт сейчас'], ['planned', 'в планах'], ['goal', 'заявленные цели']];
const DAY = 86400000;
const GALLERY_FIRST = 9; // сколько снимков показывать до кнопки «Показать все»
const NEWS_PAGE = 10;

const state = { tl: 'all', photo: 'all', photoAll: false, news: 'all', newsShown: NEWS_PAGE, launch: 'all' };
const data = { missions: null, photos: [], latest: [], news: null };

// ---------- Утилиты ----------
// Форма слова по числу: plural(3, ['день', 'дня', 'дней']) → «дня»
const plural = (n, forms) => {
  n = Math.abs(n) % 100; const d = n % 10;
  return n > 10 && n < 20 ? forms[2] : d === 1 ? forms[0] : d >= 2 && d <= 4 ? forms[1] : forms[2];
};
const $ = (id) => document.getElementById(id);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const safeUrl = (u) => (/^https:\/\//.test(String(u || '')) ? u : null);
function extLink(text, url, cls) {
  const a = el('a', cls, text), u = safeUrl(url);
  if (u) { a.href = u; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  return a;
}
function parseDate(s) {
  const d = new Date(s && s.length === 10 ? s + 'T00:00:00' : s);
  return isNaN(d) ? null : d;
}
function fmtDate(s, withYear = true) {
  const d = parseDate(s);
  if (!d) return '';
  return d.toLocaleDateString('ru-RU', withYear ? { day: 'numeric', month: 'long', year: 'numeric' } : { day: 'numeric', month: 'long' }).replace(/\s?г\.$/, '');
}
function fmtDateTime(s) {
  const d = parseDate(s);
  return d ? d.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
}
// «сегодня», «вчера» или дата
function relDate(s) {
  const d = parseDate(s);
  if (!d) return { text: '', fresh: false };
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((today - d) / DAY);
  if (days <= 0) return { text: 'сегодня', fresh: true };
  if (days === 1) return { text: 'вчера', fresh: true };
  return { text: fmtDate(s, d.getFullYear() !== today.getFullYear()), fresh: false };
}
async function getJSON(path) {
  const r = await fetch(path, { cache: 'no-cache' });
  if (!r.ok) throw new Error(path + ': ' + r.status);
  return r.json();
}
function chipRow(box, options, current, onPick) {
  box.textContent = '';
  options.forEach(([value, label]) => {
    const b = el('button', 'chip', label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(value === current));
    b.onclick = () => onPick(value);
    box.appendChild(b);
  });
}
const PLANETS = [['all', 'Всё'], ['moon', 'Луна'], ['mars', 'Марс']];

// ---------- Что нового с прошлого визита ----------
// В браузере посетителя (localStorage) хранится «слепок» того, что было на сайте в его прошлый визит:
// короткие отпечатки новостей, запусков, событий хроники и аппаратов. Сравнивая с ним, сайт помечает
// новое и изменившееся. Слепок прошлого визита на время открытой вкладки лежит в sessionStorage,
// поэтому пометки не пропадают при перезагрузке страницы. На сервер ничего не отправляется.
const SEEN_KEY = 'moonmars-seen';
const hash = (str) => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0; return h.toString(36); };
const sig = (...parts) => hash(parts.map((x) => x ?? '').join('|'));
const seen = { base: null, cur: {}, off: false, startedAt: Date.now() };
try {
  const inSession = sessionStorage.getItem(SEEN_KEY);
  if (inSession !== null) seen.base = JSON.parse(inSession);
  else {
    const prev = localStorage.getItem(SEEN_KEY);
    sessionStorage.setItem(SEEN_KEY, prev || 'null'); // 'null' означает первый визит: сравнивать не с чем
    seen.base = prev ? JSON.parse(prev) : null;
  }
} catch { seen.off = true; } // хранилище недоступно (например, приватный режим): работаем без пометок

// Запомнить нынешнее состояние раздела для следующего визита.
function remember(kind, value) {
  seen.cur[kind] = value;
  if (seen.off) return;
  try {
    const stored = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {};
    localStorage.setItem(SEEN_KEY, JSON.stringify({ ...stored, ...seen.cur, at: seen.startedAt }));
  } catch { /* место закончилось или хранилище выключено */ }
}
// 'new' — записи не было, 'changed' — была, но изменилась, null — всё как раньше (или сравнивать не с чем).
function changeOf(kind, key, signature) {
  const b = seen.base?.[kind];
  if (!b) return null;
  if (Array.isArray(b)) return b.includes(hash(key)) ? null : 'new';
  const k = hash(key);
  return !(k in b) ? 'new' : signature && b[k] !== signature ? 'changed' : null;
}
const newsState = (x) => changeOf('news', x.url);
const launchState = (x) => changeOf('launches', x.id, sig(x.net, x.precision, x.status));
const missionState = (m) => changeOf('missions', m.title, sig(m.when, m.status, m.state, m.text));
const craftState = (x) => changeOf('fleet', x.name, sig(x.where, x.status, x.statusText, x.text));
const newBadge = (text) => el('span', 'newb', text);

// Плашка наверху: сколько всего нового, и точки у разделов в навигации.
function whatsNew() {
  const box = $('whatsnew');
  if (!box) return;
  const counts = [
    ['news', (data.news?.items || []).filter(newsState).length, ['новость', 'новости', 'новостей'], ''],
    ['launches', (launches?.items || []).filter(launchState).length, ['изменение', 'изменения', 'изменений'], ' в запусках'],
    ['timeline', (data.missions?.items || []).filter(missionState).length, ['изменение', 'изменения', 'изменений'], ' в хронике'],
    ['fleet', (fleetData?.items || []).filter(craftState).length, ['изменение', 'изменения', 'изменений'], ' у аппаратов'],
  ];
  const links = $('wn-links');
  links.textContent = '';
  counts.forEach(([id, n, forms, tail]) => {
    document.querySelector(`#nav a[href="#${id}"]`)?.classList.toggle('has-new', n > 0);
    if (!n) return;
    const a = el('a', 'wn-link', `${n} ${plural(n, forms)}${tail}`);
    a.href = '#' + id;
    links.appendChild(a);
  });
  const total = counts.reduce((sum, c) => sum + c[1], 0);
  box.hidden = !total;
  if (total && seen.base?.at) $('wn-text').textContent = `С вашего прошлого визита (${fmtDate(new Date(seen.base.at).toISOString(), false)}):`;
}
// «Отметить прочитанным»: считаем нынешнее состояние уже виденным.
function markAllSeen() {
  seen.base = { ...(seen.base || {}), ...seen.cur, at: seen.startedAt };
  try { sessionStorage.setItem(SEEN_KEY, JSON.stringify(seen.base)); } catch { /* не страшно */ }
  renderTimeline(); renderNews(); renderLaunches();
  if (fleetData) renderFleet(fleetData);
  whatsNew();
}
$('wn-ok')?.addEventListener('click', markAllSeen);

// Кнопка, которая открывает объёмную планету на нужном месте (обрабатывает нажатие js/hero.js).
function showOnGlobe(target, label = 'Показать на шаре') {
  const b = el('button', 'linkbtn', label);
  b.type = 'button';
  b.dataset.show = target;
  return b;
}

// ---------- Хроника ----------
const tlChips = document.querySelector('[data-group="tag"]');
function nowMark() {
  const li = el('li', 'now-mark');
  li.appendChild(el('span', 'pulse'));
  li.appendChild(document.createTextNode('Сейчас · ' + fmtDate(new Date().toISOString())));
  return li;
}
function renderTimeline() {
  chipRow(tlChips, PLANETS, state.tl, (v) => { state.tl = v; renderTimeline(); });
  if (!data.missions) return;
  const tl = $('tl');
  const items = data.missions.items.filter((m) => state.tl === 'all' || m.tag === state.tl);
  tl.textContent = '';
  let marked = false;
  items.forEach((m) => {
    const future = m.state === 'planned' || m.state === 'goal';
    if (future && !marked) { tl.appendChild(nowMark()); marked = true; }
    const li = el('li');
    li.dataset.t = m.tag;
    li.dataset.s = m.state;
    const d = el('details'), s = el('summary'), body = el('div');
    s.appendChild(el('span', 'when', m.when));
    s.appendChild(el('span', 'what', m.title));
    s.appendChild(el('span', 'badge', m.status));
    const fresh = missionState(m);
    if (fresh) s.appendChild(newBadge(fresh === 'new' ? 'Новое событие' : 'Обновлено'));
    body.appendChild(el('p', '', m.text));
    const meta = el('p', 'meta');
    if (m.checked) meta.appendChild(document.createTextNode('Проверено: ' + fmtDate(m.checked) + '.'));
    (m.sources || []).forEach((src, i) => {
      meta.appendChild(document.createTextNode(i === 0 ? (m.checked ? ' Источник: ' : 'Источник: ') : ', '));
      meta.appendChild(extLink(src.title, src.url));
    });
    if (meta.childNodes.length) body.appendChild(meta);
    if (m.globe) body.appendChild(showOnGlobe(m.globe));
    d.appendChild(s); d.appendChild(body); li.appendChild(d);
    tl.appendChild(li);
  });
  if (!marked) tl.appendChild(nowMark());

  // Сводка сбоку
  const stats = $('tlstats');
  stats.textContent = '';
  STATS.forEach(([key, label]) => {
    const li = el('li');
    li.appendChild(el('b', '', String(items.filter((m) => m.state === key).length)));
    li.appendChild(document.createTextNode(label));
    stats.appendChild(li);
  });
  const next = items.find((m) => m.state === 'planned');
  const box = $('tlnext');
  box.textContent = '';
  if (next) {
    box.appendChild(document.createTextNode('Дальше по плану'));
    box.appendChild(el('b', '', next.title));
    box.appendChild(document.createTextNode(next.when));
  }
}

// ---------- Галерея ----------
const lb = $('lb'), lbi = $('lbi'), lbc = $('lbc');
let lbList = [], lbIndex = 0;

// Порядок: первым идёт крупный снимок из подборки, за ним свежие кадры, потом остальная подборка.
function galleryList() {
  const f = state.photo;
  const match = (p) => f === 'all' || p.tag === f;
  if (f === 'new') return data.latest.map((p) => ({ ...p, isNew: true }));
  const curated = data.photos.filter(match);
  let latest = data.latest.filter(match).map((p) => ({ ...p, isNew: true }));
  if (f === 'all') latest = latest.slice(0, 4);
  return [...curated.slice(0, 1), ...latest, ...curated.slice(1)];
}
function showPhoto(i) {
  if (!lbList.length) return;
  lbIndex = (i + lbList.length) % lbList.length;
  const p = lbList[lbIndex];
  lbi.src = p.image; lbi.alt = p.title; lbc.textContent = '';
  lbc.appendChild(el('span', 'count dim', `${lbIndex + 1} из ${lbList.length}`));
  lbc.appendChild(el('b', '', p.title));
  if (p.text) lbc.appendChild(el('p', '', p.text));
  const meta = [p.credit, fmtDate(p.date)].filter(Boolean).join(', ');
  if (meta) lbc.appendChild(el('p', '', 'Источник: ' + meta));
  if (safeUrl(p.page)) { const q = el('p'); q.appendChild(extLink('Открыть страницу снимка', p.page)); lbc.appendChild(q); }
  // Соседний снимок подгружаем заранее, чтобы листание было мгновенным.
  const next = lbList[(lbIndex + 1) % lbList.length];
  if (next && next !== p) new Image().src = next.image;
}
function openPhoto(i) {
  showPhoto(i);
  if (typeof lb.showModal === 'function') { if (!lb.open) lb.showModal(); }
  else window.open(lbList[lbIndex].page || lbList[lbIndex].image, '_blank', 'noopener');
}
lb.querySelector('.lbx').onclick = () => lb.close();
lb.querySelector('.prev').onclick = () => showPhoto(lbIndex - 1);
lb.querySelector('.next').onclick = () => showPhoto(lbIndex + 1);
lb.addEventListener('click', (e) => { if (e.target === lb) lb.close(); });
lb.addEventListener('close', () => lbi.removeAttribute('src'));
lb.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') showPhoto(lbIndex - 1);
  if (e.key === 'ArrowRight') showPhoto(lbIndex + 1);
});
let touchX = null;
lb.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
lb.addEventListener('touchend', (e) => {
  if (touchX == null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  if (Math.abs(dx) > 50) showPhoto(lbIndex + (dx < 0 ? 1 : -1));
  touchX = null;
}, { passive: true });

function photoTile(p, index, lead) {
  const b = el('button', 'ph' + (lead ? ' lead' : ''));
  b.type = 'button';
  b.dataset.t = p.tag;
  const im = new Image();
  const thumb = lead ? p.image : p.thumb || p.image;
  let retry = thumb !== p.image;
  im.alt = p.title; im.loading = 'lazy'; im.decoding = 'async'; im.referrerPolicy = 'no-referrer';
  im.onload = () => { im.classList.add('ok'); b.classList.add('loaded'); };
  im.onerror = () => { if (retry) { retry = false; im.src = p.image; } else b.classList.add('noimg'); };
  im.src = thumb;
  b.appendChild(im);
  b.appendChild(el('span', 'dot'));
  if (p.isNew) b.appendChild(el('span', 'new', 'Свежий' + (p.date ? ' · ' + fmtDate(p.date, false) : '')));
  const c = el('span', 'cap', p.title);
  if (lead && p.text) c.appendChild(el('small', '', p.text));
  b.appendChild(c);
  b.onclick = () => openPhoto(index);
  return b;
}
function renderGallery() {
  const opts = [['all', 'Все'], ['moon', 'Луна'], ['mars', 'Марс']];
  if (data.latest.length) opts.push(['new', 'Свежие']);
  chipRow($('pchips'), opts, state.photo, (v) => { state.photo = v; state.photoAll = false; renderGallery(); });
  const gal = $('gal'), more = $('galmore');
  gal.textContent = ''; more.textContent = '';
  lbList = galleryList();
  const shown = state.photoAll ? lbList : lbList.slice(0, GALLERY_FIRST);
  shown.forEach((p, i) => gal.appendChild(photoTile(p, i, i === 0 && lbList.length > 4)));
  if (!lbList.length) gal.appendChild(el('div', 'empty', 'Снимков пока нет.'));
  if (lbList.length > shown.length) {
    const b = el('button', 'btn sm ghost', `Показать все снимки (${lbList.length})`);
    b.type = 'button';
    b.onclick = () => { state.photoAll = true; renderGallery(); };
    more.appendChild(b);
  }
}

// ---------- Новости ----------
function renderNews() {
  const box = $('feed');
  if (!data.news) return;
  const items = data.news.items || [];
  const sources = [...new Set(items.map((x) => x.source).filter(Boolean))];
  chipRow($('nchips'), [['all', 'Все'], ['moon', 'Луна'], ['mars', 'Марс'], ...sources.map((s) => [s, s])], state.news,
    (v) => { state.news = v; state.newsShown = NEWS_PAGE; renderNews(); });
  const f = state.news;
  const list = items.filter((x) => f === 'all' || x.tag === f || x.source === f);
  box.textContent = '';
  if (!list.length) {
    box.appendChild(el('div', 'empty', items.length ? 'По этому фильтру пока ничего нет.' : 'Лента пуста. Запустите «npm run update», чтобы собрать свежие новости.'));
  }
  list.slice(0, state.newsShown).forEach((x) => {
    const it = el('article', 'item');
    it.dataset.url = x.url || '';
    it.dataset.t = x.tag || '';
    const meta = el('div', 'imeta'), when = relDate(x.date);
    meta.appendChild(el('span', 'src', x.source || ''));
    if (when.text) {
      const w = el('span', when.fresh ? 'fresh' : '');
      if (when.fresh) w.appendChild(el('span', 'pulse'));
      w.appendChild(document.createTextNode(when.text));
      meta.appendChild(w);
    }
    if (TAGS[x.tag]) meta.appendChild(el('span', '', TAGS[x.tag]));
    if (newsState(x)) meta.appendChild(newBadge('Новое'));
    it.appendChild(meta);
    it.appendChild(extLink(x.title || 'Без названия', x.url));
    if (x.summary) it.appendChild(el('p', '', x.summary));
    box.appendChild(it);
  });
  if (list.length > state.newsShown) {
    const row = el('div', 'more-row');
    const b = el('button', 'btn sm ghost', `Показать ещё (${list.length - state.newsShown})`);
    b.type = 'button';
    b.onclick = () => { state.newsShown += NEWS_PAGE; renderNews(); };
    row.appendChild(b);
    box.appendChild(row);
  }
  if (data.news.updated) $('fnote').textContent = `Лента обновлена ${fmtDateTime(data.news.updated)}. Заголовки на языке оригинала, ссылки ведут на первоисточники.`;
}

// ---------- Аппараты на Луне и Марсе ----------
// Сколько времени прошло между датами: «25 лет 1 мес.», «7 мес.», «51 день».
function span(from, to) {
  const a = parseDate(from), b = to ? parseDate(to) : new Date();
  if (!a || !b) return '';
  const months = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() - (b.getDate() < a.getDate() ? 1 : 0);
  if (months < 2) { const days = Math.max(0, Math.round((b - a) / DAY)); return `${days} ${plural(days, ['день', 'дня', 'дней'])}`; }
  const y = Math.floor(months / 12), m = months % 12;
  return [y ? `${y} ${plural(y, ['год', 'года', 'лет'])}` : '', m ? `${m} мес.` : ''].filter(Boolean).join(' ');
}
const FLEET_GROUPS = [['surface', 'На поверхности'], ['orbit', 'На орбите'], ['transit', 'В пути'], ['ended', 'Недавно завершили работу']];
const FLEET_PLANETS = [['moon', 'Луна'], ['mars', 'Марс']];
const craftCount = (list) => list.reduce((n, x) => n + (x.count || 1), 0);
const working = (x) => x.status !== 'unclear';

// Схема: точки-аппараты кружат вокруг диска планеты. Украшение, не в масштабе.
function orbitScheme(dots) {
  const sys = el('div', 'sys');
  sys.setAttribute('aria-hidden', 'true');
  const radii = dots <= 3 ? [0.75] : dots <= 7 ? [0.6, 0.9] : [0.55, 0.75, 0.95]; // доля от половины ширины
  const perRing = radii.map((_, j) => Math.floor(dots / radii.length) + (j < dots % radii.length ? 1 : 0));
  radii.forEach((f, j) => {
    const ring = el('span', 'ring' + (j % 2 ? ' rev' : ''));
    ring.style.setProperty('--i', (1 - f) * 50 + '%');
    ring.style.setProperty('--T', 16 + j * 11 + 's');
    for (let k = 0; k < perRing[j]; k++) {
      const dot = el('i');
      dot.style.setProperty('--a', (360 / perRing[j]) * k + j * 40 + 'deg');
      ring.appendChild(dot);
    }
    sys.appendChild(ring);
  });
  sys.appendChild(el('span', 'sys-disc'));
  return sys;
}
function craftRow(x) {
  const d = el('details', 'fl-row'), s = el('summary'), body = el('div');
  d.dataset.key = x.name;
  d.dataset.st = x.where === 'ended' ? 'ended' : x.status || 'ok';
  if (x.dsn?.length && x.where !== 'ended') d.dataset.dsn = x.dsn.join(' '); // коды в сети связи NASA: по ним js/dsn.js отмечает, кто на связи
  s.appendChild(el('span', 'fl-name', x.name));
  const time = span(x.since, x.where === 'ended' ? x.until : null);
  const verb = x.where === 'transit' ? 'в пути'
    : x.where === 'ended' ? 'проработал'
    : x.status === 'unclear' ? 'на месте'              // не утверждаем, что аппарат работает
    : (x.count || 1) > 1 ? 'работают' : 'работает';
  s.appendChild(el('span', 'fl-dur', `${verb} ${time}`));
  s.appendChild(el('span', 'fl-sub', [x.kind, [x.org, x.country].filter(Boolean).join(', ')].filter(Boolean).join(' · ')));
  if (x.statusText) s.appendChild(el('span', 'badge', x.statusText));
  const fresh = craftState(x);
  if (fresh) s.appendChild(newBadge(fresh === 'new' ? 'Новый в списке' : 'Обновлено'));
  body.appendChild(el('p', '', x.text));
  const meta = el('p', 'meta');
  let when;
  if (x.where === 'transit') when = `Запуск ${fmtDate(x.since)} · прибытие: ${x.arrival || 'дата не названа'}.`;
  else if (x.where === 'ended') when = `Работал с ${fmtDate(x.since)} по ${fmtDate(x.until)}.`;
  else when = `${x.where === 'surface' ? 'На поверхности' : 'На орбите'} с ${fmtDate(x.since)}${x.place ? ' · ' + x.place : ''}.`;
  meta.appendChild(document.createTextNode(when + ' '));
  if (x.link) meta.appendChild(extLink(x.link.title, x.link.url));
  body.appendChild(meta);
  if (x.globe) body.appendChild(showOnGlobe(x.globe));
  d.appendChild(s); d.appendChild(body);
  return d;
}
function renderFleet(fleet) {
  const box = $('fleet-box');
  box.textContent = '';
  const totals = {};
  FLEET_PLANETS.forEach(([tag, title]) => {
    const items = fleet.items.filter((x) => x.tag === tag);
    const by = (where) => items.filter((x) => x.where === where);
    const card = el('article', 'card fl-card');
    card.dataset.t = tag;

    const head = el('div', 'fl-head'), info = el('div'), stats = el('ul', 'fl-stats');
    head.appendChild(orbitScheme(craftCount(by('orbit'))));
    info.appendChild(el('h3', '', title));
    const counts = { surface: craftCount(by('surface').filter(working)), orbit: craftCount(by('orbit').filter(working)), transit: craftCount(by('transit')) };
    totals[tag] = counts;
    [['surface', 'на поверхности'], ['orbit', 'на орбите'], ['transit', 'в пути']].forEach(([key, label]) => {
      if (!counts[key] && key === 'transit') return;
      const li = el('li');
      li.appendChild(el('b', '', String(counts[key])));
      li.appendChild(document.createTextNode(label));
      stats.appendChild(li);
    });
    info.appendChild(stats);
    head.appendChild(info);
    card.appendChild(head);
    if (fleet.notes?.[tag]) card.appendChild(el('p', 'fl-about', fleet.notes[tag]));

    FLEET_GROUPS.forEach(([where, label]) => {
      const list = by(where);
      if (!list.length) return;
      const group = el('div', 'fl-group'), rows = el('div', 'fl-list');
      group.appendChild(el('h4', '', where === 'transit' ? `В пути к ${tag === 'mars' ? 'Марсу' : 'Луне'}` : label));
      list.forEach((x) => rows.appendChild(craftRow(x)));
      group.appendChild(rows);
      card.appendChild(group);
    });
    box.appendChild(card);
  });

  // Сводка в подзаголовке
  const n = (c) => c.surface + c.orbit;
  const craft = (k) => `${k} ${plural(k, ['действующий аппарат', 'действующих аппарата', 'действующих аппаратов'])}`;
  const flying = totals.mars.transit + totals.moon.transit;
  $('fleet-lede').textContent = `Людей на Луне и Марсе пока нет, но работа идёт: у Луны сейчас ${craft(n(totals.moon))}, у Марса ${n(totals.mars)}`
    + (flying ? `, ещё ${flying} в пути.` : '.') + ' Нажмите на аппарат, чтобы узнать, чем он занят.';
  const note = $('fleet-note');
  note.textContent = `Список проверен ${fmtDate(fleet.updated)}. Точки на схемах показывают число аппаратов на орбите, а не их настоящее положение. Источники: `;
  (fleet.sources || []).forEach((src, i) => {
    if (i) note.appendChild(document.createTextNode(', '));
    note.appendChild(extLink(src.title, src.url));
  });
  note.appendChild(document.createTextNode('.'));
  document.dispatchEvent(new CustomEvent('mm:fleet')); // список готов: можно расставлять отметки «на связи»
}

// ---------- Ближайшие запуски ----------
const LAUNCH_FIRST = 7;
const LAUNCH_STATUS = { Go: 'Дата подтверждена', TBC: 'Предварительная дата', TBD: 'Дата уточняется', Hold: 'Отложен' };
const ROMAN = ['I', 'II', 'III', 'IV'];
// Космодром из расписания → место на объёмной Земле (названия как в data/places.json).
const PADS = [[/Kennedy|Cape Canaveral/i, 'Мыс Канаверал'], [/Starbase/i, 'Starbase'], [/Wenchang/i, 'Вэньчан'], [/Tanegashima/i, 'Танэгасима'], [/Baikonur/i, 'Байконур']];
const padPlace = (place) => PADS.find(([re]) => re.test(place || ''))?.[1];
const utcDate = (ms, opts) => new Date(ms).toLocaleDateString('ru-RU', { timeZone: 'UTC', ...opts }).replace(/\s?г\.$/, '');
// У большинства запусков нет точного времени: известен только месяц, квартал или год.
// Функция возвращает начало и конец такого периода и подпись к нему.
function launchWindow(x) {
  const net = new Date(x.net), y = net.getUTCFullYear(), m = net.getUTCMonth(), p = x.precision || '';
  let q;
  if (/^(Second|Minute|Hour)$/.test(p)) {
    return { exact: true, start: +net, end: +net, label: net.toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(' г.', '') + ' по вашему времени' };
  }
  if (/^(Day|Morning|Afternoon|Evening|Night)$/.test(p)) {
    const start = Date.UTC(y, m, net.getUTCDate());
    return { start, end: start + DAY, label: utcDate(start, { day: 'numeric', month: 'long', year: 'numeric' }) };
  }
  if (p === 'Week') return { start: +net - 7 * DAY, end: +net, label: 'около ' + utcDate(+net, { day: 'numeric', month: 'long', year: 'numeric' }) };
  if (p === 'Month') return { start: Date.UTC(y, m), end: Date.UTC(y, m + 1), label: utcDate(+net, { month: 'long', year: 'numeric' }) };
  if ((q = p.match(/^Quarter (\d)/))) return { start: Date.UTC(y, (q[1] - 1) * 3), end: Date.UTC(y, q[1] * 3), label: `${ROMAN[q[1] - 1]} квартал ${y}` };
  if ((q = p.match(/^Year Half (\d)/))) return { start: Date.UTC(y, (q[1] - 1) * 6), end: Date.UTC(y, q[1] * 6), label: `${q[1] === '1' ? 'первая' : 'вторая'} половина ${y}` };
  return { start: Date.UTC(y, 0), end: Date.UTC(y + 1, 0), label: `${y} год` };
}
function launchIn(w, now) {
  if (w.exact && now >= w.start) return 'старт уже был';
  if (now >= w.start) return 'окно запуска уже открыто';
  const days = Math.ceil((w.start - now) / DAY);
  const lead = w.exact ? 'через' : 'не раньше чем через';
  return days < 60 ? `${lead} ${days} ${plural(days, ['день', 'дня', 'дней'])}` : `${lead} ${Math.round(days / 30.4)} мес.`;
}
let launches = null, launchShown = LAUNCH_FIRST, tickTarget = null;
function tickLaunch() {
  const box = document.querySelector('.tick-n');
  if (!box || tickTarget == null) return;
  let s = Math.max(0, Math.floor((tickTarget - Date.now()) / 1000));
  const parts = [Math.floor(s / 86400), Math.floor((s % 86400) / 3600), Math.floor((s % 3600) / 60), s % 60];
  box.querySelectorAll('b').forEach((b, i) => {
    const text = i ? String(parts[i]).padStart(2, '0') : String(parts[i]);
    if (b.textContent !== text) b.textContent = text;
  });
}
function renderLaunches() {
  if (!launches) return;
  const box = $('ln-box'), now = Date.now();
  const all = (launches.items || [])
    .map((x) => ({ ...x, w: launchWindow(x) }))
    .filter((x) => x.w.end > now - DAY)
    .sort((a, b) => a.w.end - b.w.end || (a.w.end - a.w.start) - (b.w.end - b.w.start)); // по концу окна; при равенстве вперёд идёт более точная дата
  const tags = [...new Set(all.map((x) => x.tag))];
  chipRow($('lchips'), [['all', 'Все'], ...['moon', 'mars', 'tech'].filter((t) => tags.includes(t)).map((t) => [t, TAGS[t]])], state.launch,
    (v) => { state.launch = v; launchShown = LAUNCH_FIRST; renderLaunches(); });
  const list = all.filter((x) => state.launch === 'all' || x.tag === state.launch);
  box.textContent = '';
  tickTarget = null;
  if (!list.length) box.appendChild(el('div', 'empty', all.length ? 'По этому фильтру пока ничего нет.' : 'Расписание пусто. Запустите «npm run update».'));

  list.slice(0, launchShown).forEach((x, i) => {
    const card = el('article', 'ln' + (i === 0 ? ' next' : ''));
    card.dataset.id = x.id || '';
    card.dataset.t = x.tag;
    const info = i === 0 ? el('div', 'ln-info') : card;
    info.appendChild(el('span', 'ln-when', (i === 0 ? 'Ближайший · ' : '') + x.w.label));
    const name = safeUrl(x.url) ? extLink(x.name, x.url, 'ln-name') : el('span', 'ln-name', x.name);
    info.appendChild(name);
    info.appendChild(el('span', 'ln-sub', [x.rocket, x.provider, i === 0 ? x.place : ''].filter(Boolean).join(' · ')));
    if (i === 0 && x.desc) { const d = el('p', 'ln-desc', x.desc); d.lang = 'en'; info.appendChild(d); }
    const badge = el('span', 'badge' + (x.status === 'Go' ? ' go' : ''), LAUNCH_STATUS[x.status] || 'Дата уточняется');
    info.appendChild(badge);
    const pad = padPlace(x.place);
    const fresh = launchState(x);
    if (fresh) info.appendChild(newBadge(fresh === 'new' ? 'Новый в расписании' : 'Изменилось'));
    if (pad) info.appendChild(showOnGlobe('earth:' + pad, 'Космодром на шаре'));
    if (i === 0) {
      card.appendChild(info);
      // Отсчёт: до старта, до начала окна запуска или до его конца
      const tick = el('div', 'tick'), nums = el('div', 'tick-n');
      const open = now >= x.w.start && !x.w.exact;
      tickTarget = open ? x.w.end : x.w.start;
      tick.appendChild(el('span', 'tick-l', x.w.exact ? 'До старта' : open ? 'Окно запуска открыто. До его конца' : 'Не раньше чем через'));
      ['дн.', 'ч', 'мин', 'с'].forEach((unit) => { const cell = el('span'); cell.appendChild(el('b', '', '0')); cell.appendChild(document.createTextNode(unit)); nums.appendChild(cell); });
      tick.appendChild(nums);
      card.appendChild(tick);
    } else {
      info.appendChild(el('span', 'ln-in', launchIn(x.w, now)));
    }
    box.appendChild(card);
  });
  tickLaunch();
  if (list.length > launchShown) {
    const row = el('div', 'more-row');
    const b = el('button', 'btn sm ghost', `Показать ещё (${list.length - launchShown})`);
    b.type = 'button';
    b.onclick = () => { launchShown += 9; renderLaunches(); };
    row.appendChild(b);
    box.appendChild(row);
  }
  const note = $('ln-note');
  note.textContent = `Расписание обновлено ${fmtDateTime(launches.updated)}. У большинства стартов пока нет точной даты: известен только месяц, квартал или год. Источник: `;
  if (launches.source) note.appendChild(extLink(launches.source.title, launches.source.url));
  note.appendChild(document.createTextNode('.'));
}
setInterval(tickLaunch, 1000);

// ---------- Чек-лист ----------
function renderWatchlist(list) {
  const box = $('cl'), prog = $('prog'), fill = $('progfill'), KEY = 'moonmars-checks';
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
  box.textContent = '';
  const upd = () => {
    const boxes = [...box.querySelectorAll('input')], n = boxes.filter((b) => b.checked).length;
    prog.textContent = `Отмечено: ${n} из ${boxes.length}`;
    fill.style.setProperty('--w', (boxes.length ? (n / boxes.length) * 100 : 0) + '%');
  };
  list.items.forEach((w) => {
    const label = el('label'), cb = el('input');
    cb.type = 'checkbox';
    cb.checked = !!saved[w.key];
    cb.onchange = () => {
      saved[w.key] = cb.checked;
      try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* приватный режим */ }
      upd();
    };
    label.appendChild(cb); label.appendChild(el('span', '', w.text));
    box.appendChild(label);
  });
  upd();
}

// ---------- Подписи под планетами в шапке ----------
// «Луна» и «Марс» включают фильтр по планете, «Земля» ведёт к разделу «Прямо сейчас».
document.querySelectorAll('.cap[data-f]').forEach((cap) => {
  cap.addEventListener('click', () => {
    const f = cap.dataset.f;
    state.tl = state.photo = state.tl === f ? 'all' : f; // повторное нажатие снимает фильтр
    state.photoAll = false;
    renderTimeline(); renderGallery();
    $('timeline').scrollIntoView();
  });
});
document.querySelectorAll('.cap[data-go]').forEach((cap) => {
  cap.addEventListener('click', () => $(cap.dataset.go)?.scrollIntoView());
});

// ---------- Сводка под шапкой: самое главное одной строкой ----------
let fleetData = null, briefLaunch = null;
const put = (id, text) => { const e = $(id); if (e && e.textContent !== text) e.textContent = text; };
function shortLeft(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d} дн. ${h} ч` : `${h} ч ${String(m).padStart(2, '0')} мин`;
}
function brief() {
  if (data.missions) {
    const next = data.missions.items.find((m) => m.state === 'planned');
    if (next) { put('bf-next', next.title.split(':')[0]); put('bf-next2', next.when); }
  }
  if (launches) {
    const now = Date.now();
    const first = (launches.items || []).map((x) => ({ ...x, w: launchWindow(x) })).filter((x) => x.w.end > now)
      .sort((a, b) => a.w.end - b.w.end || (a.w.end - a.w.start) - (b.w.end - b.w.start))[0];
    briefLaunch = first || null;
    if (first) put('bf-launch', first.name);
    briefTick();
  }
  if (fleetData) {
    const live = fleetData.items.filter((x) => x.status !== 'unclear');
    const count = (tag, where) => live.filter((x) => x.tag === tag && where.includes(x.where)).reduce((n, x) => n + (x.count || 1), 0);
    const moon = count('moon', ['surface', 'orbit']), mars = count('mars', ['surface', 'orbit']), flying = count('mars', ['transit']) + count('moon', ['transit']);
    put('bf-fleet', `${moon + mars} ${plural(moon + mars, ['аппарат', 'аппарата', 'аппаратов'])}`);
    put('bf-fleet2', `${moon} у Луны, ${mars} у Марса` + (flying ? `, ещё ${flying} в пути` : ''));
  }
  if (data.news?.items?.length) {
    const n = data.news.items[0];
    put('bf-news', n.title);
    put('bf-news2', [n.source, relDate(n.date).text].filter(Boolean).join(' · '));
  }
}
function briefTick() {
  const x = briefLaunch;
  if (!x) return;
  const now = Date.now(), open = now >= x.w.start && !x.w.exact;
  put('bf-launch2', x.w.exact ? `старт через ${shortLeft(x.w.start - now)}` : open ? `${x.w.label}: окно открыто ещё ${shortLeft(x.w.end - now)}` : `${x.w.label}: не раньше чем через ${shortLeft(x.w.start - now)}`);
}
setInterval(briefTick, 30000);

// ---------- Поиск по сайту: список всего, что можно найти (окно поиска рисует js/search.js) ----------
// Каждая запись: type (подпись группы), tag (цвет), title, sub, text (по нему тоже ищем), go (перейти к записи).
function focusOn(node, details) {
  if (!node) return;
  if (details) details.open = true;
  node.scrollIntoView({ block: 'center' });
  node.classList.remove('hit');
  void node.offsetWidth;            // чтобы подсветка сработала и при повторном переходе
  node.classList.add('hit');
  setTimeout(() => node.classList.remove('hit'), 2600);
}
export function searchIndex() {
  const out = [];
  document.querySelectorAll('main section[id]').forEach((sec) => {
    const h = sec.querySelector('h2');
    if (h) out.push({ type: 'Раздел', title: h.textContent, sub: sec.querySelector('.lede')?.textContent || '', boost: 1, go: () => sec.scrollIntoView() });
  });
  // Карточки с заголовками: «День и ночь на Земле», «Почувствуйте задержку», «Сколько вы весите там» и другие
  document.querySelectorAll('main .card h3').forEach((h) => {
    const card = h.closest('.card'), sec = h.closest('section');
    out.push({ type: sec?.dataset.nav || 'Раздел', tag: card.dataset.t, title: h.textContent, sub: card.querySelector('.dim')?.textContent || '', text: card.textContent.slice(0, 600), go: () => focusOn(card) });
  });
  // Раскрывающиеся карточки про лунную базу и барьеры (они написаны прямо в разметке)
  document.querySelectorAll('.tech details').forEach((d) => {
    const title = d.querySelector('.what')?.textContent || '';
    out.push({ type: d.closest('section')?.dataset.nav || 'Раздел', tag: d.classList.contains('m') ? 'mars' : 'moon', title, sub: d.querySelector('.badge')?.textContent || '', text: d.textContent, go: () => focusOn(d, d) });
  });
  (data.missions?.items || []).forEach((m, i) => out.push({
    type: 'Хроника', tag: m.tag, title: m.title, sub: `${m.when} · ${m.status}`, text: m.text,
    go: () => { state.tl = 'all'; renderTimeline(); const li = $('tl').querySelectorAll('li[data-t]')[i]; focusOn(li?.querySelector('details'), li?.querySelector('details')); },
  }));
  (fleetData?.items || []).forEach((x) => out.push({
    type: 'Аппараты', tag: x.tag, title: x.name, sub: [x.kind, x.org, x.place].filter(Boolean).join(' · '), text: x.text,
    go: () => { const row = [...document.querySelectorAll('.fl-row')].find((r) => r.dataset.key === x.name); focusOn(row, row); },
  }));
  if (launches) {
    const sorted = (launches.items || []).map((x) => ({ ...x, w: launchWindow(x) })).filter((x) => x.w.end > Date.now() - DAY)
      .sort((a, b) => a.w.end - b.w.end || (a.w.end - a.w.start) - (b.w.end - b.w.start));
    sorted.forEach((x, i) => out.push({
      type: 'Запуски', tag: x.tag, title: x.name, sub: [x.w.label, x.rocket, x.provider].filter(Boolean).join(' · '), text: x.desc,
      go: () => { state.launch = 'all'; launchShown = Math.max(launchShown, i + 1); renderLaunches(); focusOn([...document.querySelectorAll('.ln')].find((c) => c.dataset.id === x.id)); },
    }));
  }
  (data.news?.items || []).forEach((x, i) => out.push({
    type: 'Новости', tag: x.tag, title: x.title, sub: [x.source, relDate(x.date).text].filter(Boolean).join(' · '), text: x.summary,
    go: () => { state.news = 'all'; state.newsShown = Math.max(state.newsShown, i + 1); renderNews(); focusOn([...document.querySelectorAll('#feed .item')].find((n) => n.dataset.url === x.url)); },
  }));
  [...data.photos, ...data.latest].forEach((p) => out.push({
    type: 'Фото', tag: p.tag, title: p.title, sub: p.credit || '', text: p.text,
    go: () => {
      state.photo = 'all'; state.photoAll = true; renderGallery();
      const i = lbList.findIndex((q) => q.title === p.title && q.image === p.image);
      $('photos').scrollIntoView();
      if (i >= 0) openPhoto(i);
    },
  }));
  return out;
}

// ---------- Отметки «когда обновлено» ----------
function stamps() {
  const parts = [];
  if (data.missions?.updated) parts.push('Хроника проверена ' + fmtDate(data.missions.updated));
  if (data.news?.updated) parts.push('новости обновлены ' + fmtDateTime(data.news.updated));
  const text = parts.join(' · ');
  if (text) { $('hmeta').textContent = text; $('foot-upd').textContent = text + '.'; }
}

// ---------- Загрузка данных ----------
function fail(boxId, what) {
  const box = $(boxId);
  box.textContent = '';
  const msg = location.protocol === 'file:'
    ? `Не удалось загрузить ${what}: страницу открыли как файл. Запустите «npm start» и откройте http://localhost:8080.`
    : `Не удалось загрузить ${what}.`;
  box.appendChild(el(boxId === 'tl' ? 'li' : 'div', 'empty', msg));
}

renderTimeline();
getJSON('data/missions.json').then((m) => {
  data.missions = m; renderTimeline(); stamps(); brief();
  remember('missions', Object.fromEntries(m.items.map((x) => [hash(x.title), sig(x.when, x.status, x.state, x.text)]))); whatsNew();
}).catch(() => fail('tl', 'хронику'));

Promise.all([
  getJSON('data/photos.json'),
  getJSON('data/latest-photos.json').catch(() => ({ items: [] })),
]).then(([curated, latest]) => {
  data.photos = curated.items || [];
  data.latest = latest.items || [];
  renderGallery();
}).catch(() => fail('gal', 'фото'));

getJSON('data/news.json').then((n) => {
  data.news = n; renderNews(); stamps(); brief();
  remember('news', (n.items || []).map((x) => hash(x.url))); whatsNew();
}).catch(() => fail('feed', 'новости'));
getJSON('data/watchlist.json').then(renderWatchlist).catch(() => fail('cl', 'список'));
getJSON('data/spacecraft.json').then((f) => {
  fleetData = f; renderFleet(f); brief();
  remember('fleet', Object.fromEntries(f.items.map((x) => [hash(x.name), sig(x.where, x.status, x.statusText, x.text)]))); whatsNew();
}).catch(() => fail('fleet-box', 'список аппаратов'));
getJSON('data/launches.json').then((l) => {
  launches = l; renderLaunches(); brief();
  remember('launches', Object.fromEntries((l.items || []).map((x) => [hash(x.id), sig(x.net, x.precision, x.status)]))); whatsNew();
}).catch(() => fail('ln-box', 'расписание запусков'));
