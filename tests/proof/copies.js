'use strict';
/**
 * Hides copies of known pictures between the others.
 * Name of a copy: <picture>~<what was done>.<ext>, so the truth is in the name.
 *
 * node copies.js <folder> <how many pictures get copies>
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const scaled = (s, m, f) => s.resize(Math.max(16, Math.round(m.width * f)), null, { kernel: 'lanczos3' });
// The same picture, only saved differently
const SAVED = {
  jpg90:     s => s.jpeg({ quality: 90 }),
  jpg60:     s => s.jpeg({ quality: 60 }),
  jpg25:     s => s.jpeg({ quality: 25 }),
  jpgfine:   s => s.jpeg({ quality: 97, chromaSubsampling: '4:4:4', progressive: true }),
  webp75:    s => s.webp({ quality: 75 }),
  webp30:    s => s.webp({ quality: 30 }),
  avif50:    s => s.avif({ quality: 50, effort: 2 }),
  png:       s => s.png({ compressionLevel: 3 }),
  half:      (s, m) => scaled(s, m, 0.5).jpeg({ quality: 80 }),
  third:     (s, m) => scaled(s, m, 0.33).jpeg({ quality: 75 }),
  twice:     (s, m) => scaled(s, m, 2).sharpen().jpeg({ quality: 85 }),
};
// The same picture with something done to it
const EDITED = {
  crop5:     (s, m) => s.extract({ left: Math.round(m.width * 0.05), top: Math.round(m.height * 0.05), width: Math.round(m.width * 0.9), height: Math.round(m.height * 0.9) }).jpeg({ quality: 85 }),
  crop25:    (s, m) => s.extract({ left: 0, top: Math.round(m.height * 0.1), width: Math.round(m.width * 0.75), height: Math.round(m.height * 0.75) }).jpeg({ quality: 85 }),
  brighter:  s => s.modulate({ brightness: 1.25, saturation: 1.2 }).jpeg({ quality: 85 }),
  grey:      s => s.greyscale().jpeg({ quality: 85 }),
  mirrored:  s => s.flop().jpeg({ quality: 85 }),
  turned:    s => s.rotate(90).jpeg({ quality: 85 }),
  bordered:  s => s.extend({ top: 40, bottom: 40, left: 40, right: 40, background: '#fff' }).jpeg({ quality: 85 }),
};

let seed = 7;
const rnd = n => (seed = (seed * 16807) % 2147483647) % n;
const pick = (from, n) => { const a = [...from], out = []; while (out.length < n && a.length) out.push(a.splice(rnd(a.length), 1)[0]); return out; };

async function main([dir, howMany]) {
  const jobs = [];
  for (const name of pick(fs.readdirSync(dir).filter(n => !n.includes('~')).sort(), Number(howMany))) {
    for (const k of pick(Object.keys(SAVED), 3)) jobs.push([name, k, SAVED[k]]);
    for (const k of pick(Object.keys(EDITED), 1)) jobs.push([name, k, EDITED[k]]);
  }
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let job; (job = jobs.pop());) {
      const [name, kind, make] = job;
      try {
        const bytes = fs.readFileSync(path.join(dir, name));
        const { data, info } = await make(sharp(bytes), await sharp(bytes).metadata()).toBuffer({ resolveWithObject: true });
        fs.writeFileSync(path.join(dir, `${path.parse(name).name}~${kind}.${info.format === 'heif' ? 'avif' : info.format}`), data);
      } catch (e) { console.log('no copy:', name, kind, e.message); }
    }
  }));
}
module.exports = { SAVED: Object.keys(SAVED), EDITED: Object.keys(EDITED) };
if (require.main === module) main(process.argv.slice(2));
