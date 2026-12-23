// The report picture as a sharp PDF (2026-12-23, the owner: "if it can be pdf to keep the resolution high").
// WhatsApp shrinks and re-compresses a picture; a document arrives as it was made. One draw takes seconds and is
// synchronous, so it runs in its own process (node wa-pdf.mjs: the page's figures on stdin, the PDF on stdout):
// the app's server never waits for it, and a crash or a hang costs only this PDF.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ME = fileURLToPath(import.meta.url);
const W = 1080, PAGE_H = 1920;            // the picture's own units; a page is at most a phone screen tall
const ZOOM = 3, MAX_PX = 56e6;            // 3240 pixels wide; a very tall report is drawn a little smaller

// where the pages end: between two blocks, as wa-card.mjs pagePngs; a block taller than a page is cut through
export function pdfSlices(cutsIn, H) {
  const cuts = cutsIn.filter((y) => y > 0 && y < H).concat([H]), out = [];
  let s = 0;
  while (s < H - 1) {
    const fit = cuts.filter((y) => y > s + 200 && y - s <= PAGE_H);
    const e = H - s <= PAGE_H ? H : fit.length ? fit[fit.length - 1] : s + PAGE_H;
    out.push([s, e]); s = e;
  }
  return out;
}

// drawn once, then its pixel rows shared out over the pages
export async function pagePdf(spec) {
  const [{ Resvg }, { pageSvg }, { pdfPages }, { CARD_FONTS }, zlib] = await Promise.all([import('@resvg/resvg-js'), import('./wa-page.mjs'), import('./wa-file.mjs'), import('./wa-card.mjs'), import('node:zlib')]);
  const meta = { cuts: [], H: 0 }, raw = pageSvg(spec, meta), H = meta.H;
  // the cards' soft shadows took 11 of 13 seconds at this size: a thin outline instead
  const svg = raw.replace(/ filter="url\(#sh\)"/g, ' stroke="#D5E8E1" stroke-width="1.5"');
  if (!(H > 0)) throw new Error('empty page');
  const zoom = Math.min(ZOOM, Math.sqrt(MAX_PX / (W * H)));
  const r = new Resvg(svg, { fitTo: { mode: 'zoom', value: zoom }, font: CARD_FONTS, background: '#EDF4F1' }).render();
  const w = r.width, px = r.pixels, k = r.height / H;
  return pdfPages(pdfSlices(meta.cuts, H).map(([a, b]) => {
    const y0 = Math.round(a * k), h = Math.round(b * k) - y0, row = w * 3 + 1, rows = Buffer.alloc(h * row);
    // each row stored as its difference from the row above (PNG filter 2): flat areas pack to almost nothing
    for (let y = 0; y < h; y++) {
      let i = (y0 + y) * w * 4, j = y * row; rows[j++] = 2;
      for (let x = 0; x < w; x++, i += 4) for (let c = 0; c < 3; c++) rows[j++] = y ? px[i + c] - px[i + c - w * 4] : px[i + c];
    }
    return { w, h, data: zlib.deflateSync(rows, { level: 6 }), up: 1, pw: 595, ph: Math.round((b - a) * 595 / W * 100) / 100 };
  }));
}

// the server's side: a Buffer, or an error after two minutes. The process gets no secrets and a low priority.
export function pdfInOwnProcess(spec, ms = 120000) {
  return new Promise((ok, no) => {
    const keep = {}; for (const n of ['PATH', 'SystemRoot', 'TEMP', 'TMPDIR']) if (process.env[n]) keep[n] = process.env[n];
    const p = spawn(process.execPath, ['--max-old-space-size=512', ME], { stdio: ['pipe', 'pipe', 'pipe'], env: keep });
    try { os.setPriority(p.pid, 10); } catch (e) { /* runs at the usual priority */ }
    const out = []; let err = '';
    const t = setTimeout(() => { p.kill('SIGKILL'); no(new Error('pdf timed out')); }, ms);
    p.stdout.on('data', (b) => out.push(b));
    p.stderr.on('data', (b) => { if (err.length < 400) err += b; });
    p.stdin.on('error', () => {});
    p.on('error', (e) => { clearTimeout(t); no(e); });
    p.on('close', (code) => {
      clearTimeout(t); const buf = Buffer.concat(out);
      if (code === 0 && buf.subarray(0, 5).toString('latin1') === '%PDF-') ok(buf); else no(new Error('pdf failed ' + code + ' ' + err.slice(0, 200)));
    });
    p.stdin.end(JSON.stringify(spec));
  });
}

if (process.argv[1] && fileURLToPath(new URL('file://' + (process.platform === 'win32' ? '/' : '') + process.argv[1].replace(/\\/g, '/').replace(/%/g, '%25').replace(/ /g, '%20'))) === ME) {
  const parts = []; for await (const b of process.stdin) parts.push(b);
  const buf = await pagePdf(JSON.parse(Buffer.concat(parts).toString('utf8')));
  await new Promise((ok) => process.stdout.write(buf, ok));
}
