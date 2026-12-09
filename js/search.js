// Быстрый поиск по сайту: кнопка-лупа в навигации, Ctrl+K (на Mac ⌘K) или клавиша «/».
// Что именно можно найти, решает js/app.js (функция searchIndex); здесь только окно и подбор совпадений.

import { searchIndex } from './app.js';

const $ = (id) => document.getElementById(id);
const dlg = $('search'), input = $('sr-in'), list = $('sr-list'), foot = $('sr-foot');

if (dlg && typeof dlg.showModal === 'function') {
  const MAX = 14;
  const TYPE_LABEL = { moon: 'Луна', mars: 'Марс', earth: 'Земля' };
  // Русские написания для названий, которые в данных записаны латиницей: так находится и «кьюриосити», и «артемида».
  const ALIASES = [
    [/perseverance/i, 'персеверанс настойчивость'], [/curiosity/i, 'кьюриосити любопытство'], [/artemis/i, 'артемида артемис'],
    [/starship/i, 'старшип'], [/moon base/i, 'лунная база'], [/chang'?e/i, 'чанъэ чанье'], [/tianwen/i, 'тяньвэнь'],
    [/falcon/i, 'фалькон фалкон'], [/blue moon/i, 'блю мун'], [/griffin/i, 'гриффин'], [/orion/i, 'орион'], [/\bsls\b/i, 'слс'],
    [/mars express/i, 'марс экспресс'], [/odyssey/i, 'одиссей одиссея'], [/hope/i, 'хоуп надежда'], [/yutu/i, 'юйту'],
    [/chandrayaan/i, 'чандраян'], [/danuri/i, 'данури'], [/maven/i, 'мавен'], [/escapade/i, 'эскапада'], [/spacex/i, 'спейс икс'],
    [/мкс/i, 'iss станция'], [/nasa/i, 'наса'], [/starbase/i, 'старбейс'], [/apollo|аполлон/i, 'apollo аполлон'],
  ];
  const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/['’«»"]/g, '');
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  let index = [], results = [], active = 0, places = null, moments = null, panos = null;

  // Места на планетах (для объёмных моделей) подгружаем один раз.
  fetch('data/places.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((j) => { places = j.items || []; }).catch(() => { places = []; });

  // Моменты истории для машины времени.
  fetch('data/moments.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((j) => { moments = j.items || []; index = []; }).catch(() => { moments = []; });

  // Круговые панорамы с поверхности.
  fetch('data/panoramas.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((j) => { panos = j.items || []; }).catch(() => { panos = []; });

  function build() {
    const items = searchIndex();
    const noGlobe = document.documentElement.classList.contains('no-globe');
    if (!noGlobe) {
      (places || []).forEach((p) => items.push({
        type: 'Место на шаре', tag: p.body, title: p.title, sub: TYPE_LABEL[p.body] || '', text: p.text + ' ' + p.name,
        go: () => document.dispatchEvent(new CustomEvent('mm:show', { detail: { body: p.body, place: p.name } })),
      }));
    }
    if (!noGlobe) {
      (moments || []).forEach((m) => items.push({
        type: 'Машина времени', tag: m.body, title: m.title, sub: new Date(m.time).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).replace(' г.', ''), text: m.text + ' ' + m.name,
        go: () => document.dispatchEvent(new CustomEvent('mm:show', { detail: { body: m.body, moment: m.id } })),
      }));
    }
    (panos || []).forEach((p) => items.push({
      type: 'Панорама', tag: p.body, title: p.title, sub: p.when || '', text: `${p.text} ${p.name} осмотреться панорама 360`,
      go: () => document.dispatchEvent(new CustomEvent('mm:pano', { detail: { id: p.id } })),
    }));
    if (!noGlobe && !document.getElementById('dm-iss')?.hidden) {
      items.push({
        type: 'Место на шаре', tag: 'earth', title: 'Международная космическая станция (МКС)', sub: 'Земля', text: 'орбитальная станция iss',
        go: () => document.dispatchEvent(new CustomEvent('mm:show', { detail: { body: 'earth', place: 'МКС' } })),
      });
    }
    index = items.map((it) => {
      const extra = ALIASES.filter(([re]) => re.test(it.title)).map(([, words]) => words).join(' ');
      return { ...it, _t: norm(it.title), _h: norm(`${it.title} ${it.sub} ${it.text || ''} ${it.type} ${extra}`) };
    });
  }

  function find(query) {
    const words = norm(query).split(/\s+/).filter(Boolean);
    if (!words.length) return index.filter((it) => it.type === 'Раздел');
    const scored = [];
    for (const it of index) {
      if (!words.every((w) => it._h.includes(w))) continue;
      let score = it.boost || 0;
      for (const w of words) {
        // Совпадение в начале названия ценнее, чем в начале слова, а оно ценнее совпадения где-то в описании.
        if (it._t.startsWith(w)) score += 6;
        else if (new RegExp('(^|[^a-zа-я0-9])' + escapeRe(w)).test(it._t)) score += 4;
        else if (it._t.includes(w)) score += 2;
        else score += 1;
      }
      scored.push([score, it]);
    }
    return scored.sort((a, b) => b[0] - a[0]).slice(0, MAX).map((x) => x[1]);
  }

  // Название с подсвеченными совпадениями (собираем из узлов, а не из HTML-строки).
  function marked(title, query) {
    const b = document.createElement('b');
    const words = norm(query).split(/\s+/).filter(Boolean).map(escapeRe);
    if (!words.length) { b.textContent = title; return b; }
    const re = new RegExp('(' + words.join('|') + ')', 'gi');
    let last = 0;
    title.replace(/ё/g, 'е').replace(re, (m, _g, at) => {
      b.appendChild(document.createTextNode(title.slice(last, at)));
      const mark = document.createElement('mark');
      mark.textContent = title.slice(at, at + m.length);
      b.appendChild(mark);
      last = at + m.length;
      return m;
    });
    b.appendChild(document.createTextNode(title.slice(last)));
    return b;
  }

  function setActive(i, scroll) {
    active = Math.max(0, Math.min(results.length - 1, i));
    [...list.children].forEach((li, k) => li.setAttribute('aria-selected', String(k === active)));
    const cur = list.children[active];
    if (cur) { input.setAttribute('aria-activedescendant', cur.id); if (scroll) cur.scrollIntoView({ block: 'nearest' }); }
    else input.removeAttribute('aria-activedescendant');
  }

  function render() {
    const q = input.value;
    results = find(q);
    list.textContent = '';
    results.forEach((it, i) => {
      const li = document.createElement('li');
      li.id = 'sr-' + i;
      li.setAttribute('role', 'option');
      if (it.tag) li.dataset.t = it.tag;
      const type = document.createElement('span');
      type.className = 'sr-type'; type.textContent = it.type;
      li.appendChild(type);
      li.appendChild(marked(it.title, q));
      if (it.sub) { const sub = document.createElement('small'); sub.textContent = it.sub; li.appendChild(sub); }
      li.addEventListener('pointermove', () => { if (active !== i) setActive(i, false); });
      li.addEventListener('click', () => go(i));
      list.appendChild(li);
    });
    foot.textContent = results.length
      ? (q.trim() ? '↑ ↓ выбрать · Enter перейти · Esc закрыть' : 'Начните печатать. Ниже все разделы сайта.')
      : 'Ничего не нашлось. Попробуйте другое слово: название миссии, аппарата или места.';
    setActive(0, false);
  }

  function go(i) {
    const it = results[i];
    if (!it) return;
    // Закрываем поиск и другие открытые окна (просмотр фото, осмотр планеты), потом переходим.
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    requestAnimationFrame(() => it.go());
  }

  function open() {
    if (dlg.open) return;
    build();
    input.value = '';
    render();
    dlg.showModal();
    input.focus();
  }

  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1, true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1, true); }
    else if (e.key === 'Enter') { e.preventDefault(); go(active); }
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  $('sr-x').addEventListener('click', () => dlg.close());
  $('find')?.addEventListener('click', open);
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); }
    else if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); open(); }
  });
  // На Mac в подсказке показываем ⌘K вместо Ctrl K.
  const kbd = document.querySelector('#find kbd');
  if (kbd && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) kbd.textContent = '⌘K';
} else {
  $('find')?.setAttribute('hidden', '');
}
