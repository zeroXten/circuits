'use strict';
/*
 * The Arena: a top-down track that robots on the circuit board drive around.
 *
 * A robot is an ordinary part on the board (see 'bot' in components.js). Its motor plugs are read
 * here every frame to move it; walls stop it. Positions are in tiles: (0, 0) is the top-left
 * corner of the track, and an angle of 0 faces right (east).
 */

// '#' wall, '.' floor, 'S' start (facing right), 'F' finish flag, 'L' dark line on the floor,
// '*' a lamp. The line runs through the middle of 'L' tiles (and a start tile next to one),
// joining each to its line neighbours.
const TRACKS = {
  lineloop: {
    name: 'Line: square loop',
    rows: [
      '################',
      '#..............#',
      '#.SLLLLLLLLLLL.#',
      '#.L..........L.#',
      '#.L..........L.#',
      '#.L..........L.#',
      '#.L..........L.#',
      '#.L..........L.#',
      '#.L..........L.#',
      '#.LLLLLLLLLLLL.#',
      '#..............#',
      '################',
    ],
  },
  linewiggle: {
    name: 'Line: wiggly path',
    rows: [
      '################',
      '#..............#',
      '#.SLLLLLLL.....#',
      '#.L......L.....#',
      '#.L......LLLL..#',
      '#.L.........L..#',
      '#.L.........L..#',
      '#.L...LLLLLLL..#',
      '#.L...L........#',
      '#.LLLLL........#',
      '#..............#',
      '################',
    ],
  },
  maze: {
    name: 'Maze',
    rows: [
      '################',
      '#........#.....#',
      '#........#.....#',
      '#S.......#.....#',
      '#######..####..#',
      '#........#.....#',
      '#........#.....#',
      '#........#.....#',
      '#..#######..####',
      '#..............#',
      '#.............F#',
      '#..............#',
      '################',
    ],
  },
  lamp: {
    name: 'Lamp in a room',
    startDir: 2,   // start facing away from the lamp, so a moth robot has to look for it
    rows: [
      '################',
      '#S.............#',
      '#..............#',
      '#..............#',
      '#..............#',
      '#.........*....#',
      '#..............#',
      '#.......##.....#',
      '#..##...##.....#',
      '#..##..........#',
      '#..............#',
      '################',
    ],
  },
  room: {
    name: 'Room with blocks',
    rows: [
      '################',
      '#S.............#',
      '#..............#',
      '#....##....##..#',
      '#....##....##..#',
      '#..............#',
      '#..........#####',
      '#..##......#...#',
      '#..##..........#',
      '#..............#',
      '#.............F#',
      '################',
    ],
  },
  racetrack: {
    name: 'Racetrack',
    rows: [
      '################',
      '#S.............#',
      '#..............#',
      '#..##########..#',
      '#..#........#..#',
      '#..#........#..#',
      '#..#........#..#',
      '#..#........#..#',
      '#..##########..#',
      '#..............#',
      '#.............F#',
      '################',
    ],
  },
  open: {
    name: 'Big empty room',
    rows: [
      '################',
      '#S.............#',
      '#..............#',
      '#..............#',
      '#..............#',
      '#..............#',
      '#..............#',
      '#..............#',
      '#..............#',
      '#..............#',
      '#.............F#',
      '################',
    ],
  },
};

const ROBOT_RADIUS = 0.38;    // tiles
const LINE_HALF_WIDTH = 0.15; // the dark line is 0.3 tiles wide
// Where the sensors sit, measured from the robot's centre: x forwards, y towards its right.
// The two line sensors are further apart than the line is wide, so on a straight line
// neither sees it; when one does, the line is bending that way.
const LINE_SENSORS = { lineL: [0.3, -0.21], lineR: [0.3, 0.21] };
const BUMPERS = { bumpL: -0.55, bumpR: 0.55 };   // angles round the front edge
const LIGHT_CONE = 0.45;                          // radians either side of straight ahead
const WHISKER_ANGLE = 1.2;                        // side whiskers point this far round from straight ahead
const WHISKER_REACH = 0.45;                       // how far past the robot's edge a whisker can feel a wall
const CAR_LENGTH = 0.6;                           // front-to-back wheel distance, for steering
const CAR_STEER = 0.75;                           // how far the front wheels turn (radians)
const DRIVE_SPEED = 1.6;      // tiles per second with both wheels forward
const TURN_SPEED = 2.4;       // radians per second spinning on the spot
const ROBOT_COLOURS = ['#0a8fd1', '#ff8a3d', '#8a63ff', '#2bb673', '#e0559b'];
const ARENA_KEY = 'circuit-playground-arena';

const appEl = document.querySelector('.app');
const arenaEl = document.getElementById('arena');
const arenaCanvas = document.getElementById('arenaCanvas');
const arenaG = arenaCanvas.getContext('2d');
const trackSelect = document.getElementById('trackSelect');

let lastArenaTime = null;
let lastRobotCount = 0;

/* ---------- the track ---------- */

// A board can have its own track ("My track"), painted in the track builder and saved with it.
const hasCustom = () => !!(circuit.arena && circuit.arena.custom && Array.isArray(circuit.arena.custom.rows));
function trackKey() {
  const k = circuit.arena && circuit.arena.track;
  if (k === 'custom' && hasCustom()) return 'custom';
  return TRACKS[k] ? k : 'room';
}
function currentTrack() {
  if (trackKey() !== 'custom') return TRACKS[trackKey()];
  const c = circuit.arena.custom;
  return { name: 'My track', rows: c.rows, startDir: c.startDir || 0 };
}

function tileAt(tx, ty) {
  const rows = currentTrack().rows;
  if (ty < 0 || ty >= rows.length || tx < 0 || tx >= rows[0].length) return '#';
  return rows[ty][tx];
}

function startOf(track) {
  for (let y = 0; y < track.rows.length; y++) {
    const x = track.rows[y].indexOf('S');
    if (x >= 0) return { x: x + 0.5, y: y + 0.5, a: (track.startDir || 0) * Math.PI / 2 };
  }
  return { x: 1.5, y: 1.5, a: 0 };
}

const isLine = (tx, ty) => {
  const t = tileAt(tx, ty);
  if (t === 'L') return true;
  if (t !== 'S') return false;
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => tileAt(tx + dx, ty + dy) === 'L');
};

// The line as short straight pieces (worked out once per track). In each line tile it runs from the
// middle of the tile out to each neighbouring line tile. Where it turns a corner it follows a smooth
// quarter circle instead, like a real line-following track, so a robot can't see the line on both
// sides at once.
const lineCache = {};
function lineSegments() {
  // My track can change at any time, so its pieces are remembered by what it looks like.
  const key = trackKey() === 'custom' ? 'custom:' + currentTrack().rows.join('|') : trackKey();
  if (lineCache[key]) return lineCache[key];
  const rows = currentTrack().rows, segs = [];
  for (let y = 0; y < rows.length; y++) {
    for (let x = 0; x < rows[0].length; x++) {
      if (!isLine(x, y)) continue;
      const cx = x + 0.5, cy = y + 0.5;
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dy]) => isLine(x + dx, y + dy));
      if (dirs.length === 2 && dirs[0][0] !== -dirs[1][0] && dirs[0][1] !== -dirs[1][1]) {
        // A corner: a quarter circle (radius half a tile) between the two edge middles.
        const [d1, d2] = dirs, ax = cx + (d1[0] + d2[0]) / 2, ay = cy + (d1[1] + d2[1]) / 2;
        const a1 = Math.atan2(cy + d1[1] / 2 - ay, cx + d1[0] / 2 - ax);
        let a2 = Math.atan2(cy + d2[1] / 2 - ay, cx + d2[0] / 2 - ax);
        if (a2 - a1 > Math.PI) a2 -= Math.PI * 2;
        if (a1 - a2 > Math.PI) a2 += Math.PI * 2;
        const n = 8;
        for (let k = 0; k < n; k++) {
          const t1 = a1 + (a2 - a1) * k / n, t2 = a1 + (a2 - a1) * (k + 1) / n;
          segs.push([ax + Math.cos(t1) * 0.5, ay + Math.sin(t1) * 0.5, ax + Math.cos(t2) * 0.5, ay + Math.sin(t2) * 0.5]);
        }
      } else {
        // Straight on (or a junction, or the end of the line): from the middle out to each neighbour.
        for (const [dx, dy] of dirs) segs.push([cx, cy, cx + dx / 2, cy + dy / 2]);
        if (!dirs.length) segs.push([cx - 0.01, cy, cx + 0.01, cy]);
      }
    }
  }
  return (lineCache[key] = segs);
}

function onLine(px, py) {
  for (const [x1, y1, x2, y2] of lineSegments()) {
    const dx = x2 - x1, dy = y2 - y1, t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
    if ((px - x1 - t * dx) ** 2 + (py - y1 - t * dy) ** 2 <= LINE_HALF_WIDTH ** 2) return true;
  }
  return false;
}

function lamps() {
  const rows = currentTrack().rows, out = [];
  rows.forEach((row, y) => [...row].forEach((t, x) => { if (t === '*') out.push({ x: x + 0.5, y: y + 0.5 }); }));
  return out;
}

// Is there a clear view (no walls) between two points?
function clearView(x1, y1, x2, y2) {
  const steps = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 0.1);
  for (let k = 1; k < steps; k++) {
    const x = x1 + (x2 - x1) * k / steps, y = y1 + (y2 - y1) * k / steps;
    if (tileAt(Math.floor(x), Math.floor(y)) === '#') return false;
  }
  return true;
}

// A point on the robot, given forwards / rightwards distances from its centre.
function robotPoint(p, fwd, right) {
  return [p.x + Math.cos(p.a) * fwd - Math.sin(p.a) * right, p.y + Math.sin(p.a) * fwd + Math.cos(p.a) * right];
}

// How far from (x, y) to the nearest wall in direction `a`, up to `max` tiles.
function rayToWall(x, y, a, max) {
  for (let d = 0; d < max; d += 0.04) {
    if (tileAt(Math.floor(x + Math.cos(a) * d), Math.floor(y + Math.sin(a) * d)) === '#') return d;
  }
  return max;
}

// What each sensor feels at the robot's current position.
function sense(p) {
  const s = {};
  for (const [name, [f, r]] of Object.entries(LINE_SENSORS)) s[name] = onLine(...robotPoint(p, f, r));
  for (const [name, ang] of Object.entries(BUMPERS)) {
    // A bumper is pressed if its edge of the robot (or the very front) is touching a wall.
    const touching = a => {
      const x = p.x + Math.cos(p.a + a) * (ROBOT_RADIUS + 0.06), y = p.y + Math.sin(p.a + a) * (ROBOT_RADIUS + 0.06);
      return tileAt(Math.floor(x), Math.floor(y)) === '#';
    };
    s[name] = touching(ang) || touching(ang / 2) || touching(0);
  }
  // Side whiskers, and the distance to the wall straight ahead (from the robot's front edge).
  s.wallL = rayToWall(p.x, p.y, p.a - WHISKER_ANGLE, ROBOT_RADIUS + WHISKER_REACH) < ROBOT_RADIUS + WHISKER_REACH;
  s.wallR = rayToWall(p.x, p.y, p.a + WHISKER_ANGLE, ROBOT_RADIUS + WHISKER_REACH) < ROBOT_RADIUS + WHISKER_REACH;
  s.dist = Math.round(Math.max(0, rayToWall(p.x, p.y, p.a, 10) - ROBOT_RADIUS) * 10) / 10;
  s.light = lamps().some(l => {
    let d = Math.atan2(l.y - p.y, l.x - p.x) - p.a;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    return Math.abs(d) <= LIGHT_CONE && clearView(p.x, p.y, l.x, l.y);
  });
  return s;
}

// Would a robot centred at (x, y) overlap a wall?
function hitsWall(x, y) {
  const r = ROBOT_RADIUS;
  for (let ty = Math.floor(y - r); ty <= Math.floor(y + r); ty++) {
    for (let tx = Math.floor(x - r); tx <= Math.floor(x + r); tx++) {
      if (tileAt(tx, ty) !== '#') continue;
      const nx = Math.max(tx, Math.min(x, tx + 1)), ny = Math.max(ty, Math.min(y, ty + 1));
      if ((x - nx) ** 2 + (y - ny) ** 2 < r * r) return true;
    }
  }
  return false;
}

/* ---------- robots ---------- */

const isKitRobot = c => c.type === 'chassis2' || c.type === 'chassis4' || c.type === 'chassisCar';
const robots = () => circuit.comps.filter(c => c.type === 'bot' || c.type === 'car' || isKitRobot(c));
const KIT_SENSORS = ['kitBump', 'kitLine', 'kitLight', 'kitDist'];

// The parts mounted on a kit robot's chassis, with the spot each one is in.
function mountedParts(chassis) {
  return boxMembers(chassis).map(compById).filter(Boolean).map(part => ({ part, zone: mountZone(chassis, part) })).filter(m => m.zone);
}

// A kit robot's left and right drive: each mounted wheel turns as its axle tells it
// (+1 forwards, -1 backwards). Wheels on the same side are averaged.
function kitDrive(chassis) {
  const sides = { L: [], R: [] };
  for (const { part, zone } of mountedParts(chassis)) {
    if (part.type === 'wheel' && zone.wheel) sides[zone.wheel].push(getRt(part).in.shaft || 0);
  }
  const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  return { left: avg(sides.L), right: avg(sides.R), wheels: sides.L.length + sides.R.length };
}

// A kit car: it moves as fast as its back wheels turn, and turns as far as its front wheels are
// steered. Without front wheels joined to a steering servo, it can only go straight.
function kitCarDrive(chassis) {
  const back = [], front = [];
  for (const { part, zone } of mountedParts(chassis)) {
    if (part.type !== 'wheel' || !zone.wheel) continue;
    if (zone.steer) front.push(typeof getRt(part).in.steer === 'number' ? getRt(part).in.steer : 0);
    else back.push(getRt(part).in.shaft || 0);
  }
  const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  return { go: avg(back), steer: avg(front), hasFront: front.length > 0 };
}

// What a kit sensor feels from where it is mounted on the robot.
function kitReading(type, p, zone) {
  const [f, r] = zone.pos, [x, y] = robotPoint(p, f, r), a = p.a + zone.dir;
  if (type === 'kitLine') return onLine(x, y);
  if (type === 'kitBump') {
    if (zone.name.startsWith('under')) return false;
    // A bump switch feels a wall across its own corner, and a front-corner one reaches
    // across the front too (like a real bumper arm), so it also feels a wall dead ahead.
    const offsets = [-0.3, 0, 0.3];
    if (zone.dir !== 0 && Math.abs(zone.dir) < 1) offsets.push(-zone.dir, -zone.dir / 2);
    return offsets.some(da => {
      const px = p.x + Math.cos(a + da) * (ROBOT_RADIUS + 0.06), py = p.y + Math.sin(a + da) * (ROBOT_RADIUS + 0.06);
      return tileAt(Math.floor(px), Math.floor(py)) === '#';
    });
  }
  if (type === 'kitLight') {
    return lamps().some(l => {
      let d = Math.atan2(l.y - y, l.x - x) - a;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      return Math.abs(d) <= LIGHT_CONE && clearView(x, y, l.x, l.y);
    });
  }
  if (type === 'kitDist') return Math.round(Math.max(0, rayToWall(p.x, p.y, a, 10) - ROBOT_RADIUS) * 10) / 10;
  return null;
}

function updateKitSensors() {
  // Sensors that aren't mounted on a robot feel nothing.
  for (const c of circuit.comps) if (KIT_SENSORS.includes(c.type)) getRt(c).reading = null;
  for (const chassis of robots().filter(isKitRobot)) {
    const p = getRt(chassis).pose;
    if (!p) continue;
    for (const { part, zone } of mountedParts(chassis)) if (KIT_SENSORS.includes(part.type)) getRt(part).reading = kitReading(part.type, p, zone);
  }
}

// Robots start on the start tile. Extra robots line up behind the first, where there's room.
function placeAtStart(c, k) {
  const s = startOf(currentTrack());
  let pose = { x: s.x, y: s.y, a: s.a };
  for (const [dx, dy] of [[0, k * 0.8], [-k * 0.8, 0], [0, -k * 0.8]]) {
    if (!hitsWall(s.x + dx, s.y + dy)) { pose = { x: s.x + dx, y: s.y + dy, a: s.a }; break; }
  }
  getRt(c).pose = pose;
}

function restartRobots() { for (const c of robots()) { const r = getRt(c); delete r.pose; delete r.race; } }

// Each wheel is +1 (forward), -1 (back) or 0. Both forward drives straight; different speeds turn.
function arenaStep(now) {
  const dt = lastArenaTime === null ? 0 : Math.min(0.05, (now - lastArenaTime) / 1000);
  lastArenaTime = now;
  robots().forEach((c, k) => {
    const r = getRt(c);
    if (!r.pose) placeAtStart(c, k);
    if (editing) return;   // robots wait while the track is being built
    const i = r.in, p = r.pose;
    let left, right, speed;
    if (c.type === 'car') {
      // A car: drive forwards or backwards, turning along a curve when the front wheels are steered.
      const go = (i.go ? 1 : 0) - (i.rev ? 1 : 0), steer = (i.right ? 1 : 0) - (i.left ? 1 : 0);
      speed = go * DRIVE_SPEED;
      p.a += speed * Math.tan(steer * CAR_STEER) / CAR_LENGTH * dt;
      p.steer = steer;
      left = right = go;
    } else if (c.type === 'chassisCar') {
      // A kit car: drives with its back wheels and turns in a curve with its steered front wheels.
      const car = kitCarDrive(c);
      speed = car.go * DRIVE_SPEED;
      p.a += speed * Math.tan(car.steer * CAR_STEER) / CAR_LENGTH * dt;
      p.steer = car.steer;
      left = right = car.go;
    } else if (isKitRobot(c)) {
      // A kit robot moves however its mounted wheels are turning.
      ({ left, right } = kitDrive(c));
      speed = (left + right) / 2 * DRIVE_SPEED;
      p.a += (left - right) / 2 * TURN_SPEED * dt;
    } else {
      left = (i.lf ? 1 : 0) - (i.lb ? 1 : 0);
      right = (i.rf ? 1 : 0) - (i.rb ? 1 : 0);
      speed = (left + right) / 2 * DRIVE_SPEED;
      // Screen y points down, so a bigger angle turns clockwise: a faster left wheel turns right.
      p.a += (left - right) / 2 * TURN_SPEED * dt;
    }
    // The race clock starts when the wheels first turn, and stops at the finish flag.
    const race = r.race ||= { time: 0, started: false, finished: null };
    if (!race.started && (left || right)) race.started = true;
    if (race.started && race.finished === null) race.time += dt;
    const nx = p.x + Math.cos(p.a) * speed * dt, ny = p.y + Math.sin(p.a) * speed * dt;
    p.bumped = false;
    if (!hitsWall(nx, ny)) { p.x = nx; p.y = ny; }
    else {
      // Slide along the wall if we can, and remember that we touched it.
      if (!hitsWall(nx, p.y)) p.x = nx;
      else if (!hitsWall(p.x, ny)) p.y = ny;
      p.bumped = true;
    }
    p.left = left;
    p.right = right;
    r.sense = sense(p);
    if (race.finished === null && tileAt(Math.floor(p.x), Math.floor(p.y)) === 'F') race.finished = race.time;
  });
  updateKitSensors();
}

/* ---------- drawing ---------- */

function arenaDraw() {
  const box = arenaCanvas.parentElement.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(box.width)), H = Math.max(1, Math.round(box.height));
  if (arenaCanvas.width !== W * dpr || arenaCanvas.height !== H * dpr) {
    arenaCanvas.width = W * dpr; arenaCanvas.height = H * dpr;
    arenaCanvas.style.width = W + 'px'; arenaCanvas.style.height = H + 'px';
  }
  const g = arenaG, track = currentTrack(), rows = track.rows.length, cols = track.rows[0].length;
  const s = Math.min((W - 24) / cols, (H - 24) / rows), ox = (W - s * cols) / 2, oy = (H - s * rows) / 2;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  lastLayout = { ox, oy, s, cols, rows };

  // Floor, finish flag, start pad, then walls.
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const t = track.rows[y][x], px = ox + x * s, py = oy + y * s;
      if (t === '#') continue;
      g.fillStyle = (x + y) % 2 ? '#f3efe4' : '#f7f4ea';
      g.fillRect(px, py, s, s);
      if (t === 'F') {
        const q = s / 4;
        for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
          g.fillStyle = (a + b) % 2 ? '#2e3150' : '#ffffff';
          g.fillRect(px + a * q, py + b * q, q, q);
        }
      }
      if (t === 'S') {
        // The start pad, with an arrow showing which way the robots will face.
        g.strokeStyle = '#2bb673'; g.lineWidth = 3;
        g.strokeRect(px + 3, py + 3, s - 6, s - 6);
        g.save();
        g.translate(px + s / 2, py + s / 2);
        g.rotate((track.startDir || 0) * Math.PI / 2);
        g.fillStyle = 'rgba(43, 182, 115, .6)';
        g.beginPath(); g.moveTo(s * 0.32, 0); g.lineTo(-s * 0.12, -s * 0.22); g.lineTo(-s * 0.12, s * 0.22); g.closePath(); g.fill();
        g.restore();
      }
    }
  }
  // The dark line, and any lamps (with a glow).
  g.strokeStyle = '#26283d';
  g.lineWidth = LINE_HALF_WIDTH * 2 * s;
  g.lineCap = 'round';
  g.beginPath();
  for (const [x1, y1, x2, y2] of lineSegments()) { g.moveTo(ox + x1 * s, oy + y1 * s); g.lineTo(ox + x2 * s, oy + y2 * s); }
  g.stroke();
  for (const l of lamps()) {
    const cx = ox + l.x * s, cy = oy + l.y * s, glow = g.createRadialGradient(cx, cy, 0, cx, cy, s * 2.2);
    glow.addColorStop(0, 'rgba(255, 214, 51, .55)');
    glow.addColorStop(1, 'rgba(255, 214, 51, 0)');
    g.fillStyle = glow;
    g.beginPath(); g.arc(cx, cy, s * 2.2, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#ffd633'; g.strokeStyle = '#c99400'; g.lineWidth = 2;
    g.beginPath(); g.arc(cx, cy, s * 0.3, 0, Math.PI * 2); g.fill(); g.stroke();
  }

  g.fillStyle = '#3b3f63';
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    if (track.rows[y][x] === '#') { g.beginPath(); g.roundRect(ox + x * s + 1, oy + y * s + 1, s - 2, s - 2, s * 0.15); g.fill(); }
  }

  robots().forEach((c, k) => {
    const p = getRt(c).pose;
    if (!p) return;
    // Never drawn smaller than 9px, so it's easy to see even when the Arena is small.
    const colour = ROBOT_COLOURS[k % ROBOT_COLOURS.length], r = Math.max(9, ROBOT_RADIUS * s), k2early = r / ROBOT_RADIUS;
    const wheelColour = v => (v > 0 ? '#4dd86b' : v < 0 ? '#ff5c5c' : '#2e3150');
    g.save();
    g.translate(ox + p.x * s, oy + p.y * s);
    g.rotate(p.a);
    g.strokeStyle = p.bumped ? '#ff4d4d' : '#ffffff';
    g.lineWidth = p.bumped ? 4 : 2;
    if (isKitRobot(c)) {
      const kit = mountedParts(c), four = c.type === 'chassis4';
      for (const { part, zone } of kit) {
        if (part.type !== 'wheel' || !zone.wheel) continue;
        const v = getRt(part).in.shaft || 0, [f, rr] = zone.pos, turn = zone.steer ? (getRt(part).in.steer || 0) * CAR_STEER : 0;
        g.save();
        g.translate(f * k2early, (rr > 0 ? 1 : -1) * r * 0.82);
        g.rotate(turn);
        g.fillStyle = wheelColour(v);
        g.beginPath(); g.roundRect(-r * 0.35, -r * 0.2, r * 0.7, r * 0.4, r * 0.12); g.fill();
        g.restore();
      }
      g.fillStyle = colour;
      g.beginPath();
      if (c.type === 'chassisCar') g.roundRect(-r * 1.05, -r * 0.7, r * 2.1, r * 1.4, r * 0.45);
      else if (four) g.roundRect(-r * 0.95, -r * 0.8, r * 1.9, r * 1.6, r * 0.35); else g.arc(0, 0, r * 0.82, 0, Math.PI * 2);
      g.fill(); g.stroke();
      // Each sensor as a small marker where it is mounted, lit up when it is sensing something.
      const marker = { kitBump: '#ff3b3b', kitLine: '#ffcf33', kitLight: '#ffe066', kitDist: '#74c0fc' };
      for (const { part, zone } of kit) {
        if (!marker[part.type]) continue;
        const [f, rr] = zone.pos, rd = getRt(part).reading, active = part.type === 'kitDist' ? typeof rd === 'number' && rd < 1 : !!rd;
        g.fillStyle = active ? marker[part.type] : '#26283d';
        g.strokeStyle = '#fff'; g.lineWidth = 1.5;
        g.beginPath(); g.arc(f * k2early, rr * k2early, Math.max(2.5, r * 0.15), 0, Math.PI * 2); g.fill(); g.stroke();
        if (part.type !== 'kitLine') {
          // A short line showing which way it faces.
          g.strokeStyle = active ? marker[part.type] : 'rgba(46,49,80,.5)'; g.lineWidth = 2;
          g.beginPath(); g.moveTo(f * k2early, rr * k2early); g.lineTo(f * k2early + Math.cos(zone.dir) * r * 0.5, rr * k2early + Math.sin(zone.dir) * r * 0.5); g.stroke();
        }
      }
    } else if (c.type === 'car') {
      // A car: four wheels (the front two turn with the steering), and a longer body.
      const wheel = (x, y, turn) => {
        g.save(); g.translate(x, y); g.rotate(turn);
        g.fillStyle = wheelColour(p.left);
        g.beginPath(); g.roundRect(-r * 0.28, -r * 0.14, r * 0.56, r * 0.28, r * 0.08); g.fill();
        g.restore();
      };
      const turn = (p.steer || 0) * CAR_STEER;
      wheel(-r * 0.6, -r * 0.95, 0); wheel(-r * 0.6, r * 0.95, 0); wheel(r * 0.6, -r * 0.95, turn); wheel(r * 0.6, r * 0.95, turn);
      g.fillStyle = colour;
      g.beginPath(); g.roundRect(-r * 1.05, -r * 0.8, r * 2.1, r * 1.6, r * 0.45); g.fill(); g.stroke();
    } else {
      // Wheels on each side, then the round body.
      g.fillStyle = wheelColour(p.left);
      g.beginPath(); g.roundRect(-r * 0.7, -r * 1.25, r * 1.4, r * 0.45, r * 0.15); g.fill();
      g.fillStyle = wheelColour(p.right);
      g.beginPath(); g.roundRect(-r * 0.7, r * 0.8, r * 1.4, r * 0.45, r * 0.15); g.fill();
      g.fillStyle = colour;
      g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fill(); g.stroke();
    }
    // Side whiskers: short lines that turn red when they feel a wall (ready-made robots only).
    for (const [name, side] of isKitRobot(c) ? [] : [['wallL', -1], ['wallR', 1]]) {
      const a = side * WHISKER_ANGLE, reach = r + WHISKER_REACH * k2early;
      g.strokeStyle = (getRt(c).sense || {})[name] ? '#ff3b3b' : 'rgba(46, 49, 80, .35)';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(Math.cos(a) * r, Math.sin(a) * r); g.lineTo(Math.cos(a) * reach, Math.sin(a) * reach); g.stroke();
    }
    g.fillStyle = '#ffffff';
    g.beginPath(); g.moveTo(r * 0.75, 0); g.lineTo(r * 0.1, -r * 0.4); g.lineTo(r * 0.1, r * 0.4); g.closePath(); g.fill();
    // Sensors: bumpers on the front edge (red when pressed), line sensors (yellow on the line),
    // and the light eye at the nose (yellow when it sees a lamp).
    // (Kit robots show their own mounted sensors, drawn above.)
    const sn = getRt(c).sense || {}, k2 = r / ROBOT_RADIUS;
    if (!isKitRobot(c)) {
      for (const [name, ang] of Object.entries(BUMPERS)) {
        g.strokeStyle = sn[name] ? '#ff3b3b' : 'rgba(255,255,255,.85)';
        g.lineWidth = 3;
        g.beginPath(); g.arc(0, 0, r + 3, ang - 0.45, ang + 0.45); g.stroke();
      }
      for (const [name, [f, rt]] of Object.entries(LINE_SENSORS)) {
        g.fillStyle = sn[name] ? '#ffcf33' : '#26283d';
        g.strokeStyle = '#fff'; g.lineWidth = 1.5;
        g.beginPath(); g.arc(f * k2, rt * k2, Math.max(2.5, r * 0.16), 0, Math.PI * 2); g.fill(); g.stroke();
      }
      g.fillStyle = sn.light ? '#ffe066' : 'rgba(255,255,255,.4)';
      g.beginPath(); g.arc(r * 0.9, 0, Math.max(2, r * 0.13), 0, Math.PI * 2); g.fill();
    }
    g.restore();
    g.fillStyle = '#2e3150';
    g.font = '800 12px ui-rounded, system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText(c.name || `Robot ${k + 1}`, ox + p.x * s, oy + p.y * s - r - 8);
  });

  // While building: a grid to paint on, and the tile under the pointer.
  if (editing) {
    g.strokeStyle = 'rgba(46, 49, 80, .12)'; g.lineWidth = 1;
    for (let x = 0; x <= cols; x++) { g.beginPath(); g.moveTo(ox + x * s, oy); g.lineTo(ox + x * s, oy + rows * s); g.stroke(); }
    for (let y = 0; y <= rows; y++) { g.beginPath(); g.moveTo(ox, oy + y * s); g.lineTo(ox + cols * s, oy + y * s); g.stroke(); }
    if (hoverTile) {
      g.strokeStyle = '#8a63ff'; g.lineWidth = 3;
      g.strokeRect(ox + hoverTile.x * s + 1.5, oy + hoverTile.y * s + 1.5, s - 3, s - 3);
    }
  }

  // Race clocks, top left: running, or finished.
  let line = 0;
  robots().forEach((c, k) => {
    const race = getRt(c).race;
    if (!race || !race.started) return;
    const name = c.name || `Robot ${k + 1}`, done = race.finished !== null;
    const text = done ? `🏁 ${name} finished in ${race.finished.toFixed(1)} s!` : `⏱ ${name}: ${race.time.toFixed(1)} s`;
    g.font = '900 14px ui-rounded, system-ui, sans-serif';
    const w = g.measureText(text).width + 24, y = 10 + line * 34;
    g.fillStyle = done ? '#2bb673' : 'rgba(255, 255, 255, .92)';
    g.beginPath(); g.roundRect(10, y, w, 28, 14); g.fill();
    g.fillStyle = done ? '#ffffff' : '#2e3150';
    g.textAlign = 'left';
    g.fillText(text, 22, y + 19);
    line++;
  });

  if (!robots().length && !editing) {
    g.fillStyle = 'rgba(46, 49, 80, .7)';
    g.font = '800 15px ui-rounded, system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText('Drag a robot chassis or robot onto the board', W / 2, H / 2 - 8);
    g.fillText('and it will appear here.', W / 2, H / 2 + 14);
  }
}

// Called every frame from the main loop.
function arenaFrame(now) {
  arenaStep(now);
  // Open the Arena by itself the first time a robot appears on the board.
  const count = robots().length;
  if (count > lastRobotCount && !arenaIsOpen()) setArenaOpen(true);
  lastRobotCount = count;
  if (arenaIsOpen()) {
    if (!!trackSelect.querySelector('option[value="custom"]') !== hasCustom()) fillTrackSelect();
    if (trackSelect.value !== trackKey()) trackSelect.value = trackKey();
    arenaDraw();
  }
}

/* ---------- the panel ---------- */

const arenaIsOpen = () => appEl.classList.contains('arena-open');

function setArenaOpen(open) {
  appEl.classList.toggle('arena-open', open);
  localStorage.setItem(ARENA_KEY, open ? 'open' : 'closed');
}

const TRACK_ORDER = ['room', 'racetrack', 'open', 'lineloop', 'linewiggle', 'maze', 'lamp'];
function fillTrackSelect() {
  trackSelect.innerHTML = (hasCustom() ? '<option value="custom">✏️ My track</option>' : '') +
    TRACK_ORDER.map(k => `<option value="${k}">${TRACKS[k].name}</option>`).join('');
  trackSelect.value = trackKey();
}
fillTrackSelect();
trackSelect.addEventListener('change', () => {
  circuit.arena = { ...(circuit.arena || {}), track: trackSelect.value };
  restartRobots();
});
document.getElementById('arenaRestart').addEventListener('click', restartRobots);
document.getElementById('arenaClose').addEventListener('click', () => setArenaOpen(false));
document.getElementById('arenaBtn').addEventListener('click', () => setArenaOpen(!arenaIsOpen()));

/* ---------- the track builder ---------- */

let editing = false, tool = 'wall', painting = false, lastLayout = null, hoverTile = null, lastPainted = null;
const TOOL_TILES = { wall: '#', line: 'L', lamp: '*', start: 'S', finish: 'F', erase: '.' };
const toolsEl = document.getElementById('arenaTools'), editBtn = document.getElementById('arenaEdit');

// Editing always works on My track. The first change copies whichever track is showing.
function ensureCustom() {
  if (trackKey() !== 'custom') {
    const t = currentTrack();
    circuit.arena = { ...(circuit.arena || {}), track: 'custom', custom: { rows: [...t.rows], startDir: t.startDir || 0 } };
    fillTrackSelect();
  }
  return circuit.arena.custom;
}

function setTile(rows, x, y, ch) { rows[y] = rows[y].slice(0, x) + ch + rows[y].slice(x + 1); }

function paintAt(x, y, firstTouch) {
  const custom = ensureCustom(), rows = custom.rows;
  if (y < 0 || y >= rows.length || x < 0 || x >= rows[0].length) return;
  const ch = TOOL_TILES[tool];
  if (ch === 'S') {
    // There is only one start. Tapping it again turns it to face the next way.
    if (rows[y][x] === 'S') { if (firstTouch) custom.startDir = ((custom.startDir || 0) + 1) % 4; return; }
    rows.forEach((row, yy) => { const xx = row.indexOf('S'); if (xx >= 0) setTile(rows, xx, yy, '.'); });
  }
  setTile(rows, x, y, ch);
}

function tileFromEvent(e) {
  if (!lastLayout) return null;
  const r = arenaCanvas.getBoundingClientRect(), { ox, oy, s, cols, rows } = lastLayout;
  const x = Math.floor((e.clientX - r.left - ox) / s), y = Math.floor((e.clientY - r.top - oy) / s);
  return x >= 0 && y >= 0 && x < cols && y < rows ? { x, y } : null;
}

arenaCanvas.addEventListener('pointerdown', e => {
  if (!editing) return;
  const t = tileFromEvent(e);
  if (!t) return;
  painting = true;
  lastPainted = t;
  paintAt(t.x, t.y, true);
  arenaCanvas.setPointerCapture(e.pointerId);
});
arenaCanvas.addEventListener('pointermove', e => {
  if (!editing) return;
  hoverTile = tileFromEvent(e);
  if (painting && hoverTile && tool !== 'start' && (hoverTile.x !== lastPainted.x || hoverTile.y !== lastPainted.y)) {
    // A quick drag can jump several tiles between moves, so paint every tile along the way.
    const { x: x0, y: y0 } = lastPainted, { x: x1, y: y1 } = hoverTile, n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    for (let k = 1; k <= n; k++) paintAt(Math.round(x0 + (x1 - x0) * k / n), Math.round(y0 + (y1 - y0) * k / n), false);
    lastPainted = hoverTile;
  }
});
const stopPainting = () => { painting = false; lastPainted = null; };
arenaCanvas.addEventListener('pointerup', stopPainting);
arenaCanvas.addEventListener('pointercancel', stopPainting);
arenaCanvas.addEventListener('pointerleave', () => { hoverTile = null; });

function setEditing(on) {
  editing = on;
  arenaEl.classList.toggle('editing', on);
  editBtn.textContent = on ? '✓ Done' : '✏️ Edit track';
  hoverTile = null;
  if (!on) restartRobots();   // back to the start on the finished track
}
editBtn.addEventListener('click', () => setEditing(!editing));

toolsEl.addEventListener('click', e => {
  const b = e.target.closest('[data-tool]');
  if (b) {
    tool = b.dataset.tool;
    toolsEl.querySelectorAll('[data-tool]').forEach(x => x.classList.toggle('active', x === b));
  }
  if (e.target.closest('[data-empty]')) {
    const custom = ensureCustom(), rows = custom.rows, H = rows.length, W = rows[0].length;
    custom.rows = rows.map((_, y) => (y === 0 || y === H - 1 ? '#'.repeat(W) : '#' + '.'.repeat(W - 2) + '#'));
    setTile(custom.rows, 1, 1, 'S');
    custom.startDir = 0;
  }
});

setArenaOpen(localStorage.getItem(ARENA_KEY) === 'open');
lastRobotCount = robots().length;
