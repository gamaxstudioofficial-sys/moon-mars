#!/usr/bin/env node
// Обновляет data/news.json и data/latest-photos.json из открытых источников.
// Зависимостей нет: нужен только Node.js 18+ (встроенный fetch).
// Запуск: npm run update   (или node scripts/update-data.mjs)
// Обновляет также data/launches.json (расписание запусков к Луне и Марсу), data/iss.json (орбита МКС)
// и data/routes.json (маршруты марсоходов).
//
// Если источник не отвечает, скрипт пишет предупреждение и идёт дальше.
// Старые новости не теряются: свежие сливаются с уже сохранёнными за последние NEWS_DAYS дней.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const UA = 'Mozilla/5.0 (compatible; moon-mars-site/1.0; static site updater)';
const NEWS_DAYS = 60;
const NEWS_MAX = 150;
const PHOTOS_MAX = 12;

// ---------- Источники новостей (RSS) ----------
const FEEDS = [
  { source: 'NASA', url: 'https://www.nasa.gov/feed/' },
  { source: 'NASA', url: 'https://www.nasa.gov/news-release/feed/' },
  { source: 'ESA', url: 'https://www.esa.int/rssfeed/TopNews' },
  { source: 'SpaceNews', url: 'https://spacenews.com/feed/' },
  { source: 'Spaceflight Now', url: 'https://spaceflightnow.com/feed/' },
  { source: 'Space.com', url: 'https://www.space.com/feeds/all' },
  { source: 'The Planetary Society', url: 'https://www.planetary.org/rss/articles' },
];

// Ключевые слова для тегов. Проверяются в заголовке и кратком описании.
const RULES = {
  moon: /\b(moon|moons'?|lunar|artemis|cislunar|chang'?e|moon base|blue moon|clps|south pole[- ]aitken|selene|chandrayaan|luna-?\d+)\b/i,
  mars: /\b(mars|martian|red planet|perseverance rover|curiosity rover|perseverance|jezero|gale crater|tianwen|exomars|rosalind franklin|mars sample return|phobos|deimos|escapade)\b/i,
  tech: /\b(starship|propellant transfer|refuel(?:ing)?|orbital depot|human landing system|hls|spacesuits?|axemu|xemu|space radiation|nuclear (?:propulsion|reactor|power)|fission surface power|sr-1|skyfall)\b/i,
};
// Наблюдения неба и реклама телескопов к теме сайта не относятся.
const NEWS_EXCLUDE = /\b(full moon|new moon|supermoon|blood moon|harvest moon|beaver moon|cold moon|wolf moon|moon phases?|skywatch\w*|night sky|see the moon|telescopes?|binoculars?|celestron|deals?|black friday|cyber monday|on this day in space|horoscope|crescent moon|gibbous|cosmic triangle|conjunction|mini-moon|minimoon|temporary moon|quasi-moon|quasi-satellite)\b/i;
// Спутники Марса (Фобос, Деймос) относим к Марсу, а не к Луне.
const MARS_MOON = /\b((?:mars|martian)(?:'s)? moons?|moons? of mars|phobos|deimos)\b/i;

// ---------- Утилиты ----------
async function get(url, type = 'text', tries = 2) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, {
        headers: { 'user-agent': UA, accept: type === 'json' ? 'application/json' : '*/*' },
        signal: AbortSignal.timeout(45000),
        redirect: 'follow',
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return type === 'json' ? await r.json() : await r.text();
    } catch (e) {
      if (i >= tries) throw new Error(e.name === 'TimeoutError' ? 'нет ответа за 45 с' : e.message);
    }
  }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
function text(s) {
  if (!s) return '';
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = decode(s);              // в RSS HTML часто экранирован: сначала раскодируем…
  s = s.replace(/<[^>]+>/g, ' '); // …потом убираем теги
  return decode(s).replace(/\s+/g, ' ').trim();
}
function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
}
// У NASA описание часто начинается со служебных слов: «Description …», «Written by … Date: …».
function tidy(s) {
  return s
    .replace(/^Description\s+/i, '')
    .replace(/^Written by\s.{0,160}?\bDate:\s*[A-Z][a-z]+\.?\s+\d{1,2},\s+\d{4}\s*/, '')
    .trim();
}
function clip(s, n = 240) {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  return cut.slice(0, cut.lastIndexOf(' ') > n * 0.6 ? cut.lastIndexOf(' ') : n).replace(/[\s,.;:–—-]+$/, '') + '…';
}
function isoDate(s) {
  const d = new Date(s);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}
function cleanUrl(u) {
  try {
    const url = new URL(u.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.protocol = 'https:';
    [...url.searchParams.keys()].forEach((k) => { if (/^utm_|^(ref|src)$/i.test(k)) url.searchParams.delete(k); });
    url.hash = '';
    return url.toString();
  } catch { return null; }
}
// Сколько раз правило встречается в тексте.
function hits(re, s) {
  return (s.match(new RegExp(re.source, 'gi')) || []).length;
}
// Тема определяется по заголовку. Если в заголовке ничего нет, в описании
// должно быть минимум два упоминания: так отсекаются статьи, где Луна или Марс
// упомянуты вскользь («как и на Луне…»).
function classify(title, summary) {
  const t = MARS_MOON.test(title) ? title.replace(MARS_MOON, 'mars') : title;
  const s = MARS_MOON.test(summary) ? summary.replace(MARS_MOON, 'mars') : summary;
  const score = (re) => hits(re, t) * 3 + hits(re, s);
  const moon = score(RULES.moon), mars = score(RULES.mars), tech = score(RULES.tech);
  const best = Math.max(moon, mars);
  if (best >= 2) return mars > moon ? 'mars' : 'moon';
  // «Технологии» берём, только если они в заголовке (Starship, скафандры и т. п.).
  return hits(RULES.tech, t) ? 'tech' : null;
}
async function readJSON(file, fallback) {
  try { return JSON.parse(await readFile(path.join(DATA, file), 'utf8')); } catch { return fallback; }
}
async function writeJSON(file, obj) {
  await mkdir(DATA, { recursive: true });
  await writeFile(path.join(DATA, file), JSON.stringify(obj, null, 2) + '\n');
}

// ---------- Новости ----------
function parseFeed(xml, source) {
  const out = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks) {
    const title = text(tag(b, 'title'));
    let link = text(tag(b, 'link'));
    if (!link) { const m = b.match(/<link[^>]*href="([^"]+)"/i); if (m) link = m[1]; }
    const url = cleanUrl(link);
    const date = isoDate(text(tag(b, 'pubDate')) || text(tag(b, 'dc:date')) || text(tag(b, 'published')) || text(tag(b, 'updated')));
    let summary = text(tag(b, 'description') || tag(b, 'summary'));
    // У NASA описание иногда начинается с меню сайта: такое отбрасываем.
    if (/^(APOD|Explore|Missions|Humans in Space)\b.*\b(Search|Archive|Index)\b/.test(summary)) summary = '';
    summary = summary.replace(/\s*The post .+ appeared first on .+$/i, '').replace(/\s*\[…\]$|\s*\[\.\.\.\]$/, '…');
    if (!title || !url || !date || NEWS_EXCLUDE.test(title)) continue;
    const t = classify(title, summary);
    if (!t) continue;
    summary = tidy(summary);
    out.push({ title, url, source, date, tag: t, summary: summary ? clip(summary) : '' });
  }
  return out;
}

async function updateNews() {
  const old = await readJSON('news.json', { items: [] });
  const fresh = [];
  let ok = 0;
  for (const f of FEEDS) {
    try {
      const items = parseFeed(await get(f.url), f.source);
      fresh.push(...items);
      ok++;
      console.log(`  ✓ ${f.source.padEnd(22)} ${String(items.length).padStart(3)} подходящих  ${f.url}`);
    } catch (e) {
      console.warn(`  ✗ ${f.source.padEnd(22)} ${e.message}  ${f.url}`);
    }
  }
  if (!ok) { console.warn('Ни один источник новостей не ответил: news.json не меняю.'); return; }

  const cutoff = new Date(Date.now() - NEWS_DAYS * 864e5).toISOString().slice(0, 10);
  const seen = new Set();
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9а-яё]+/g, ' ').trim();
  const merged = [...fresh, ...(old.items || []).map((x) => ({ ...x, summary: tidy(x.summary || '') }))]
    .filter((x) => x.date >= cutoff && !NEWS_EXCLUDE.test(x.title)) // фильтр применяется и к уже сохранённым записям
    .sort((a, b) => b.date.localeCompare(a.date))
    .filter((x) => {
      const k1 = x.url, k2 = norm(x.title);
      if (seen.has(k1) || seen.has(k2)) return false;
      seen.add(k1); seen.add(k2);
      return true;
    })
    .slice(0, NEWS_MAX);

  await writeJSON('news.json', { updated: new Date().toISOString(), items: merged });
  console.log(`news.json: ${merged.length} записей (новых из лент: ${fresh.length}).`);
}

// ---------- Свежие фото ----------
// 1) NASA Image and Video Library: https://images.nasa.gov (API без ключа)
const NASA_QUERIES = [
  { tag: 'moon', q: 'moon artemis II' },
  { tag: 'moon', q: 'lunar reconnaissance orbiter' },
  { tag: 'moon', q: 'lunar surface' },
  { tag: 'mars', q: 'mars reconnaissance orbiter' },
  { tag: 'mars', q: 'mars rover' },
];
// Отсеиваем рисунки, графику и фото с мероприятий на Земле: нужны снимки самих Луны и Марса.
const NOT_PHOTO = new RegExp('\\b(' + [
  "artist'?s?", 'illustration', 'rendering', 'render', 'concept', 'graphic', 'infographic', 'logo', 'animation',
  'diagram', 'poster', 'patch', 'insignia', 'mockup', 'simulation', 'model',
  'briefing', 'conference', 'competition', 'ceremony', 'visit', 'visits', 'training', 'meeting', 'event', 'award',
  'press', 'panel', 'speaks', 'remarks', 'interview', 'exhibit', 'students', 'lunabotics', 'challenge', 'workshop',
  'test stand', 'clean room', 'cleanroom', 'assembly', 'technicians', 'engineers', 'rollout', 'launch pad',
  'headquarters', 'upgrade', 'building', 'office',
].join('|') + ')\\b', 'i');

async function nasaLibrary() {
  const year = new Date().getUTCFullYear();
  const today = new Date().toISOString().slice(0, 10); // у некоторых записей в архиве дата из будущего: такие пропускаем
  const out = [];
  for (const { tag: t, q } of NASA_QUERIES) {
    try {
      const url = `https://images-api.nasa.gov/search?media_type=image&year_start=${year - 1}&q=${encodeURIComponent(q)}`;
      const j = await get(url, 'json');
      const items = (j.collection?.items || []).map((it) => {
        const d = it.data?.[0] || {};
        const links = it.links || [];
        const pick = (re) => links.find((l) => re.test(l.href))?.href;
        const image = pick(/~large\.jpg$/) || pick(/~orig\.jpg$/) || links[0]?.href;
        const thumb = pick(/~medium\.jpg$/) || pick(/~small\.jpg$/) || links[0]?.href;
        return {
          tag: t,
          title: d.title,
          text: clip(text(d.description || ''), 200),
          image, thumb,
          page: `https://images.nasa.gov/details/${encodeURIComponent(d.nasa_id)}`,
          credit: d.secondary_creator || d.photographer || `NASA${d.center ? ' / ' + d.center : ''}`,
          date: isoDate(d.date_created),
          _desc: `${d.title} ${d.description || ''} ${(d.keywords || []).join(' ')}`,
        };
      }).filter((p) => p.title && p.image && p.date && p.date <= today
        && RULES[t].test(p.title + ' ' + p.text) // снимок должен быть про нужную планету
        && !NOT_PHOTO.test(p._desc));
      out.push(...items);
      console.log(`  ✓ NASA Images «${q}»: ${items.length} снимков`);
    } catch (e) {
      console.warn(`  ✗ NASA Images «${q}»: ${e.message}`);
    }
  }
  return out;
}

// 2) Сырые кадры Perseverance: https://mars.nasa.gov/mars2020/multimedia/raw-images/
// Один кадр на сол, чтобы не показывать почти одинаковые снимки подряд.
const CAMERAS = { MCZ_LEFT: 'Mastcam-Z', NAVCAM_LEFT: 'Navcam' };
async function perseverance() {
  try {
    const base = 'https://mars.nasa.gov/rss/api/?feed=raw_images&category=mars2020&feedtype=json&ver=1.2&num=100&page=0&order=sol+desc&search=';
    const lists = await Promise.all(Object.keys(CAMERAS).map((c) => get(base + encodeURIComponent('|' + c), 'json')));
    const all = lists.flatMap((j) => j.images || [])
      .sort((a, b) => b.sol - a.sol || (a.camera?.instrument === 'MCZ_LEFT' ? -1 : 1)); // при равном соле цветной Mastcam-Z вперёд
    const bySol = new Map();
    for (const im of all) {
      const cam = CAMERAS[im.camera?.instrument];
      if (!cam || bySol.has(im.sol) || !im.image_files?.large) continue;
      bySol.set(im.sol, {
        tag: 'mars',
        title: `Perseverance, сол ${im.sol}: ${cam}`,
        text: 'Сырой кадр с марсохода, без обработки и цветокоррекции.',
        image: im.image_files.large,
        thumb: im.image_files.medium || im.image_files.large,
        page: im.link,
        credit: im.credit || 'NASA/JPL-Caltech',
        date: isoDate(im.date_taken_utc),
      });
    }
    const items = [...bySol.values()].slice(0, 4);
    console.log(`  ✓ Perseverance: ${items.length} кадров`);
    return items;
  } catch (e) {
    console.warn(`  ✗ Perseverance: ${e.message}`);
    return null;
  }
}

async function updatePhotos() {
  const [lib, rover] = await Promise.all([nasaLibrary(), perseverance()]);
  if (!lib.length && !rover) { console.warn('Источники фото не ответили: latest-photos.json не меняю.'); return; }
  const seen = new Set();
  const lib2 = lib
    .sort((a, b) => b.date.localeCompare(a.date))
    .filter((p) => !seen.has(p.page) && seen.add(p.page))
    .map(({ _desc, ...p }) => p);
  // Берём поровну Луны и Марса из библиотеки, плюс кадры марсохода.
  const moon = lib2.filter((p) => p.tag === 'moon').slice(0, 5);
  const mars = lib2.filter((p) => p.tag === 'mars').slice(0, 3);
  const items = [...moon, ...mars, ...(rover || [])]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, PHOTOS_MAX);
  await writeJSON('latest-photos.json', { updated: new Date().toISOString(), items });
  console.log(`latest-photos.json: ${items.length} снимков.`);
}

// ---------- Ближайшие запуски ----------
// Launch Library 2 (The Space Devs): https://thespacedevs.com/llapi
// Бесплатный доступ ограничен 15 запросами в час, скрипт делает 6.
const LL2 = 'https://ll.thespacedevs.com/2.3.0/launches/upcoming/?mode=detailed&limit=40&';
const LL2_QUERIES = [
  'mission__orbit__name__icontains=lunar', 'mission__orbit__name__icontains=mars',
  'search=moon', 'search=mars', 'search=artemis', 'search=starship',
];
const LAUNCHES_MAX = 26;
const PROVIDERS = {
  'National Aeronautics and Space Administration': 'NASA',
  'China Aerospace Science and Technology Corporation': 'CASC (Китай)',
  'Indian Space Research Organization': 'ISRO (Индия)',
  'Russian Federal Space Agency (ROSCOSMOS)': 'Роскосмос',
  'Mitsubishi Heavy Industries': 'MHI (Япония)',
};
function launchTag(name, orbit) {
  if (/lunar/i.test(orbit) || /\b(artemis|blue moon|lunar|moon|chang'?e|chandrayaan|luna \d+)\b/i.test(name)) return 'moon';
  if (/mars/i.test(orbit) || /\b(mars|exomars)\b/i.test(name)) return 'mars';
  if (/starship/i.test(name) && /\b(hls|flight \d+|propellant|depot)\b/i.test(name)) return 'tech';
  return null;
}
async function updateLaunches() {
  const found = new Map();
  let ok = 0;
  for (const q of LL2_QUERIES) {
    try {
      const j = await get(LL2 + q, 'json', 1);
      ok++;
      for (const r of j.results || []) {
        const mission = r.mission || {}, orbit = mission.orbit?.name || '';
        const precision = r.net_precision?.name || '';
        const tag = launchTag(r.name || '', orbit);
        if (!tag || !r.net || !precision || precision === 'Decade') continue;
        const provider = r.launch_service_provider?.name || '';
        found.set(r.id, {
          id: r.id, tag,
          name: mission.name || (r.name || '').split('|').pop().trim(),
          rocket: r.rocket?.configuration?.full_name || (r.name || '').split('|')[0].trim(),
          provider: PROVIDERS[provider] || provider,
          place: r.pad?.location?.name || '',
          net: r.net, precision, status: r.status?.abbrev || 'TBD',
          desc: clip(text(mission.description || ''), 320),
          url: r.slug ? `https://spacelaunchnow.me/launch/${r.slug}/` : '',
        });
      }
      console.log(`  ✓ ${q}: ${(j.results || []).length} запусков`);
    } catch (e) {
      console.warn(`  ✗ ${q}: ${e.message}`);
    }
  }
  if (!ok) { console.warn('Расписание запусков не ответило: launches.json не меняю.'); return; }
  let items = [...found.values()].sort((a, b) => a.net.localeCompare(b.net));
  // Испытательных полётов Starship оставляем не больше трёх ближайших.
  let tech = 0;
  items = items.filter((x) => x.tag !== 'tech' || ++tech <= 3).slice(0, LAUNCHES_MAX);
  if (ok < LL2_QUERIES.length) {
    // Часть запросов не прошла (например, лимит): добавляем прежние записи, которых нет в свежих.
    const old = await readJSON('launches.json', { items: [] });
    const now = new Date().toISOString();
    for (const x of old.items || []) if (!found.has(x.id) && x.net > now) items.push(x);
    items = items.sort((a, b) => a.net.localeCompare(b.net)).slice(0, LAUNCHES_MAX);
  }
  await writeJSON('launches.json', {
    updated: new Date().toISOString(),
    source: { title: 'The Space Devs, Launch Library 2', url: 'https://thespacedevs.com/llapi' },
    items,
  });
  console.log(`launches.json: ${items.length} запусков.`);
}

// ---------- Орбита МКС ----------
// Элементы орбиты (TLE) публикует CelesTrak по данным космического командования США.
// По ним страница сама считает, где станция сейчас (js/iss.js). Элементы стареют за несколько дней.
async function updateISS() {
  try {
    const txt = await get('https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE');
    const lines = txt.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
    const line1 = lines.find((l) => l.startsWith('1 25544')), line2 = lines.find((l) => l.startsWith('2 25544'));
    if (!line1 || !line2 || line1.length < 68 || line2.length < 68) throw new Error('неожиданный ответ');
    await writeJSON('iss.json', {
      updated: new Date().toISOString(),
      source: { title: 'CelesTrak', url: 'https://celestrak.org/' },
      name: 'МКС', line1, line2,
    });
    console.log('iss.json: элементы орбиты обновлены.');
  } catch (e) {
    console.warn(`  ✗ CelesTrak: ${e.message}. iss.json не меняю.`);
  }
}

// ---------- Маршруты марсоходов ----------
// NASA публикует точки, где марсоходы останавливались после каждого переезда: координаты, номер сола
// (марсианских суток с посадки), пробег и высота. Из них получается маршрут для окна осмотра планет.
const ROUTES = [
  { id: 'perseverance', place: 'Perseverance', name: 'Perseverance', landed: '2021-02-18T20:44:00Z',
    url: 'https://mars.nasa.gov/mmgis-maps/M20/Layers/json/M20_waypoints.json', page: 'https://science.nasa.gov/mission/mars-2020-perseverance/location-map/' },
  { id: 'curiosity', place: 'Curiosity', name: 'Curiosity', landed: '2012-08-06T05:17:57Z',
    url: 'https://mars.nasa.gov/mmgis-maps/MSL/Layers/json/MSL_waypoints.json', page: 'https://science.nasa.gov/mission/msl-curiosity/location-map/' },
];
async function updateRoutes() {
  const old = await readJSON('routes.json', { items: [] });
  const items = [];
  for (const r of ROUTES) {
    try {
      const j = await get(r.url, 'json');
      const rows = (j.features || []).map((f) => f.properties || {})
        .filter((q) => [q.lon, q.lat, q.sol].every(Number.isFinite) && Math.abs(q.lat) <= 90)
        .sort((x, y) => x.sol - y.sol || (x.dist_total_m || 0) - (y.dist_total_m || 0));
      if (rows.length < 50) throw new Error('слишком мало точек: ' + rows.length);
      const points = [];
      let km = 0;
      for (const q of rows) {
        if (Number.isFinite(q.dist_total_m)) km = Math.max(km, q.dist_total_m / 1000); // пробег только растёт
        const pt = [+q.lon.toFixed(5), +q.lat.toFixed(5), q.sol, +km.toFixed(2), Math.round(q.elev_geoid ?? 0)];
        const last = points[points.length - 1];
        // Точки ближе трёх метров к предыдущей (марсоход стоял на месте) пропускаем.
        if (last && Math.hypot((pt[0] - last[0]) * Math.cos(pt[1] * Math.PI / 180), pt[1] - last[1]) * 59200 < 3) { last[3] = pt[3]; continue; }
        points.push(pt);
      }
      points[0][2] = 0; // первая точка — место посадки, с неё маршрут и начинается
      items.push({ id: r.id, place: r.place, name: r.name, landed: r.landed, source: { title: 'NASA/JPL-Caltech', url: r.page }, points });
      const end = points[points.length - 1];
      console.log(`  ${r.name}: ${points.length} точек, сол ${end[2]}, пройдено ${end[3]} км`);
    } catch (e) {
      console.warn(`  ✗ ${r.name}: ${e.message}. Оставляю прежний маршрут.`);
      const keep = (old.items || []).find((x) => x.id === r.id);
      if (keep) items.push(keep);
    }
  }
  if (!items.length) return;
  // Марсоходы ездят не каждый день: если точки те же, файл не трогаем, чтобы не плодить пустые коммиты.
  if (JSON.stringify(items) === JSON.stringify(old.items)) { console.log('routes.json: новых точек нет.'); return; }
  // Пишем компактно: одна точка на строку, иначе файл раздуется в несколько раз.
  const body = items.map((it) => {
    const { points, ...head } = it;
    return '    ' + JSON.stringify(head).slice(0, -1) + ',"points":[\n' + points.map((q) => '      ' + JSON.stringify(q)).join(',\n') + '\n    ]}';
  }).join(',\n');
  const note = 'Маршруты марсоходов. Точка: [долгота на восток, широта, сол, пройдено км, высота в метрах]. Обновляется скриптом scripts/update-data.mjs.';
  await mkdir(DATA, { recursive: true });
  await writeFile(path.join(DATA, 'routes.json'), `{\n  "updated": ${JSON.stringify(new Date().toISOString())},\n  "note": ${JSON.stringify(note)},\n  "items": [\n${body}\n  ]\n}\n`);
  console.log('routes.json: маршруты обновлены.');
}

// Можно обновить только часть: node scripts/update-data.mjs news | photos | launches | iss | routes
const only = process.argv.slice(2);
const want = (part) => !only.length || only.includes(part);
if (want('news')) { console.log('Новости:'); await updateNews(); }
if (want('photos')) { console.log('\nФото:'); await updatePhotos(); }
if (want('launches')) { console.log('\nЗапуски:'); await updateLaunches(); }
if (want('iss')) { console.log('\nМКС:'); await updateISS(); }
if (want('routes')) { console.log('\nМаршруты марсоходов:'); await updateRoutes(); }
