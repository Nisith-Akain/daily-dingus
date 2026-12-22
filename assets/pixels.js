// A block of cheese builds itself, a mouse eats it, repeat. Everything is drawn one pixel at a time.
const INK = '#33210f', TOP = '#ffd567', FRONT = '#f5b82e', HOLE = '#d4921a', DEEP = '#b87510';
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const canvas = document.getElementById('pixels');
const ctx = canvas.getContext('2d');
const CW = 66, CH = 55;              // the cheese, in pixels
let W, H, ground, left;              // the scene, in the same pixels

/* ---------- the cheese: the logo, squashed down to big pixels ---------- */

const cheese = (() => {
  const c = Object.assign(document.createElement('canvas'), { width: CW, height: CH });
  const x = c.getContext('2d', { willReadFrequently: true });
  x.scale(CW / 120, CH / 100);
  const top = new Path2D('M6 46 78 8q34 4 36 38z'), front = new Path2D('M6 46h108v42q0 5-5 5H11q-5 0-5-5z');
  const dots = (clip, colour, list) => {
    x.save(); x.clip(clip); x.fillStyle = colour;
    for (const [cx, cy, rx, ry = rx] of list) { x.beginPath(); x.ellipse(cx, cy, rx, ry, 0, 0, 7); x.fill(); }
    x.restore();
  };
  const holes = [[34, 66, 11], [72, 78, 8], [90, 58, 6.5], [56, 55, 4], [114, 80, 9], [14, 90, 7]];
  x.fillStyle = TOP; x.fill(top);
  dots(top, HOLE, [[82, 24, 10, 5.5], [50, 37, 7, 3.6], [103, 38, 6, 3.4]]);
  x.fillStyle = FRONT; x.fill(front);
  dots(front, DEEP, holes);
  dots(front, HOLE, holes.map(([cx, cy, r]) => [cx, cy + r * 0.3, r * 0.95]));
  x.strokeStyle = INK; x.lineWidth = 3.6;
  x.stroke(new Path2D('M6 46 78 8q34 4 36 38v42q0 5-5 5H11q-5 0-5-5zM6 46h108'));

  const colours = [INK, TOP, FRONT, HOLE, DEEP].map((h) => [h, ...[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))]);
  const d = x.getImageData(0, 0, CW, CH).data, cells = [];
  for (let py = 0; py < CH; py++) for (let px = 0; px < CW; px++) {
    const i = (py * CW + px) * 4;
    if (d[i + 3] < 128) continue;
    const far = (c) => (c[1] - d[i]) ** 2 + (c[2] - d[i + 1]) ** 2 + (c[3] - d[i + 2]) ** 2;
    cells.push({ x: px, y: py, colour: colours.reduce((a, b) => (far(b) < far(a) ? b : a))[0], here: calm, late: 0 });
  }
  const low = Math.max(...cells.map((c) => c.y));
  cells.forEach((c) => { c.y -= low; });   // 0 is the row on the ground
  return cells;
})();

/* ---------- the mouse ---------- */

const FUR = { '#': INK, g: '#a3937d', p: '#e39a8b', e: INK, n: '#c4523f' };
const BODY = [
  '..............###.....',
  '.............#ppp#....',
  '......#####..#ppp##...',
  '....##ggggg###pp#gg#..',
  '...#ggggggggg###gggg#.',
  '..#gggggggggggggggegg#',
  'p.#gggggggggggggggggnn',
  'pp#ggggggggggggggggg#.',
  '.pp#ggggggggggggg###..',
  '...###############....',
];
const LEGS = [['....#.#.......#.#.....'], ['.....##........##.....']];
const MW = 22, MH = 11;
function drawMouse(x, step, back, loot) {
  const rows = [...BODY, ...LEGS[step % 2]];
  const y = ground - MH - (step % 2 && back !== null ? 1 : 0);
  rows.forEach((row, r) => [...row].forEach((ch, i) => {
    if (!FUR[ch]) return;
    ctx.fillStyle = FUR[ch];
    ctx.fillRect(Math.round(x) + (back ? MW - 1 - i : i), y + r, 1, 1);
  }));
  if (loot) {   // one for the road
    const at = Math.round(x) + (back ? -5 : MW - 1);
    ctx.fillStyle = INK; ctx.fillRect(at - 1, y + 3, 8, 7);
    ctx.fillStyle = FRONT; ctx.fillRect(at, y + 4, 6, 5);
    ctx.fillStyle = HOLE; ctx.fillRect(at + 1, y + 5, 2, 2); ctx.fillRect(at + 4, y + 7, 1, 1);
  }
}

/* ---------- the story ---------- */

let scene = 'build', began = 0, bites = 0, crumbs = [];
const BITES = 6;
const start = (name, now) => { scene = name; began = now; };

function rebuild() {
  cheese.forEach((c) => { c.here = false; c.late = -c.y * 24 + Math.random() * 320; });
  bites = 0;
}
function bite() {
  const bx = 3 + bites * 9, by = -9 - (bites % 3) * 7;
  for (const c of cheese) {
    const eaten = Math.hypot(c.x - bx, c.y - by) <= 11 + Math.random() * 1.5 || c.x < bx - 4;   // nothing left hanging behind
    if (!c.here || !eaten) continue;
    c.here = false;
    if (Math.random() < 0.16) crumbs.push({ x: left + c.x, y: ground + c.y - 1, vx: -Math.random() * 0.9, vy: -Math.random() * 1.3, colour: c.colour, life: 60 });
  }
  bites++;
}

function frame(now) {
  if (!began) { began = now; rebuild(); }
  const t = now - began;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = INK;
  ctx.fillRect(0, ground, W, 1);
  for (let x = 5; x < W; x += 23) ctx.fillRect(x, ground + 3 + (x % 4), 3, 1);

  for (const c of cheese) {
    let up = 0;
    if (scene === 'build') {
      if (t < c.late) continue;
      up = Math.max(0, Math.round((1 - (t - c.late) / 380) * 46));
      c.here = true;
    } else if (!c.here) continue;
    ctx.fillStyle = c.colour;
    ctx.fillRect(left + c.x, ground - 1 + c.y - up, 1, 1);
  }

  crumbs = crumbs.filter((c) => c.life-- > 0);
  for (const c of crumbs) {
    c.vy += 0.09; c.x += c.vx; c.y += c.vy;
    if (c.y > ground - 1) { c.y = ground - 1; c.vx = 0; }
    ctx.fillStyle = c.colour;
    ctx.fillRect(Math.round(c.x), Math.round(c.y), 1, 1);
  }

  const mouth = left - MW + 3 + Math.max(0, bites - 1) * 9;   // where it stands to eat
  if (scene === 'build' && t > 3400) start('enter', now);
  else if (scene === 'enter') {
    const x = -MW + t * 0.055;
    drawMouse(Math.min(x, mouth), Math.floor(t / 90), false);
    if (x >= mouth) start('eat', now);
  } else if (scene === 'eat') {
    if (t > 420) { if (bites < BITES) { bite(); began = now; } else start('leave', now); }
    drawMouse(mouth, Math.floor(t / 110), false);
  } else if (scene === 'leave') {
    const x = mouth - t * 0.045;
    drawMouse(x, Math.floor(t / 110), true, true);
    if (x < -MW - 8) { rebuild(); start('build', now); }
  }
  if (!calm) requestAnimationFrame(frame);
}

function fit() {
  const wide = canvas.clientWidth, tall = canvas.clientHeight, size = wide < 600 ? 3 : 4;
  W = canvas.width = Math.ceil(wide / size);
  H = canvas.height = Math.ceil(tall / size);
  canvas.style.height = `${H * size}px`;
  ground = H - 10;
  left = Math.round((W - CW) / 2);
}
fit();
addEventListener('resize', () => { fit(); if (calm) still(); });
function still() { scene = 'rest'; began = 1; frame(1); drawMouse(left - MW - 4, 0, null); }
if (calm) still(); else requestAnimationFrame(frame);

/* ---------- leaving: the screen fills up with cheese ---------- */

document.getElementById('scene').addEventListener('click', (ev) => {
  if (calm || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
  ev.preventDefault();
  const to = ev.currentTarget.href, size = 36;
  const c = Object.assign(document.createElement('canvas'), { id: 'burst', width: Math.ceil(innerWidth / size), height: Math.ceil(innerHeight / size) });
  c.style.imageRendering = 'pixelated';
  document.body.append(c);
  const x = c.getContext('2d'), spots = [];
  for (let i = 0; i < c.width * c.height; i++) spots.push([Math.random(), i % c.width, Math.floor(i / c.width)]);
  spots.sort((a, b) => a[0] - b[0]);
  const from = performance.now();
  let done = 0;
  (function fill(now) {
    const upTo = Math.min(spots.length, Math.ceil(((now - from) / 550) * spots.length));
    for (; done < upTo; done++) {
      x.fillStyle = [FRONT, FRONT, FRONT, TOP, HOLE][Math.floor(Math.random() * 5)];
      x.fillRect(spots[done][1], spots[done][2], 1, 1);
    }
    if (done < spots.length) requestAnimationFrame(fill); else location.href = to;
  })(from);
});
addEventListener('pageshow', () => document.getElementById('burst')?.remove());   // they pressed Back

/* ---------- plain text updates ---------- */

document.querySelectorAll('[data-text]').forEach(async (box) => {
  try {
    const r = await fetch(box.dataset.text);
    if (!r.ok) throw new Error(r.status);
    box.textContent = (await r.text()).trim();
  } catch { box.textContent = "This update didn't load. Refresh to try again."; }
});
