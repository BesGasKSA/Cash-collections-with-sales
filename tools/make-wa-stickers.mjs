// Animated WhatsApp stickers and the chat wallpaper (the owner, 2026-12-14: "motion in WhatsApp itself").
// WhatsApp plays animated stickers in the chat: a 512x512 animated WebP under 500 KB. They are drawn here once,
// frame by frame (SVG -> PNG with resvg -> WebP with ffmpeg), and served from assets/wa/, so a reply sends a link
// and nothing is drawn while the person waits.
//   node tools/make-wa-stickers.mjs <path to @resvg/resvg-js folder>
// Needs ffmpeg with libwebp_anim on the PATH.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const RESVG_DIR = process.argv[2];
if (!RESVG_DIR) { console.error('usage: node tools/make-wa-stickers.mjs <@resvg/resvg-js folder>'); process.exit(1); }
const { Resvg } = createRequire(import.meta.url)(path.resolve(RESVG_DIR));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'assets', 'wa');
fs.mkdirSync(OUT, { recursive: true });
const LOGO = 'data:image/png;base64,' + fs.readFileSync(path.join(ROOT, 'assets', 'icon-512.png')).toString('base64');

const N = 30, FPS = 15;                     // two seconds, looping
const G = '#085041', G2 = '#1D9E75', G3 = '#2BB589', MINT = '#E1F5EE', GOLD = '#F4A11B', INK = '#0B3B30';
const ease = (x) => x < 0 ? 0 : x > 1 ? 1 : 1 - Math.pow(1 - x, 3);
const back = (x) => { x = Math.max(0, Math.min(1, x)); const c = 1.9; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
const win = (t, a, b) => (t - a) / (b - a);  // 0..1 inside [a, b]
const defs = `<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0A5C4A"/><stop offset="1" stop-color="#05382D"/></linearGradient>
  <linearGradient id="bar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${G3}"/><stop offset="1" stop-color="${G2}"/></linearGradient>
  <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFD36B"/><stop offset="1" stop-color="#E08E0B"/></linearGradient>
  <filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#000" flood-opacity="0.28"/></filter>
</defs>`;
// the round badge every sticker sits on, with its white rim (stickers are read on any chat background)
const badge = (inner, s = 1) => `<g transform="translate(256 256) scale(${s}) translate(-256 -256)" filter="url(#sh)">
  <circle cx="256" cy="256" r="232" fill="#FFFFFF"/><circle cx="256" cy="256" r="218" fill="url(#bg)"/>
  <circle cx="256" cy="256" r="218" fill="none" stroke="${GOLD}" stroke-width="5" stroke-opacity="0.9"/>${inner}</g>`;
const spark = (x, y, r, o) => o <= 0 ? '' : `<path transform="translate(${x} ${y}) scale(${r / 10})" d="M0,-10 L2.5,-2.5 L10,0 L2.5,2.5 L0,10 L-2.5,2.5 L-10,0 L-2.5,-2.5 Z" fill="#FFE7A8" opacity="${o.toFixed(2)}"/>`;
const coin = (x, y, r, rot = 0) => `<g transform="translate(${x} ${y}) rotate(${rot})"><circle r="${r}" fill="url(#gold)" stroke="#B86E00" stroke-width="3"/><circle r="${r * 0.68}" fill="none" stroke="#FFF3C9" stroke-width="3" opacity="0.8"/><text y="${r * 0.36}" font-size="${r * 1.05}" font-weight="800" fill="#8A4F00" text-anchor="middle" font-family="Arial">$</text></g>`;

const STICKERS = {
  // the greeting: the logo pops in, a gold ring turns round it, sparkles twinkle
  hello: (t) => {
    const s = back(win(t, 0, 0.35)) * 0.92 + 0.08 * (1 + 0.03 * Math.sin(t * Math.PI * 4));
    let o = `<g transform="rotate(${t * 360} 256 256)"><circle cx="256" cy="256" r="236" fill="none" stroke="${GOLD}" stroke-width="8" stroke-dasharray="60 30" stroke-linecap="round"/></g>`;
    o += `<g transform="translate(256 256) scale(${s}) translate(-256 -256)" filter="url(#sh)"><circle cx="256" cy="256" r="214" fill="#FFFFFF"/><image href="${LOGO}" x="56" y="56" width="400" height="400"/></g>`;
    [[86, 96, 0], [430, 120, 0.33], [420, 420, 0.66], [92, 400, 0.5]].forEach(([x, y, ph]) => { o += spark(x, y, 18, Math.max(0, Math.sin((t + ph) * Math.PI * 2))); });
    return o;
  },
  // sales: four bars grow one after another, a rising line draws over them, the last bar glows
  sales: (t) => {
    const H = [90, 140, 120, 200], g = t < 0.85 ? 1 : 1 - win(t, 0.85, 1);
    let inner = `<line x1="132" y1="372" x2="384" y2="372" stroke="${MINT}" stroke-width="5" stroke-linecap="round" opacity="0.6"/>`;
    H.forEach((h, i) => {
      const k = ease(win(t, 0.05 + i * 0.12, 0.3 + i * 0.12)) * g, hh = h * k;
      inner += `<rect x="${146 + i * 58}" y="${372 - hh}" width="40" height="${hh}" rx="8" fill="${i === 3 ? 'url(#gold)' : 'url(#bar)'}"/>`;
    });
    const L = ease(win(t, 0.5, 0.78)) * g, pts = [[166, 262], [224, 212], [282, 232], [340, 142]], tot = 300;
    inner += `<polyline points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" stroke="#FFFFFF" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${tot}" stroke-dashoffset="${(tot * (1 - L)).toFixed(1)}"/>`;
    if (L > 0.95) inner += `<path d="M318,132 L352,128 L346,162 Z" fill="#FFFFFF"/>` + spark(372, 112, 16, Math.sin(win(t, 0.78, 1) * Math.PI));
    return badge(inner);
  },
  // cash: coins drop one by one onto a stack of notes
  cash: (t) => {
    let inner = '';
    for (let i = 0; i < 3; i++) inner += `<g transform="translate(256 ${338 - i * 16}) rotate(${-6 + i * 5})"><rect x="-112" y="-36" width="224" height="72" rx="10" fill="${i === 2 ? '#2BB589' : '#1D9E75'}" stroke="#0E6B54" stroke-width="3"/><circle r="22" fill="none" stroke="${MINT}" stroke-width="4" opacity="0.8"/><rect x="-96" y="-22" width="22" height="44" rx="4" fill="${MINT}" opacity="0.35"/><rect x="74" y="-22" width="22" height="44" rx="4" fill="${MINT}" opacity="0.35"/></g>`;
    const land = [214, 186, 158];
    for (let i = 0; i < 3; i++) {
      const k = win(t, 0.08 + i * 0.2, 0.3 + i * 0.2), y = k <= 0 ? -60 : k >= 1 ? land[i] : -60 + (land[i] + 60) * (k * k);
      const sq = k >= 1 && k < 1.25 ? 1 - 0.15 * Math.sin((k - 1) * 4 * Math.PI) : 1, fade = t > 0.9 ? 1 - win(t, 0.9, 1) : 1;
      if (k > 0) inner += `<g opacity="${fade.toFixed(2)}" transform="translate(${230 + i * 26} ${y.toFixed(1)}) scale(1 ${sq.toFixed(2)})">${coin(0, 0, 40, i * 15)}</g>`;
    }
    return badge(inner);
  },
  // bank: a coin falls into the bank and a tick appears
  bank: (t) => {
    let inner = `<g fill="${MINT}"><path d="M136,206 L256,138 L376,206 Z"/><rect x="146" y="214" width="220" height="16" rx="4"/>`;
    for (let i = 0; i < 4; i++) inner += `<rect x="${160 + i * 52}" y="238" width="28" height="104" rx="6"/>`;
    inner += `<rect x="132" y="350" width="248" height="22" rx="6"/></g><rect x="236" y="162" width="40" height="8" rx="4" fill="${INK}"/>`;
    const k = win(t, 0.05, 0.4), cy = 40 + 126 * ease(k), cs = k >= 1 ? 0 : 1;
    if (k < 1) inner += `<g transform="translate(256 ${cy.toFixed(1)}) scale(${cs})">${coin(0, 0, 34)}</g>`;
    const c = ease(win(t, 0.45, 0.65)), fade = t > 0.9 ? 1 - win(t, 0.9, 1) : 1;
    if (c > 0) inner += `<g opacity="${fade.toFixed(2)}" transform="translate(370 352) scale(${back(win(t, 0.45, 0.65)).toFixed(2)})"><circle r="44" fill="${GOLD}" stroke="#FFFFFF" stroke-width="6"/><path d="M-20,0 L-6,14 L22,-14" fill="none" stroke="#FFFFFF" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></g>`;
    return badge(inner);
  },
  // waiting on you: the bell swings, a red dot pulses
  pending: (t) => {
    const a = 22 * Math.sin(t * Math.PI * 4) * Math.max(0, 1 - t * 0.6);
    let inner = `<g transform="rotate(${a.toFixed(1)} 256 140)"><path d="M180,320 L180,236 A76,76 0 0 1 332,236 L332,320 L356,346 L156,346 Z" fill="url(#gold)" stroke="#B86E00" stroke-width="4"/><circle cx="256" cy="140" r="14" fill="#FFD36B"/><circle cx="${256 + a * 1.4}" cy="368" r="22" fill="#FFD36B" stroke="#B86E00" stroke-width="4"/></g>`;
    const p = 1 + 0.18 * Math.sin(t * Math.PI * 4);
    inner += `<g transform="translate(346 166) scale(${p.toFixed(2)})"><circle r="38" fill="#E5484D" stroke="#FFFFFF" stroke-width="6"/><text y="15" font-size="44" font-weight="800" fill="#FFFFFF" text-anchor="middle" font-family="Arial">!</text></g>`;
    return badge(inner);
  },
  // comparison: two bars trade places, arrows between them
  compare: (t) => {
    const w = (1 - Math.cos(t * Math.PI * 2)) / 2, h1 = 110 + 110 * w, h2 = 220 - 110 * w;
    let inner = `<line x1="140" y1="370" x2="372" y2="370" stroke="${MINT}" stroke-width="5" stroke-linecap="round" opacity="0.6"/>`;
    inner += `<rect x="160" y="${(370 - h1).toFixed(1)}" width="72" height="${h1.toFixed(1)}" rx="10" fill="url(#bar)"/><rect x="280" y="${(370 - h2).toFixed(1)}" width="72" height="${h2.toFixed(1)}" rx="10" fill="url(#gold)"/>`;
    inner += `<g transform="translate(256 120)" fill="none" stroke="#FFFFFF" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"><path d="M-52,-12 H44 M30,-26 L46,-12 L30,2"/><path d="M52,18 H-44 M-30,4 L-46,18 L-30,32"/></g>`;
    return badge(inner);
  },
  // the full report: a page whose lines write themselves, a small chart at its foot
  report: (t) => {
    let inner = `<g transform="rotate(-4 256 256)"><rect x="150" y="112" width="212" height="280" rx="18" fill="#FFFFFF"/><rect x="150" y="112" width="212" height="52" rx="18" fill="${G2}"/><rect x="150" y="146" width="212" height="18" fill="${G2}"/>`;
    [0, 1, 2].forEach((i) => { const k = ease(win(t, 0.05 + i * 0.12, 0.25 + i * 0.12)); inner += `<rect x="176" y="${190 + i * 30}" width="${(160 - i * 30) * k}" height="12" rx="6" fill="#B9D8CC"/>`; });
    [40, 62, 48, 84].forEach((h, i) => { const k = ease(win(t, 0.45 + i * 0.07, 0.65 + i * 0.07)); inner += `<rect x="${180 + i * 38}" y="${370 - h * k}" width="26" height="${h * k}" rx="5" fill="${i === 3 ? GOLD : G2}"/>`; });
    inner += '</g>';
    const pk = (t * 2) % 1; inner += spark(380, 120, 18, Math.sin(pk * Math.PI));
    return badge(inner);
  },
  // the place picker: a map pin drops and bounces, rings spread from where it lands
  pick: (t) => {
    let inner = '';
    for (let i = 0; i < 2; i++) { const k = ((t + i * 0.5) % 1); inner += `<ellipse cx="256" cy="360" rx="${40 + 90 * k}" ry="${12 + 26 * k}" fill="none" stroke="${MINT}" stroke-width="5" opacity="${(1 - k).toFixed(2)}"/>`; }
    const k = win(t, 0, 0.35), y = k < 1 ? -120 + 120 * back(k) : -14 * Math.abs(Math.sin(win(t, 0.35, 1) * Math.PI * 2)) * (1 - win(t, 0.35, 1));
    inner += `<g transform="translate(0 ${y.toFixed(1)})"><path d="M256,356 C220,300 176,262 176,214 A80,80 0 0 1 336,214 C336,262 292,300 256,356 Z" fill="url(#gold)" stroke="#B86E00" stroke-width="5"/><circle cx="256" cy="214" r="30" fill="#FFFFFF"/></g>`;
    return badge(inner);
  },
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wast-'));
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${defs}${body}</svg>`;
const png = (s, w) => new Resvg(s, { fitTo: { mode: 'width', value: w || 512 }, background: 'rgba(0,0,0,0)' }).render().asPng();
for (const [name, draw] of Object.entries(STICKERS)) {
  const dir = path.join(tmp, name); fs.mkdirSync(dir);
  for (let f = 0; f < N; f++) fs.writeFileSync(path.join(dir, String(f).padStart(3, '0') + '.png'), png(svg(draw(f / N))));
  const out = path.join(OUT, name + '.webp');
  // the greeting carries the logo picture: every second frame, smaller inside its 512 square, to stay under 500 KB
  const hello = name === 'hello';
  if (hello) for (let f = 0; f < N; f += 2) fs.copyFileSync(path.join(dir, String(f).padStart(3, '0') + '.png'), path.join(dir, 'h' + String(f / 2).padStart(3, '0') + '.png'));
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', hello ? '8' : String(FPS), '-i', path.join(dir, hello ? 'h%03d.png' : '%03d.png'),
    '-vf', hello ? 'scale=440:440,pad=512:512:36:36:color=0x00000000,format=yuva420p' : 'format=yuva420p',
    '-c:v', 'libwebp_anim', '-lossless', '0', '-q:v', hello ? '55' : '72', '-compression_level', hello ? '4' : '6', '-loop', '0', out]);
  // the first frame as a still for checking by eye
  fs.copyFileSync(path.join(dir, '012.png'), path.join(tmp, name + '-mid.png'));
  console.log(name.padEnd(8), (fs.statSync(out).size / 1024).toFixed(0) + ' KB');
}

// the chat wallpaper: the logo faint in a repeated pattern on the brand green, portrait phone size
{
  const W = 1080, H = 2340, tile = 270;
  let p = `<rect width="${W}" height="${H}" fill="url(#wbg)"/>`;
  for (let y = 0, r = 0; y < H + tile; y += tile * 0.866, r++) {
    for (let x = (r % 2) * tile / 2 - tile / 2; x < W + tile; x += tile) {
      p += `<g opacity="0.07"><circle cx="${x}" cy="${y}" r="70" fill="none" stroke="#FFFFFF" stroke-width="3"/><image href="${LOGO}" x="${x - 54}" y="${y - 54}" width="108" height="108"/></g>`;
    }
  }
  p += `<circle cx="${W}" cy="0" r="520" fill="#FFFFFF" opacity="0.04"/><circle cx="0" cy="${H}" r="620" fill="${GOLD}" opacity="0.05"/>`;
  const wsvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs><linearGradient id="wbg" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#0B4E40"/><stop offset="1" stop-color="#062F26"/></linearGradient></defs>${p}</svg>`;
  fs.writeFileSync(path.join(OUT, 'wallpaper.png'), new Resvg(wsvg, { fitTo: { mode: 'width', value: W } }).render().asPng());
  console.log('wallpaper', (fs.statSync(path.join(OUT, 'wallpaper.png')).size / 1024).toFixed(0) + ' KB');
}
console.log('frames kept in', tmp);
