// ---------- Touch controls: using the office on a phone ----------
// On a computer you walk with W/A/S/D and press E to sit down or order a
// coffee. A phone has no keyboard, so the same two things are done with a
// finger instead:
//
//   tap a spot on the map  -> walk there by yourself
//   press and drag         -> steer, like a little joystick
//   the (E) button         -> sit down / order / open a door, when near one
//   two fingers            -> pinch to zoom
//
// All of it works with a mouse too, so nothing here is phone-only.
//
// Loaded after app.js; uses its globals (myPos, camera, zoom, SPEED, ...).

const TAP_MS = 400;        // longer than this and it's a drag, not a tap
const DRAG_START = 12;     // px of movement before a press becomes steering
const ARRIVED = 10;        // close enough to the tapped spot to stop
const STUCK_MS = 700;      // walking but getting nowhere: give up on the target

let walkTarget = null;     // { x, y } in world coordinates, from a tap
let steer = null;          // { dx, dy } unit vector, while dragging
const pointers = new Map(); // live fingers on the map, for pinch-to-zoom
let press = null;          // the finger that might become a tap or a drag
let pinchStart = null;     // { dist, zoom }
let stuckSince = 0;
let lastWalkPos = null;

// Where on the map (in world coordinates) did they touch?
// draw() does: scale(zoom) then translate(-camera), so screen = (world - camera) * zoom.
function screenToWorld(clientX, clientY) {
  const box = document.getElementById('map').getBoundingClientRect();
  return {
    x: camera.x + (clientX - box.left) / zoom,
    y: camera.y + (clientY - box.top) / zoom
  };
}

// Called every frame from updateMovement when no key is being held.
// Returns how far to move this frame, or null to stand still.
function touchMove() {
  if (steer) return { dx: steer.dx * SPEED, dy: steer.dy * SPEED };
  if (!walkTarget) return null;
  const dx = walkTarget.x - myPos.x;
  const dy = walkTarget.y - myPos.y;
  const dist = Math.hypot(dx, dy);
  if (dist < ARRIVED) { walkTarget = null; return null; }
  // Walking into a wall would mean shuffling on the spot forever, so give up
  // on the target if we stop making progress.
  const now = performance.now();
  if (!lastWalkPos || Math.hypot(myPos.x - lastWalkPos.x, myPos.y - lastWalkPos.y) > 1) {
    lastWalkPos = { x: myPos.x, y: myPos.y };
    stuckSince = now;
  } else if (now - stuckSince > STUCK_MS) {
    cancelWalk();
    return null;
  }
  // slow down over the last few pixels so we don't overshoot and jitter
  const step = Math.min(SPEED, dist);
  return { dx: (dx / dist) * step, dy: (dy / dist) * step };
}

function cancelWalk() {
  walkTarget = null;
  lastWalkPos = null;
}

// The ring that shows where you tapped, fading out as you get there.
function drawWalkTarget() {
  if (!walkTarget) return;
  const t = (performance.now() % 900) / 900;
  ctx.save();
  ctx.globalAlpha = 0.5 * (1 - t);
  ctx.strokeStyle = '#4f8cff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(walkTarget.x, walkTarget.y, 6 + t * 16, (6 + t * 16) * 0.5, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function initTouch() {
  const map = document.getElementById('map');
  map.style.touchAction = 'none'; // we handle the gestures, don't scroll the page

  map.addEventListener('pointerdown', (e) => {
    if (menuOpenFor || dialogOpen() || meetingView) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // Keep getting moves even if the finger slides off the canvas. Not every
    // browser will give us the capture, and refusing it must not stop the rest.
    try { map.setPointerCapture(e.pointerId); } catch (err) {}
    if (pointers.size === 2) {
      // a second finger: this is a pinch, not a walk
      press = null;
      steer = null;
      const [a, b] = [...pointers.values()];
      pinchStart = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: zoomTarget };
      return;
    }
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now(), dragging: false };
  });

  map.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX; p.y = e.clientY;

    if (pinchStart && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchStart.dist > 0) setZoom(pinchStart.zoom * (dist / pinchStart.dist));
      return;
    }
    if (!press || press.id !== e.pointerId) return;

    const dx = e.clientX - press.x;
    const dy = e.clientY - press.y;
    const far = Math.hypot(dx, dy);
    if (!press.dragging && far < DRAG_START) return;
    // far enough from where the finger went down: steer in that direction
    press.dragging = true;
    cancelWalk();
    steer = { dx: dx / far, dy: dy / far };
  });

  function release(e) {
    const had = pointers.delete(e.pointerId);
    if (!had) return;
    if (pointers.size < 2) pinchStart = null;
    if (!press || press.id !== e.pointerId) return;
    const quick = performance.now() - press.at < TAP_MS;
    if (!press.dragging && quick) {
      // a tap: walk over there
      walkTarget = screenToWorld(e.clientX, e.clientY);
      lastWalkPos = null;
      stuckSince = performance.now();
      if (mySeat) standUp(); // tapping somewhere else means "get up and go"
    }
    press = null;
    steer = null;
  }
  map.addEventListener('pointerup', release);
  map.addEventListener('pointercancel', release);

  // the on-screen (E): same thing the E key does
  document.getElementById('touch-action').addEventListener('click', () => {
    cancelWalk();
    interact();
  });

  // pressing a walking key takes over from the finger
  window.addEventListener('keydown', (e) => {
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(e.key.toLowerCase())) {
      cancelWalk();
      steer = null;
    }
  });
}

// Show the (E) button only when there is actually something to press it for,
// and say what it would do. Called once a frame from the main loop.
let actionLabel = '';
function updateTouchAction() {
  const btn = document.getElementById('touch-action');
  let label = '';
  if (menuOpenFor || dialogOpen() || meetingView) label = '';
  else if (mySeat) label = '🧍 Stand up';
  else {
    const near = typeof stationNearMe === 'function' ? stationNearMe() : null;
    const seat = seatNearMe();
    if (near) label = MENUS[near.station.menu].title; // "☕ Coffee bar"
    else if (seat) label = '🪑 Sit down';
  }
  if (label === actionLabel) return; // don't touch the DOM every frame
  actionLabel = label;
  btn.classList.toggle('hidden', !label);
  if (label) btn.textContent = label;
}

// True on a device with a touchscreen and no mouse: a phone or a tablet.
// Used for wording the on-screen tips ("press E" means nothing there).
function touchOnly() {
  return window.matchMedia('(hover: none) and (pointer: coarse)').matches;
}
