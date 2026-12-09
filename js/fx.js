// Оформление и движение: тема, навигация, звёздное небо, появление блоков при прокрутке.
// Всё здесь необязательное: если скрипт не загрузится, страница останется читаемой.

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- Светлая и тёмная тема ----------
(function theme() {
  const btn = $('theme'), KEY = 'moonmars-theme';
  if (!btn) return;
  const current = () => root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  btn.addEventListener('click', () => {
    const next = current() === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem(KEY, next); } catch { /* приватный режим */ }
  });
})();

// ---------- Навигация: ссылки, текущий раздел, полоса прогресса ----------
(function nav() {
  const box = $('nav');
  if (!box) return;
  const sections = [...document.querySelectorAll('main section[data-nav]')];
  const links = new Map();
  sections.forEach((s) => {
    const a = document.createElement('a');
    a.href = '#' + s.id;
    a.textContent = s.dataset.nav;
    box.appendChild(a);
    links.set(s, a);
  });

  if ('IntersectionObserver' in window) {
    let active = null;
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        const a = links.get(e.target);
        if (a === active) return;
        active?.removeAttribute('aria-current');
        a.setAttribute('aria-current', 'true');
        active = a;
        // Прокручиваем только саму ленту ссылок, страницу не трогаем.
        box.scrollTo({ left: a.offsetLeft - box.clientWidth / 2 + a.clientWidth / 2, behavior: reduceMotion ? 'auto' : 'smooth' });
      });
    }, { rootMargin: '-45% 0px -50% 0px' }); // «линия» чуть выше середины экрана
    sections.forEach((s) => io.observe(s));
  }

  const bar = $('progress');
  let queued = false;
  const upd = () => {
    queued = false;
    const max = root.scrollHeight - innerHeight;
    bar.style.setProperty('--p', max > 0 ? Math.min(1, scrollY / max).toFixed(4) : 0);
  };
  addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(upd); } }, { passive: true });
  upd();
})();

// ---------- Звёздное небо в шапке ----------
(function starfield() {
  const canvas = $('stars');
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d'), hero = canvas.parentElement;
  let w = 0, h = 0, stars = [], meteor = null, raf = 0, onScreen = true, nextMeteor = performance.now() + 3500, lastDraw = 0;

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    w = hero.clientWidth; h = hero.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.round(Math.min(280, (w * h) / 4800));
    stars = Array.from({ length: count }, () => {
      const tint = Math.random();
      return {
        x: Math.random() * w, y: Math.random() * h,
        r: Math.pow(Math.random(), 2.4) * 1.5 + 0.35,
        a: 0.3 + Math.random() * 0.7, speed: 0.4 + Math.random() * 1.7, phase: Math.random() * 6.283,
        rgb: tint < 0.14 ? '255,214,170' : tint < 0.3 ? '190,215,255' : '255,255,255',
      };
    });
    draw(performance.now());
  }

  function draw(ts) {
    ctx.clearRect(0, 0, w, h);
    const t = ts / 1000;
    for (const s of stars) {
      const twinkle = reduceMotion ? 1 : 0.62 + 0.38 * Math.sin(t * s.speed + s.phase);
      ctx.fillStyle = `rgba(${s.rgb},${(s.a * twinkle).toFixed(3)})`;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.2832); ctx.fill();
    }
    if (meteor) {
      const p = (ts - meteor.t0) / meteor.life;
      if (p >= 1) meteor = null;
      else {
        const x = meteor.x + meteor.dx * p, y = meteor.y + meteor.dy * p, tail = 0.16;
        const g = ctx.createLinearGradient(x, y, x - meteor.dx * tail, y - meteor.dy * tail);
        g.addColorStop(0, `rgba(255,255,255,${(Math.sin(p * Math.PI) * 0.9).toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.strokeStyle = g; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - meteor.dx * tail, y - meteor.dy * tail); ctx.stroke();
      }
    }
  }

  function loop(ts) {
    raf = requestAnimationFrame(loop);
    if (ts - lastDraw < 33) return; // около 30 кадров в секунду достаточно
    lastDraw = ts;
    if (!meteor && ts > nextMeteor) {
      const dir = Math.random() < 0.5 ? 1 : -1;
      meteor = { t0: ts, life: 900 + Math.random() * 500, x: Math.random() * w, y: Math.random() * h * 0.45, dx: dir * (180 + Math.random() * 220), dy: 90 + Math.random() * 120 };
      nextMeteor = ts + 5000 + Math.random() * 9000;
    }
    draw(ts);
  }
  const start = () => { if (!raf && !reduceMotion && onScreen && !document.hidden) raf = requestAnimationFrame(loop); };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };

  resize();
  let resizeTimer;
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(resize, 150); });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; onScreen ? start() : stop(); }).observe(hero);
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  // Лёгкий параллакс: звёзды уезжают медленнее страницы.
  if (!reduceMotion) addEventListener('scroll', () => { if (onScreen) canvas.style.translate = `0 ${(scrollY * 0.3).toFixed(1)}px`; }, { passive: true });
  start();
})();

// ---------- Параллакс в шапке: Солнце и планеты чуть смещаются вслед за курсором ----------
(function parallax() {
  const hero = document.querySelector('.hero');
  if (!hero || reduceMotion || !matchMedia('(hover: hover)').matches) return;
  let queued = false, x = 0, y = 0;
  hero.addEventListener('pointermove', (e) => {
    const r = hero.getBoundingClientRect();
    x = (e.clientX - r.left) / r.width - 0.5; y = (e.clientY - r.top) / r.height - 0.5;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; hero.style.setProperty('--px', x.toFixed(3)); hero.style.setProperty('--py', y.toFixed(3)); });
  });
  hero.addEventListener('pointerleave', () => { hero.style.setProperty('--px', 0); hero.style.setProperty('--py', 0); });
})();

// ---------- Появление блоков при прокрутке ----------
(function reveal() {
  const main = document.querySelector('main');
  if (!main || reduceMotion || !('IntersectionObserver' in window)) return;
  const SELECTOR = '.sh, .bf, .card, .tl li, .ph, .item, .ln, .arch a, .tw, .tech details, .cl label, .h3, .h2-sub';
  const io = new IntersectionObserver((entries) => {
    let i = 0;
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const t = e.target;
      io.unobserve(t);
      t.style.transitionDelay = Math.min(i++, 8) * 40 + 'ms'; // соседние блоки появляются по очереди
      t.classList.add('in');
      // После появления убираем служебные классы, чтобы они не мешали эффектам при наведении.
      setTimeout(() => { t.classList.remove('rv', 'in'); t.style.transitionDelay = ''; }, 1000);
    }
  }, { rootMargin: '0px 0px -6% 0px', threshold: 0.04 });
  const add = (n) => { if (!n.classList.contains('rv')) { n.classList.add('rv'); io.observe(n); } };
  const scan = (n) => { if (n.matches(SELECTOR)) add(n); n.querySelectorAll(SELECTOR).forEach(add); };
  scan(main);
  // Хроника, фото и новости дорисовываются позже: следим за новыми элементами.
  new MutationObserver((muts) => {
    for (const m of muts) m.addedNodes.forEach((n) => { if (n.nodeType === 1 && !n.closest('dialog')) scan(n); });
  }).observe(main, { childList: true, subtree: true });
})();

// ---------- Кнопка «Наверх» появляется, когда страницу прокрутили далеко ----------
(function toTop() {
  const btn = $('totop');
  if (!btn) return;
  let queued = false;
  const upd = () => { queued = false; btn.hidden = scrollY < innerHeight * 1.5; };
  addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(upd); } }, { passive: true });
  btn.addEventListener('click', () => scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' }));
  upd();
})();

// ---------- Шкалы радиации заполняются, когда до них докрутили ----------
(function bars() {
  if (reduceMotion || !('IntersectionObserver' in window)) return;
  document.querySelectorAll('.bars').forEach((b) => {
    b.classList.add('anim');
    new IntersectionObserver(([e], io) => { if (e.isIntersecting) { b.classList.add('go'); io.disconnect(); } }, { threshold: 0.35 }).observe(b);
  });
})();

// ---------- На широком экране карточки с барьерами раскрыты сразу ----------
if (matchMedia('(min-width: 900px)').matches) {
  document.querySelectorAll('.tech details').forEach((d) => { d.open = true; });
}
