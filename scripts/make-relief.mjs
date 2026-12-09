#!/usr/bin/env node
// Готовит карты рельефа Луны и Марса для объёмных планет (js/globe.js).
// Запускать нужно только если хочется пересобрать файлы assets/*-normal*.jpg и assets/*-height.jpg:
// готовые файлы уже лежат в репозитории.
//
// Исходные данные (общественное достояние, архив NASA PDS Geosciences), по 33 МБ каждый:
//   Луна, альтиметр LOLA:
//     https://pds-geosciences.wustl.edu/lro/lro-l-lola-3-rdr-v1/lrolol_1xxx/data/lola_gdr/cylindrical/img/ldem_16.img
//   Марс, альтиметр MOLA:
//     https://pds-geosciences.wustl.edu/mgs/mgs-m-mola-5-megdr-l3-v1/mgsl_300x/meg016/megt90n000eb.img
//
// Запуск:  node scripts/make-relief.mjs <папка с .img> [папка для результата, по умолчанию assets]
// Скрипт пишет PNG и, если есть программа sips (macOS), превращает их в JPEG.
//
// Что получается для каждой планеты:
//   <имя>-normal.jpg     2048×1024  карта нормалей: куда наклонена поверхность в каждой точке
//   <имя>-normal-sm.jpg   512×256   то же, но маленькая: для небольших планет в шапке
//   <имя>-height.jpg     1024×512   высоты (чёрное — низины, белое — вершины): по ним считаются тени

import { readFile, writeFile, unlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { deflateSync, crc32 } from 'node:zlib';
import path from 'node:path';

const [, , inDir, outDir = 'assets'] = process.argv;
if (!inDir) { console.error('Укажите папку с файлами ldem_16.img и megt90n000eb.img'); process.exit(1); }

const W = 5760, H = 2880; // сетка 16 точек на градус
const BODIES = [
  { name: 'moon', file: 'ldem_16.img', littleEndian: true, scale: 0.5, radius: 1737400, min: -9200, max: 10800 },
  { name: 'mars', file: 'megt90n000eb.img', littleEndian: false, scale: 1, radius: 3389500, min: -8300, max: 21300 },
];

// ---------- PNG без библиотек ----------
function png(width, height, channels, pixels) {
  const stride = width * channels, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride); // фильтр 0 в начале строки
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = channels === 3 ? 2 : 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
async function save(file, width, height, channels, pixels, quality) {
  const pngPath = path.join(outDir, file + '.png'), jpgPath = path.join(outDir, file + '.jpg');
  await writeFile(pngPath, png(width, height, channels, pixels));
  try {
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), pngPath, '--out', jpgPath], { stdio: 'ignore' });
    await unlink(pngPath);
    console.log('  ' + jpgPath);
  } catch {
    console.log(`  ${pngPath} (sips не найден: переведите файл в JPEG сами)`);
  }
}

// ---------- Обработка высот ----------
// Уменьшение сетки усреднением. Заодно сдвигаем долготу: в исходнике слева 0°, нам нужно −180°.
function shrink(src, w, h) {
  const out = new Float32Array(w * h), fx = W / w, fy = H / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let sum = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) sum += src[yy * W + ((xx + W / 2) % W)];
      out[y * w + x] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}
// Карта нормалей: наклон на восток пишем в красный канал, на север — в зелёный, «вверх» — в синий.
function normals(h, w, hh, radius) {
  const px = Buffer.alloc(w * hh * 3);
  const dLat = (Math.PI / hh) * radius; // метров на строку
  for (let y = 0; y < hh; y++) {
    const lat = (0.5 - (y + 0.5) / hh) * Math.PI, cos = Math.max(Math.cos(lat), 1e-3);
    // У полюсов точки по долготе стоят очень тесно: берём шаг шире, иначе наклон превращается в шум.
    const k = Math.min(w / 8, Math.max(1, Math.round(1 / cos)));
    const dLon = ((2 * Math.PI) / w) * radius * cos;
    const fade = Math.min(1, cos / 0.06); // у самого полюса плавно сводим рельеф на нет
    const ya = Math.max(0, y - 1), yb = Math.min(hh - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const east = (h[y * w + ((x + k) % w)] - h[y * w + ((x - k + w) % w)]) / (2 * k * dLon);
      const north = (h[ya * w + x] - h[yb * w + x]) / ((yb - ya) * dLat);
      let nx = -east * fade, ny = -north * fade, nz = 1;
      const len = Math.hypot(nx, ny, nz); nx /= len; ny /= len; nz /= len;
      const i = (y * w + x) * 3;
      px[i] = Math.round((nx * 0.5 + 0.5) * 255); px[i + 1] = Math.round((ny * 0.5 + 0.5) * 255); px[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
    }
  }
  return px;
}

for (const b of BODIES) {
  console.log(b.name + ':');
  const buf = await readFile(path.join(inDir, b.file));
  if (buf.length !== W * H * 2) throw new Error(`${b.file}: неожиданный размер файла`);
  const src = new Float32Array(W * H);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < W * H; i++) {
    const v = (b.littleEndian ? buf.readInt16LE(i * 2) : buf.readInt16BE(i * 2)) * b.scale; // высота в метрах
    src[i] = v; if (v < lo) lo = v; if (v > hi) hi = v;
  }
  console.log(`  высоты от ${Math.round(lo)} до ${Math.round(hi)} м (в файл пишем диапазон ${b.min}…${b.max})`);

  const big = shrink(src, 2048, 1024);
  await save(`${b.name}-normal`, 2048, 1024, 3, normals(big, 2048, 1024, b.radius), 84);
  await save(`${b.name}-normal-sm`, 512, 256, 3, normals(shrink(src, 512, 256), 512, 256, b.radius), 86);

  const mid = shrink(src, 1024, 512), gray = Buffer.alloc(1024 * 512);
  for (let i = 0; i < gray.length; i++) gray[i] = Math.max(0, Math.min(255, Math.round(((mid[i] - b.min) / (b.max - b.min)) * 255)));
  await save(`${b.name}-height`, 1024, 512, 1, gray, 90);
}
