// ---------- Private areas ----------
// Used by BOTH the browser (<script>) and the server (require), so the rules
// for who can hear whom are exactly the same on both sides.
//
// The rule:
//  - both people inside the same private area -> connected, however far apart
//  - one inside, one outside (or in another private area) -> never connected,
//    even standing right next to each other through the wall
//  - both outside every private area -> connected when close (proximity)
(function (root) {
  const PRIVATE_AREAS = [
    { id: 'meeting-a', label: 'Meeting Room A', x: 1250, y: 150, w: 280, h: 420 },
    { id: 'meeting-b', label: 'Meeting Room B', x: 1560, y: 150, w: 280, h: 420 },
    { id: 'meeting-c', label: 'Meeting Room C', x: 1870, y: 150, w: 280, h: 420 }
  ];

  function privateAreaAt(x, y) {
    return PRIVATE_AREAS.find((a) => x >= a.x && x < a.x + a.w && y >= a.y && y < a.y + a.h) || null;
  }

  // can these two people ({ x, y }) see and hear each other?
  function canTalk(a, b, radius) {
    const areaA = privateAreaAt(a.x, a.y);
    const areaB = privateAreaAt(b.x, b.y);
    if (areaA || areaB) return !!areaA && !!areaB && areaA.id === areaB.id;
    return Math.hypot(a.x - b.x, a.y - b.y) < radius;
  }

  const api = { PRIVATE_AREAS, privateAreaAt, canTalk };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(this);
