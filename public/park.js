// ---------- Park (bottom-left of the campus) ----------
// A lawn with gravel paths, the fountain in the middle, a duck pond, a swing,
// a picnic table, hedges around the edge and butterflies over the flowers.
//
// Loaded BEFORE app.js (app.js adds PARK_DECOR to its courtyard items), but
// the functions only run later, so they can use app.js globals (ctx, hash2...).

// World area of the park: left of the vertical walkway, below the horizontal one.
const PARK = { x: 0, y: 925, w: 1100, h: 875 };
const PARK_ENTRANCE_X = 575; // gap in the top hedge, lined up with the fountain

// Gravel paths: lists of points, drawn as thick lines with round corners.
const PARK_PATHS = [
  [{ x: 575, y: 925 }, { x: 575, y: 1260 }],                                        // entrance -> fountain
  [{ x: 660, y: 1345 }, { x: 820, y: 1360 }, { x: 960, y: 1340 }, { x: 1100, y: 1345 }], // fountain -> walkway
  [{ x: 520, y: 1415 }, { x: 440, y: 1480 }, { x: 390, y: 1545 }],                  // fountain -> pond
  [{ x: 635, y: 1415 }, { x: 720, y: 1520 }, { x: 800, y: 1600 }]                   // fountain -> picnic
];

const POND = { x: 240, y: 1575, rx: 165, ry: 100 };

const PARK_DECOR = [
  // hedges around the edge, with gaps for the entrance and the side path
  { type: 'hedge', x: 10, y: 935, w: 535, h: 22 },
  { type: 'hedge', x: 605, y: 935, w: 470, h: 22 },
  { type: 'hedge', x: 1075, y: 935, w: 22, h: 385 },
  { type: 'hedge', x: 1075, y: 1372, w: 22, h: 418 },
  { type: 'sign', x: 640, y: 985 },
  // around the fountain
  { type: 'fountain', x: 575, y: 1340, r: 80 },
  { type: 'flowers', x: 430, y: 1270, w: 30, h: 150 },
  { type: 'flowers', x: 720, y: 1240, w: 100, h: 26 },
  { type: 'bench', x: 430, y: 1140, w: 80, h: 26 },
  { type: 'bench', x: 640, y: 1165, w: 80, h: 26 },
  { type: 'lamp', x: 530, y: 1010 },
  { type: 'lamp', x: 620, y: 1010 },
  { type: 'lamp', x: 985, y: 1300 },
  // pond corner
  { type: 'pond', ...POND },
  { type: 'bench', x: 400, y: 1690, w: 80, h: 26 },
  { type: 'flowers', x: 60, y: 1715, w: 120, h: 26 },
  // playground + picnic
  { type: 'swing', x: 840, y: 1130, w: 130, h: 70 },
  { type: 'picnic', x: 830, y: 1600, w: 110, h: 70 },
  { type: 'flowers', x: 960, y: 1480, w: 26, h: 90 },
  // trees
  { type: 'tree', x: 90, y: 1040, r: 50 },
  { type: 'tree', x: 300, y: 1060, r: 44 },
  { type: 'tree', x: 60, y: 1330, r: 48 },
  { type: 'tree', x: 790, y: 1060, r: 40 },
  { type: 'tree', x: 1010, y: 1080, r: 42 },
  { type: 'tree', x: 620, y: 1745, r: 46 },
  { type: 'tree', x: 1010, y: 1745, r: 44 },
  { type: 'tree', x: 280, y: 1330, r: 36 }
];

// solid parts of park items (other types use the courtyard rules in app.js)
function parkObstacle(d) {
  if (d.type === 'pond') return { x: d.x - d.rx * 0.9, y: d.y - d.ry * 0.8, w: d.rx * 1.8, h: d.ry * 1.6 };
  if (d.type === 'sign') return { x: d.x - 4, y: d.y - 4, w: 8, h: 8 };
  if (d.type === 'swing') return { x: d.x, y: d.y + d.h - 14, w: d.w, h: 14 }; // the posts' feet
  return null;
}

// ---- ground: lawn + gravel, painted once into the ground texture ----
function paintPark(g) {
  paintLawn(g, PARK.w, PARK.h, PARK.x, PARK.y);
  PARK_PATHS.forEach((points) => {
    const line = () => {
      g.beginPath();
      points.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
    };
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = '#9c8a6a'; // darker edge
    g.lineWidth = 44;
    line(); g.stroke();
    g.strokeStyle = '#cdb98f'; // gravel
    g.lineWidth = 36;
    line(); g.stroke();
    // little stones along each segment, fixed by hash2 so they never move
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      for (let s = 0; s < len; s += 3) {
        const t = s / len;
        const r1 = hash2(a.x + s, a.y + i), r2 = hash2(a.y + s, a.x - i);
        if (r1 < 0.55) continue;
        const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len; // sideways
        const off = (r2 - 0.5) * 32;
        g.fillStyle = r1 > 0.8 ? '#a8966f' : '#e2d3ae';
        g.fillRect(Math.round(a.x + (b.x - a.x) * t + nx * off), Math.round(a.y + (b.y - a.y) * t + ny * off), 3, 3);
      }
    }
  });
}

// ---- drawing ----
function drawParkItem(d, ts) {
  const t = ts / 1000;

  if (d.type === 'pond') {
    // sandy shore, water, a lighter band, ripples, lily pads, reeds and ducks
    ctx.fillStyle = '#b9a47a';
    ctx.beginPath(); ctx.ellipse(d.x, d.y, d.rx + 10, d.ry + 9, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#3f86b5';
    ctx.beginPath(); ctx.ellipse(d.x, d.y, d.rx, d.ry, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#5aa3cf';
    ctx.beginPath(); ctx.ellipse(d.x - 12, d.y - 12, d.rx * 0.75, d.ry * 0.6, 0, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    ctx.beginPath(); ctx.ellipse(d.x, d.y, d.rx, d.ry, 0, 0, Math.PI * 2); ctx.clip();
    for (let i = 0; i < 5; i++) {
      const p = (t * 0.25 + i / 5) % 1;
      const cx = d.x + (hash2(i, 3) - 0.5) * d.rx * 1.2;
      const cy = d.y + (hash2(3, i) - 0.5) * d.ry * 1.1;
      ctx.strokeStyle = `rgba(220,240,255,${0.5 * (1 - p)})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.ellipse(cx, cy, 4 + p * 26, (4 + p * 26) * 0.45, 0, 0, Math.PI * 2); ctx.stroke();
    }
    // lily pads with a pink flower, bobbing
    [[-90, 30], [70, -40], [110, 45], [-30, -55]].forEach(([ox, oy], i) => {
      const bob = Math.sin(t * 1.3 + i) * 1.2;
      ctx.fillStyle = '#4f9a4a';
      ctx.beginPath(); ctx.arc(d.x + ox, d.y + oy + bob, 11, 0.3, Math.PI * 2 - 0.1); ctx.lineTo(d.x + ox, d.y + oy + bob); ctx.fill();
      if (i % 2 === 0) {
        ctx.fillStyle = '#f7a8c8';
        ctx.fillRect(d.x + ox - 3, d.y + oy + bob - 4, 6, 5);
      }
    });
    // two ducks swimming slow loops
    for (let i = 0; i < 2; i++) {
      const a = t * (0.18 + i * 0.05) + i * 3;
      const dx = d.x + Math.cos(a) * d.rx * (0.5 - i * 0.12);
      const dy = d.y + Math.sin(a) * d.ry * (0.45 - i * 0.1);
      const dir = -Math.sin(a) >= 0 ? 1 : -1; // which way it's heading
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath(); ctx.ellipse(dx - dir * 10, dy + 5, 10, 3, 0, 0, Math.PI * 2); ctx.fill(); // wake
      ctx.fillStyle = i ? '#8a6a4a' : '#ffffff';
      ctx.fillRect(Math.round(dx - 8), Math.round(dy - 4), 14, 8);                 // body
      ctx.fillStyle = i ? '#2e7d4f' : '#f2f2f2';
      ctx.fillRect(Math.round(dx + dir * 4 - 3), Math.round(dy - 11), 7, 7);        // head
      ctx.fillStyle = '#f39c12';
      ctx.fillRect(Math.round(dx + dir * 9 - (dir < 0 ? 3 : 0)), Math.round(dy - 8), 3, 2); // beak
      ctx.fillStyle = '#1b2333';
      ctx.fillRect(Math.round(dx + dir * 5), Math.round(dy - 9), 1, 1);             // eye
    }
    ctx.restore();
    // reeds on the shore, swaying
    for (let i = 0; i < 9; i++) {
      const ang = Math.PI * (0.62 + i * 0.05);
      const bx = d.x + Math.cos(ang) * (d.rx + 4), by = d.y + Math.sin(ang) * (d.ry + 4);
      const sway = Math.sin(t * 1.6 + i) * 2;
      ctx.strokeStyle = '#5f7f3a';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + sway, by - 16 - (i % 3) * 4); ctx.stroke();
      ctx.fillStyle = '#7a5230';
      ctx.fillRect(Math.round(bx + sway - 1), Math.round(by - 20 - (i % 3) * 4), 3, 6);
    }
    return;
  }

  if (d.type === 'hedge') {
    groundShadow(d.x + d.w / 2, d.y + d.h + 2, d.w / 2, 5);
    ctx.fillStyle = '#35592e';
    ctx.fillRect(d.x, d.y + 4, d.w, d.h - 4);
    // round bushy bumps along the hedge
    const along = d.w > d.h;
    const len = along ? d.w : d.h;
    for (let s = 8; s < len; s += 16) {
      const sway = Math.sin(t * 1.2 + s * 0.1 + d.x) * 0.8;
      const cx = along ? d.x + s + sway : d.x + d.w / 2 + sway;
      const cy = along ? d.y + d.h / 2 : d.y + s;
      ctx.fillStyle = '#467339';
      ctx.beginPath(); ctx.arc(cx, cy, 11, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#5b8c47';
      ctx.beginPath(); ctx.arc(cx - 3, cy - 3, 5, 0, Math.PI * 2); ctx.fill();
    }
    return;
  }

  if (d.type === 'sign') {
    groundShadow(d.x + 6, d.y + 2, 14, 4);
    ctx.fillStyle = '#6b4a2e';
    ctx.fillRect(d.x - 2, d.y - 34, 4, 36);
    ctx.fillStyle = '#9b6b3f';
    ctx.fillRect(d.x - 40, d.y - 52, 80, 22);
    ctx.fillStyle = '#7a5230';
    ctx.fillRect(d.x - 40, d.y - 32, 80, 2);
    ctx.fillStyle = '#fff6df';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('🌳 Công viên', d.x, d.y - 37);
    return;
  }

  if (d.type === 'swing') {
    // A-frame posts, top bar, two seats swinging on ropes (opposite timing)
    groundShadow(d.x + d.w / 2, d.y + d.h, d.w / 2 + 6, 6);
    ctx.fillStyle = '#c0392b';
    ctx.fillRect(d.x, d.y, 8, d.h);
    ctx.fillRect(d.x + d.w - 8, d.y, 8, d.h);
    ctx.fillStyle = '#e74c3c';
    ctx.fillRect(d.x, d.y, d.w, 7);
    [0.3, 0.7].forEach((pos, i) => {
      const swingAngle = Math.sin(t * 2.2 + i * Math.PI) * 0.35;
      const topX = d.x + d.w * pos;
      const len = d.h - 22;
      const seatX = topX + Math.sin(swingAngle) * len * 0.6;
      const seatY = d.y + 7 + Math.cos(swingAngle) * len;
      ctx.strokeStyle = '#6b6259';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(topX - 8, d.y + 7); ctx.lineTo(seatX - 9, seatY);
      ctx.moveTo(topX + 8, d.y + 7); ctx.lineTo(seatX + 9, seatY);
      ctx.stroke();
      ctx.fillStyle = '#f1c40f';
      ctx.fillRect(Math.round(seatX - 11), Math.round(seatY - 2), 22, 6);
    });
    return;
  }

  if (d.type === 'picnic') {
    groundShadow(d.x + d.w / 2, d.y + d.h + 3, d.w / 2 + 4, 7);
    // benches on both long sides, the table top in the middle
    ctx.fillStyle = '#7a5230';
    ctx.fillRect(d.x, d.y, d.w, 12);
    ctx.fillRect(d.x, d.y + d.h - 12, d.w, 12);
    ctx.fillStyle = '#a0673f';
    ctx.fillRect(d.x + 6, d.y + 16, d.w - 12, d.h - 32);
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    for (let x = d.x + 6 + 18; x < d.x + d.w - 6; x += 18) ctx.fillRect(x, d.y + 16, 2, d.h - 32);
    // a checked cloth and a basket
    ctx.fillStyle = '#e74c3c';
    ctx.fillRect(d.x + 30, d.y + 22, 44, 26);
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) if ((i + j) % 2) ctx.fillRect(d.x + 30 + i * 11, d.y + 22 + j * 9, 11, 8);
    ctx.fillStyle = '#c58b4a';
    ctx.fillRect(d.x + 44, d.y + 28, 16, 12);
    ctx.fillStyle = '#8a5a2b';
    ctx.fillRect(d.x + 46, d.y + 24, 12, 3);
    return;
  }
}

// Butterflies fluttering around the park's flower beds, drawn above people.
function drawButterflies(ts) {
  const t = ts / 1000;
  const beds = PARK_DECOR.filter((d) => d.type === 'flowers');
  beds.forEach((bed, n) => {
    for (let i = 0; i < 2; i++) {
      const k = n * 2 + i;
      const cx = bed.x + bed.w / 2 + Math.sin(t * 0.7 + k) * (bed.w / 2 + 25);
      const cy = bed.y + bed.h / 2 + Math.sin(t * 1.1 + k * 2) * (bed.h / 2 + 20) - 18;
      if (cx < camera.x - 20 || cx > camera.x + viewW() + 20 || cy < camera.y - 20 || cy > camera.y + viewH() + 20) continue;
      const flap = Math.abs(Math.sin(t * 14 + k)); // wings open and close
      ctx.fillStyle = ['#f39c12', '#e84393', '#74b9ff', '#fdcb6e'][k % 4];
      ctx.fillRect(Math.round(cx - 1 - 4 * flap), Math.round(cy - 3), Math.max(1, Math.round(4 * flap)), 5);
      ctx.fillRect(Math.round(cx + 1), Math.round(cy - 3), Math.max(1, Math.round(4 * flap)), 5);
      ctx.fillStyle = '#2d3436';
      ctx.fillRect(Math.round(cx - 1), Math.round(cy - 3), 2, 6);
    }
  });
}
