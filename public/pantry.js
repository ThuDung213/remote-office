// ---------- Food & drinks ----------
// Walk up to the coffee counter (Sảnh chính) or the pantry (Góc thư giãn),
// press E, pick something from the menu, wait while it's made, then your
// character holds it and takes a sip / bite now and then. Everyone sees it.
//
// Loaded after app.js; uses its globals (myPos, socket, ZONES, ctx, ...).

const MENUS = {
  coffee: {
    title: '☕ Quầy cà phê',
    items: [
      { id: 'espresso', icon: '☕', name: 'Espresso', seconds: 3, hot: true, enjoy: 60, verb: 'Đang pha' },
      { id: 'ca-phe-sua-da', icon: '🧋', name: 'Cà phê sữa đá', seconds: 4, enjoy: 180, verb: 'Đang pha' },
      { id: 'bac-xiu', icon: '🥛', name: 'Bạc xỉu', seconds: 4, enjoy: 180, verb: 'Đang pha' },
      { id: 'cappuccino', icon: '☕', name: 'Cappuccino', seconds: 5, hot: true, enjoy: 150, verb: 'Đang đánh sữa' },
      { id: 'tra-dao', icon: '🍹', name: 'Trà đào cam sả', seconds: 4, enjoy: 180, verb: 'Đang pha' },
      { id: 'tra-xanh', icon: '🍵', name: 'Trà xanh nóng', seconds: 3, hot: true, enjoy: 150, verb: 'Đang pha' },
      { id: 'nuoc-loc', icon: '💧', name: 'Nước lọc', seconds: 1, enjoy: 45, verb: 'Đang rót' }
    ]
  },
  pantry: {
    title: '🍪 Pantry',
    items: [
      { id: 'banh-quy', icon: '🍪', name: 'Bánh quy', seconds: 1, enjoy: 45, verb: 'Đang lấy' },
      { id: 'banh-ngot', icon: '🍰', name: 'Bánh kem', seconds: 2, enjoy: 120, verb: 'Đang cắt bánh' },
      { id: 'banh-mi', icon: '🥐', name: 'Bánh sừng bò', seconds: 3, hot: true, enjoy: 90, verb: 'Đang hâm nóng' },
      { id: 'mi-ly', icon: '🍜', name: 'Mì ly', seconds: 6, hot: true, enjoy: 240, verb: 'Đang nấu mì' },
      { id: 'trai-cay', icon: '🍎', name: 'Trái cây', seconds: 1, enjoy: 90, verb: 'Đang lấy' },
      { id: 'sua-chua', icon: '🍨', name: 'Sữa chua', seconds: 1, enjoy: 90, verb: 'Đang lấy' },
      { id: 'tra-sua', icon: '🧋', name: 'Trà sữa', seconds: 3, enjoy: 240, verb: 'Đang lắc' },
      { id: 'nuoc-ngot', icon: '🥤', name: 'Nước ngọt', seconds: 1, enjoy: 120, verb: 'Đang lấy' }
    ]
  }
};
const MENU_ITEMS = Object.fromEntries(
  Object.values(MENUS).flatMap((m) => m.items.map((it) => [it.id, it]))
);
// seconds = time to make it, enjoy = time to eat / drink it
function formatDuration(sec) {
  sec = Math.max(0, Math.ceil(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return m ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}
let finishedBubble = null; // { icon, until } - "Hết rồi 😋" for a moment

// Counters you can order from. rect is in image pixels of that zone's picture.
const STATIONS = [
  { id: 'coffee', zoneId: 'main', menu: 'coffee', rect: { l: 825, t: 655, r: 1292, b: 910 } },
  { id: 'pantry', zoneId: 'lounge', menu: 'pantry', rect: { l: 1068, t: 22, r: 1530, b: 192 } }
];

// the station rectangle in world coordinates
function stationWorldRect(st) {
  const zone = ZONES.find((z) => z.id === st.zoneId);
  const k = zone.scale || 1;
  return { x: zone.x + st.rect.l * k, y: zone.y + st.rect.t * k, w: (st.rect.r - st.rect.l) * k, h: (st.rect.b - st.rect.t) * k };
}

// how far I am from the closest edge of a counter (0 = touching)
function distanceToStation(st) {
  const r = stationWorldRect(st);
  const dx = Math.max(r.x - myPos.x, 0, myPos.x - (r.x + r.w));
  const dy = Math.max(r.y - myPos.y, 0, myPos.y - (r.y + r.h));
  return Math.hypot(dx, dy);
}

function stationNearMe() {
  let best = null, bestDist = 30;
  STATIONS.forEach((st) => {
    const d = distanceToStation(st);
    if (d < bestDist) { best = st; bestDist = d; }
  });
  return best && { station: best, dist: bestDist };
}

// ---- my order ----
// myItem: { id, station, stage: 'making' | 'ready', start, readyAt, until }
let myItem = null;
let menuOpenFor = null; // station while the menu is showing

function sendItem() {
  if (socket) socket.emit('set-item', myItem ? { id: myItem.id, station: myItem.station, stage: myItem.stage } : null);
  refreshItemHud();
}

function orderItem(station, item) {
  closeMenu();
  const now = performance.now();
  myItem = { id: item.id, station: station.id, stage: 'making', start: now, readyAt: now + item.seconds * 1000 };
  sendItem();
}

function finishItem() {
  myItem = null;
  sendItem();
}

// called every frame from the game loop
function updateMyItem(now) {
  if (!myItem) return;
  if (myItem.stage === 'making') {
    // walking away cancels the order, like leaving the queue
    const st = STATIONS.find((s) => s.id === myItem.station);
    if (distanceToStation(st) > 60) return finishItem();
    refreshItemHud(); // progress bar
    if (now >= myItem.readyAt) {
      myItem.stage = 'ready';
      myItem.enjoyStart = now;
      myItem.until = now + MENU_ITEMS[myItem.id].enjoy * 1000;
      sendItem();
    }
  } else if (now >= myItem.until) {
    // all gone: show a happy bubble for 2.5 s
    finishedBubble = { icon: MENU_ITEMS[myItem.id].icon, until: now + 2500 };
    finishItem();
  } else {
    refreshItemHud(); // countdown text + bar
  }
}

// ---- menu window ----
function openMenu(station) {
  const menu = MENUS[station.menu];
  menuOpenFor = station;
  keys = {}; // stop walking
  const modal = document.getElementById('menu-modal');
  document.getElementById('menu-title').textContent = menu.title;
  const grid = document.getElementById('menu-items');
  grid.innerHTML = '';
  menu.items.forEach((item, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'menu-item';
    btn.innerHTML = `<span class="menu-key">${i + 1}</span><span class="menu-icon"></span><span class="menu-name"></span><span class="menu-time"></span>`;
    btn.querySelector('.menu-icon').textContent = item.icon;
    btn.querySelector('.menu-name').textContent = item.name;
    btn.querySelector('.menu-time').innerHTML = '';
    btn.querySelector('.menu-time').append(
      `${item.hot ? '🔥 ' : ''}làm ${item.seconds}s`, document.createElement('br'), `⏱ ${formatDuration(item.enjoy)}`
    );
    btn.addEventListener('click', () => orderItem(station, item));
    grid.appendChild(btn);
  });
  modal.classList.remove('hidden');
}

function closeMenu() {
  menuOpenFor = null;
  document.getElementById('menu-modal').classList.add('hidden');
}

function initPantry() {
  document.getElementById('menu-close').addEventListener('click', closeMenu);
  document.getElementById('item-done').addEventListener('click', finishItem);
  window.addEventListener('keydown', (e) => {
    if (!menuOpenFor) return;
    if (e.key === 'Escape') return closeMenu();
    const n = parseInt(e.key, 10); // number keys pick an item
    const items = MENUS[menuOpenFor.menu].items;
    if (n >= 1 && n <= items.length) orderItem(menuOpenFor, items[n - 1]);
  });
}

// small bar under the zoom buttons: what I'm holding + "Xong" button
function refreshItemHud() {
  const hud = document.getElementById('item-hud');
  if (!myItem) return hud.classList.add('hidden');
  const item = MENU_ITEMS[myItem.id];
  const now = performance.now();
  hud.classList.remove('hidden');
  let text, left;
  if (myItem.stage === 'making') {
    text = `${item.verb} ${item.name}…`;
    left = 1 - Math.min(1, (now - myItem.start) / (myItem.readyAt - myItem.start)); // bar fills up
  } else {
    const remaining = (myItem.until - now) / 1000;
    text = `${item.icon} ${item.name} · còn ${formatDuration(remaining)}`;
    left = remaining / item.enjoy; // bar empties as you eat/drink
  }
  const textEl = document.getElementById('item-hud-text');
  if (textEl.textContent !== text) textEl.textContent = text;
  const bar = document.getElementById('item-hud-bar');
  bar.style.width = `${Math.round((myItem.stage === 'making' ? 1 - left : left) * 100)}%`;
  bar.classList.toggle('making', myItem.stage === 'making');
  document.getElementById('item-done').textContent = myItem.stage === 'making' ? 'Huỷ' : 'Xong';
}

// ---- drawing ----
// the item a person holds, or the "being made" bubble. World coordinates.
function drawHeldItem(x, feetY, headTop, facing, sitting, itemState, isMe) {
  if (isMe && !itemState && finishedBubble) {
    if (performance.now() > finishedBubble.until) { finishedBubble = null; return; }
    const y = headTop - 34;
    ctx.font = 'bold 11px sans-serif';
    const text = `Hết rồi ${finishedBubble.icon} 😋`;
    const w = ctx.measureText(text).width + 16;
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    roundRect(ctx, x - w / 2, y - 12, w, 22, 11);
    ctx.fill();
    ctx.fillStyle = '#1b2333';
    ctx.textAlign = 'center';
    ctx.fillText(text, x, y + 3);
    return;
  }
  if (!itemState) return;
  const item = MENU_ITEMS[itemState.id];
  if (!item) return;
  const t = performance.now() / 1000;

  if (itemState.stage === 'making') {
    // bubble above the name: icon + progress (mine) or animated dots (others)
    const y = headTop - 34;
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    roundRect(ctx, x - 26, y - 12, 52, 22, 11);
    ctx.fill();
    ctx.strokeStyle = 'rgba(27,35,51,0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(item.icon, x - 12, y + 4);
    if (isMe && myItem) {
      const p = Math.min(1, (performance.now() - myItem.start) / (myItem.readyAt - myItem.start));
      ctx.fillStyle = '#e3e7ee';
      ctx.fillRect(x - 2, y - 3, 22, 5);
      ctx.fillStyle = '#2ecc71';
      ctx.fillRect(x - 2, y - 3, 22 * p, 5);
    } else {
      ctx.fillStyle = '#1b2333';
      const dots = Math.floor(t * 3) % 4;
      for (let i = 0; i < dots; i++) ctx.fillRect(x + i * 6, y, 3, 3);
    }
    return;
  }

  if (facing === 'up') return; // held in front of the body, hidden from behind
  // every 5 seconds, lift it to the mouth for a moment
  const phase = (t + (x % 7)) % 5;
  const sipping = phase < 0.7;
  const side = facing === 'left' ? -1 : 1;
  const hx = x + side * (facing === 'down' ? 14 : 12);
  const hy = sipping ? feetY - 42 + (sitting ? 6 : 0) : feetY - 22 + (sitting ? 6 : 0);
  const ix = sipping ? x + side * 7 : hx;
  // my own item gets a bit smaller as it runs out (others: full size)
  let size = 17;
  if (isMe && myItem && myItem.until) size = 12 + 5 * Math.max(0, (myItem.until - performance.now()) / (MENU_ITEMS[myItem.id].enjoy * 1000));
  ctx.font = `${Math.round(size)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText(item.icon, ix, hy + 5);
  if (item.hot && !sipping) {
    // two wisps of steam rising and fading, like the coffee machine's
    for (let i = 0; i < 2; i++) {
      const p = (t * 0.8 + i / 2) % 1;
      ctx.fillStyle = `rgba(255,255,255,${0.8 * (1 - p)})`;
      ctx.fillRect(Math.round(ix - 2 + i * 4 + Math.sin(t * 3 + i) * 1.5), Math.round(hy - 8 - p * 10), 2, 2);
    }
  }
}

// the counter shows it's busy: steam puffs over it while someone's order is being made
function drawStationsBusy(ts) {
  const t = ts / 1000;
  STATIONS.forEach((st) => {
    const busy = Object.values(usersInRoom).some((u) => {
      const it = u.id === myId ? myItem : u.item;
      return it && it.station === st.id && it.stage === 'making';
    });
    if (!busy) return;
    const r = stationWorldRect(st);
    const cx = r.x + (st.id === 'coffee' ? r.w * 0.12 : r.w * 0.33); // coffee machine / microwave
    const cy = r.y + (st.id === 'coffee' ? r.h * 0.2 : r.h * 0.3);
    for (let i = 0; i < 4; i++) {
      const p = (t * 0.7 + i / 4) % 1;
      ctx.fillStyle = `rgba(255,255,255,${0.75 * (1 - p)})`;
      ctx.beginPath();
      ctx.arc(cx + Math.sin(t * 2 + i) * 4, cy - p * 26, 2 + p * 3, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}
