// ---------- Characters ----------
// Little pixel-art people, drawn with code instead of sprite images.
//
// How to read the drawing code: everything is measured in "units" on a small
// grid, with (0, 0) at the point between the feet and y going UP as negative.
// One unit = CHAR_PIXEL screen pixels, so px(-6, -29, 12, 12) is a 12x12 block
// (the head) whose top-left corner is 6 units left and 29 units up from the feet.
// Drawing on a grid like this is what makes it look like pixel art.

const CHAR_PIXEL = 2;
const CHAR_HEIGHT_UNITS = 31; // feet to top of hair

// Choices shown on the join screen. A "look" is one pick from each list.
const CHARACTER_OPTIONS = {
  skin: ['#ffe0c2', '#f5c9a0', '#e0a878', '#b97c50', '#8d5a3b', '#5c3a24'],
  hairStyle: ['short', 'long', 'bun', 'curly', 'spiky', 'cap', 'bald'],
  hairColor: ['#2b1d16', '#5a3825', '#a0522d', '#d9a441', '#e8d8b0', '#c0392b', '#6c5ce7', '#95a5a6'],
  shirt: ['#4f8cff', '#ff6b6b', '#2ecc71', '#f1c40f', '#9b59b6', '#1abc9c', '#e67e22', '#ecf0f1', '#34495e'],
  pants: ['#2c3e50', '#1b2333', '#5d4037', '#7f8c8d', '#3b5b92', '#c8b08a']
};
const HAIR_STYLE_NAMES = {
  short: 'Ngắn', long: 'Dài', bun: 'Búi', curly: 'Xoăn', spiky: 'Dựng', cap: 'Mũ lưỡi trai', bald: 'Trọc'
};

// Ready-made characters to pick from.
const CHARACTER_PRESETS = [
  { skin: '#ffe0c2', hairStyle: 'short', hairColor: '#2b1d16', shirt: '#4f8cff', pants: '#2c3e50', glasses: false },
  { skin: '#f5c9a0', hairStyle: 'long', hairColor: '#5a3825', shirt: '#ff6b6b', pants: '#1b2333', glasses: false },
  { skin: '#e0a878', hairStyle: 'bun', hairColor: '#2b1d16', shirt: '#2ecc71', pants: '#c8b08a', glasses: true },
  { skin: '#8d5a3b', hairStyle: 'curly', hairColor: '#2b1d16', shirt: '#f1c40f', pants: '#3b5b92', glasses: false },
  { skin: '#ffe0c2', hairStyle: 'spiky', hairColor: '#d9a441', shirt: '#9b59b6', pants: '#2c3e50', glasses: false },
  { skin: '#b97c50', hairStyle: 'cap', hairColor: '#c0392b', shirt: '#ecf0f1', pants: '#5d4037', glasses: false },
  { skin: '#f5c9a0', hairStyle: 'long', hairColor: '#e8d8b0', shirt: '#1abc9c', pants: '#7f8c8d', glasses: true },
  { skin: '#5c3a24', hairStyle: 'bald', hairColor: '#2b1d16', shirt: '#e67e22', pants: '#1b2333', glasses: true }
];

// Accept only known values, so a bad or missing look can't break drawing.
function sanitizeLook(look) {
  const base = CHARACTER_PRESETS[0];
  if (!look || typeof look !== 'object') return { ...base };
  const pick = (key) => (CHARACTER_OPTIONS[key].includes(look[key]) ? look[key] : base[key]);
  return {
    skin: pick('skin'), hairStyle: pick('hairStyle'), hairColor: pick('hairColor'),
    shirt: pick('shirt'), pants: pick('pants'), glasses: !!look.glasses
  };
}

// Mix a colour toward black, for shading (amount 0..1).
function darker(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => Math.round(c * (1 - amount));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

// Draw one character.
//  c      canvas context      x, feetY  where the feet touch the ground
//  anim   { facing, legOffset, bodyBob, sitting, typing }
function drawCharacter(c, x, feetY, look, anim) {
  look = sanitizeLook(look);
  const facing = anim.facing || 'down';
  const side = facing === 'left' || facing === 'right';
  const flip = facing === 'left' ? -1 : 1; // left = right view, mirrored
  const P = CHAR_PIXEL;
  const ox = Math.round(x);
  // sitting lowers the body a little; walking/breathing bobs it up
  const oy = Math.round(feetY + (anim.sitting ? 3 * P : 0) - (anim.bodyBob || 0));
  // legOffset is in screen px (about -4..4); turn it into whole units
  const step = Math.round((anim.legOffset || 0) / 2);

  // a block on the unit grid; mirrored for the left view
  function px(ux, uy, uw, uh, color) {
    const rx = side && flip < 0 ? -(ux + uw) : ux;
    c.fillStyle = color;
    c.fillRect(ox + rx * P, oy + uy * P, uw * P, uh * P);
  }

  const shirtDark = darker(look.shirt, 0.2);
  const pantsDark = darker(look.pants, 0.25);
  const skinDark = darker(look.skin, 0.12);
  const shoe = '#2a2a2e';

  // ---- legs ----
  if (!anim.sitting) {
    if (side) {
      // one leg forward, one back, swapping as you walk
      px(-2 + step, -8, 3, 6, pantsDark);
      px(-2 + step, -2, 4, 2, shoe);
      px(-1 - step, -8, 3, 6, look.pants);
      px(-1 - step, -2, 4, 2, shoe);
    } else {
      // lift one foot, then the other
      const liftL = Math.max(0, step), liftR = Math.max(0, -step);
      px(-4, -8, 3, 6 - liftL, look.pants);
      px(-4, -2 - liftL, 3, 2, shoe);
      px(1, -8, 3, 6 - liftR, look.pants);
      px(1, -2 - liftR, 3, 2, shoe);
    }
  } else if (facing === 'down') {
    // knees pointing at you
    px(-4, -8, 3, 3, look.pants);
    px(1, -8, 3, 3, look.pants);
  } else if (side) {
    px(-1, -9, 6, 3, look.pants); // thigh forward
  }

  // ---- body ----
  const armSwing = anim.sitting ? 0 : -step; // arms swing opposite to legs
  if (side) {
    px(-4, -17, 8, 9, look.shirt);
    px(-4, -9, 8, 1, pantsDark); // belt
    px(-3, -17, 3, 8, shirtDark); // far side in shade
    if (!anim.typing) {
      px(-1 + armSwing, -16, 3, 6, shirtDark);
      px(-1 + armSwing, -10, 3, 2, look.skin);
    } else {
      px(1, -14, 5, 2, shirtDark); // arm reaching to the keyboard
      px(6, -14 - (Math.sin(performance.now() / 90) > 0 ? 1 : 0), 2, 2, look.skin);
    }
  } else {
    px(-5, -17, 10, 9, look.shirt);
    px(-5, -9, 10, 1, pantsDark);
    px(-5, -11, 10, 2, shirtDark);
    if (facing === 'down') px(-1, -17, 2, 1, skinDark); // neck
    if (!anim.typing) {
      px(-7, -16 + armSwing, 2, 6, shirtDark);
      px(-7, -10 + armSwing, 2, 2, look.skin);
      px(5, -16 - armSwing, 2, 6, shirtDark);
      px(5, -10 - armSwing, 2, 2, look.skin);
    } else {
      // hands up on the keyboard, tapping in turns
      const tap = Math.sin(performance.now() / 90) > 0;
      px(-7, -16, 2, 4, shirtDark);
      px(5, -16, 2, 4, shirtDark);
      px(-6, -19 - (tap ? 1 : 0), 2, 2, look.skin);
      px(4, -19 - (tap ? 0 : 1), 2, 2, look.skin);
    }
  }

  // ---- head ----
  if (side) {
    px(-5, -29, 11, 12, look.skin);
    px(-5, -18, 11, 1, skinDark);
    px(6, -23, 1, 2, look.skin); // nose
  } else {
    px(-6, -29, 12, 12, look.skin);
    px(-6, -18, 12, 1, skinDark);
  }

  // ---- face (not visible from behind) ----
  if (facing === 'down') {
    px(-3, -24, 1, 2, '#1b2333');
    px(2, -24, 1, 2, '#1b2333');
    px(-1, -20, 2, 1, '#c0765a');
    px(-5, -21, 2, 1, 'rgba(255,120,120,0.35)'); // cheeks
    px(3, -21, 2, 1, 'rgba(255,120,120,0.35)');
    if (look.glasses) {
      px(-4, -25, 3, 3, '#1b2333');
      px(1, -25, 3, 3, '#1b2333');
      px(-1, -25, 2, 1, '#1b2333');
      px(-3, -24, 1, 1, '#cfe8ff');
      px(2, -24, 1, 1, '#cfe8ff');
    }
  } else if (side) {
    px(3, -24, 1, 2, '#1b2333');
    px(4, -20, 1, 1, '#c0765a');
    if (look.glasses) {
      px(1, -25, 5, 1, '#1b2333');
      px(2, -24, 3, 2, '#1b2333');
      px(3, -24, 1, 1, '#cfe8ff');
    }
  }

  drawHair(px, look, facing);
}

function drawHair(px, look, facing) {
  const h = look.hairColor;
  const hl = 'rgba(255,255,255,0.18)'; // highlight
  const style = look.hairStyle;
  if (style === 'bald') {
    if (facing !== 'up') px(-3, -28, 2, 1, 'rgba(255,255,255,0.35)'); // shine
    return;
  }
  const side = facing === 'left' || facing === 'right';

  if (style === 'cap') {
    const brim = darker(h, 0.25);
    if (side) {
      px(-6, -31, 11, 4, h);
      px(4, -28, 4, 1, brim); // brim sticks out in front
      px(-6, -27, 3, 3, '#2b1d16');
    } else if (facing === 'up') {
      px(-7, -31, 14, 5, h);
      px(-6, -26, 12, 3, '#2b1d16');
    } else {
      px(-7, -31, 14, 4, h);
      px(-7, -27, 14, 1, brim);
      px(-2, -30, 4, 1, 'rgba(255,255,255,0.5)'); // logo
    }
    return;
  }

  if (facing === 'up') {
    // from behind the hair covers the whole head
    if (style === 'curly') {
      px(-8, -32, 16, 13, h);
      px(-6, -33, 3, 1, h); px(-1, -33, 3, 1, h); px(4, -33, 3, 1, h);
    } else {
      px(-6, -31, 12, 2, h);
      px(-7, -29, 14, 10, h);
      px(-3, -30, 4, 1, hl);
    }
    if (style === 'long') px(-7, -19, 14, 5, h);
    if (style === 'bun') px(-3, -34, 6, 4, h);
    if (style === 'spiky') { px(-6, -33, 2, 2, h); px(-2, -34, 2, 3, h); px(2, -33, 2, 2, h); }
    return;
  }

  if (side) {
    if (style === 'curly') {
      px(-7, -32, 13, 5, h);
      px(-7, -27, 6, 6, h);
      px(-5, -33, 3, 1, h); px(0, -33, 3, 1, h);
    } else {
      px(-6, -31, 11, 2, h);
      px(-6, -29, 12, 3, h);
      px(-6, -26, 5, 5, h); // back of the head
      px(-2, -30, 4, 1, hl);
    }
    if (style === 'long') px(-6, -21, 5, 7, h);
    if (style === 'bun') px(-9, -30, 3, 4, h);
    if (style === 'spiky') { px(-5, -33, 2, 2, h); px(-1, -34, 2, 3, h); px(3, -33, 2, 2, h); }
    return;
  }

  // front
  if (style === 'curly') {
    px(-7, -32, 14, 5, h);
    px(-8, -29, 2, 6, h);
    px(6, -29, 2, 6, h);
    px(-6, -33, 3, 1, h); px(-1, -33, 3, 1, h); px(4, -33, 3, 1, h);
    return;
  }
  px(-6, -31, 12, 2, h);
  px(-7, -29, 14, 3, h);
  px(-7, -26, 2, 3, h); // sideburns
  px(5, -26, 2, 3, h);
  px(-3, -30, 4, 1, hl);
  if (style === 'long') { px(-7, -23, 2, 9, h); px(5, -23, 2, 9, h); }
  if (style === 'bun') px(-3, -34, 6, 4, h);
  if (style === 'spiky') { px(-6, -33, 2, 2, h); px(-2, -34, 2, 3, h); px(2, -33, 2, 2, h); px(5, -32, 2, 1, h); }
}
