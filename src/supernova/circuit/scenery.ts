import type { Part } from '../contract';
import { Batch, frame, type Point } from './geometry';
import { HALF_WIDTH, LENGTH, pointAt } from './index';
import { BEVEL, BLOCK, HALF_LAP, KERB_WIDTH, STRAIGHT, kerbHeight } from './profile';

function materials() {
  return {
    asphalt: new Batch('Circuit asphalt', 0x4d535a, 0.85, 'asphalt'),
    line: new Batch('Edge lines and grid paint', 0xf4f3e9),
    rubber: new Batch('Grid rubber', 0x1b1c1e, 0.93, 'roadPaint'),
    red: new Batch('Red kerb blocks', 0xd62e35, 0.7, 'kerb'),
    white: new Batch('White kerb blocks', 0xf6f4ef, 0.7, 'kerb'),
    grass: new Batch('Clipped verges', 0x79934c, 0.95, 'grass'),
    meadow: new Batch('Headland grass', 0x627f47, 1, 'grass'),
    rail: new Batch('Galvanised guard rails', 0xa8b7bd, 0.39, undefined, 0.6),
    wall: new Batch('Concrete crash barriers', 0xc5c9c5),
    steel: new Batch('Gantry and fence steel', 0x384654, 0.46, undefined, 0.55),
    navy: new Batch('Pit and gantry fascia', 0x122d43, 0.52),
    teal: new Batch('Lagoon racing stripe', 0x00a9ac, 0.42),
    gold: new Batch('Braking chevrons and bay lines', 0xffb627, 0.66),
    lamp: new Batch('Floodlights and pit lamps', 0xfff4d8, 0.21, 'lamp'),
    glass: new Batch('Race control glazing', 0x30627b, 0.17, 'glass', 0.22),
    shell: new Batch('Pit cantilevers', 0xe5e8e7, 0.55),
    concrete: new Batch('Pit apron and terraces', 0x949da0),
    canopy: new Batch('Grandstand wing roofs', 0xe9ede9, 0.55),
    seat: new Batch('Grandstand seating', 0x29658a),
    coral: new Batch('Coral spectator section', 0xe05639),
    faces: new Batch('Spectators', 0xac775b),
    bark: new Batch('Palm trunks', 0x82684b),
    pine: new Batch('Maritime pines', 0x244e3e, 1),
    leaf: new Batch('Palm fronds', 0x50763c, 1),
    rock: new Batch('Breakwater basalt', 0x6e7677, 1),
    sand: new Batch('Limestone bluff', 0xc2ad8b, 1),
    sea: new Batch('Open water', 0x246788, 0.23),
    inlet: new Batch('Harbour shallows', 0x218e9b, 0.28),
    foam: new Batch('Whitecaps', 0xa2d7d3, 0.45),
    sail: new Batch('Sailboats', 0xf3f0de),
    ridge: new Batch('Island silhouettes', 0x637f8b, 1),
    hill: new Batch('Coastal hills', 0x49685e, 1),
  };
}

type Kit = ReturnType<typeof materials>;

function finish(m: Kit, assembly?: string) {
  for (const batch of Object.values(m)) batch.flush(assembly);
}

function noise(i: number) {
  const n = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return n - Math.floor(n);
}

function at(s: number, l: number, y: number): Point {
  const { x, z } = pointAt(s, l);
  return [x, y, z];
}

function strip(mesh: Batch, from: number, to: number, left: number, right: number, raised = false) {
  const p = (s: number, l: number) => at(s, l, raised ? kerbHeight(s, l) : 0);
  const a = p(from, left), b = p(from, right), c = p(to, right), d = p(to, left);
  // Where two bevels meet, the diagonal follows their ridge, not the ground.
  if (a[1] + c[1] < b[1] + d[1]) mesh.quad(b, c, d, a);
  else mesh.quad(a, b, c, d);
}

function pavement(m: Kit) {
  const edge = HALF_WIDTH;
  const offsets = [edge, edge + BEVEL, edge + KERB_WIDTH - BEVEL, edge + KERB_WIDTH];
  function section(a: number, b: number, block: number) {
    strip(m.asphalt, a, b, -edge + 0.36, edge - 0.36);
    for (const side of [-1, 1]) {
      const band = (mesh: Batch, lo: number, hi: number, raised = false) => {
        if (side > 0) strip(mesh, a, b, lo, hi, raised);
        else strip(mesh, a, b, -hi, -lo, raised);
      };
      band(m.line, edge - 0.36, edge - 0.18);
      band(m.asphalt, edge - 0.18, edge);
      const kerb = kerbHeight((a + b) / 2, side * (edge + BEVEL)) > 0;
      if (kerb) {
        for (let i = 1; i < offsets.length; i++) {
          band(block % 2 === 0 ? m.red : m.white, offsets[i - 1], offsets[i], true);
        }
      }
      band(m.grass, kerb ? edge + KERB_WIDTH : edge, 16);
    }
  }
  for (const base of [0, HALF_LAP]) {
    for (let i = 0; i < STRAIGHT / BLOCK; i++) section(base + i * BLOCK, base + (i + 1) * BLOCK, i);
    // Six chords per paint block keep the outer edge within 0.5 mm of the analytic arc.
    const step = (HALF_LAP - STRAIGHT) / 480;
    for (let i = 0; i < 480; i++) {
      section(base + STRAIGHT + i * step, base + STRAIGHT + (i + 1) * step, Math.floor(i / 6));
    }
  }
}

function grid(m: Kit) {
  function mark(mesh: Batch, x: number, z: number, w: number, d: number) {
    const h = 0.004;
    mesh.quad([x, h, z], [x, h, z + d], [x + w, h, z + d], [x + w, h, z]);
  }
  for (let i = 0; i < 22; i++) {
    const x = i % 2 ? 3.2 : -3.2, z = 119 - 5.4 * i;
    mark(m.line, x - 1.48, z, 2.96, 0.13);
    mark(m.gold, x - 0.14, z - 0.72, 0.28, 0.53);
    for (const side of [-1, 1]) {
      mark(m.line, x + 1.42 * side - 0.06, z - 1.45, 0.12, 1.45);
      mark(m.line, x + 1.42 * side - 0.06, z - 5, 0.12, 0.64);
      mark(m.rubber, x + 0.79 * side - 0.14, z - 4.8, 0.28, 2.9 + noise(i));
    }
    finish(m, `Grid-${i + 1}`);
  }
  for (let i = 0; i < 40; i++) mark(m.line, -7 + i * 0.35, 124 + i % 2 * 0.35, 0.35, 0.35);
  mark(m.line, -7.1, 125, 14.2, 0.22);
  for (let i = 0; i < 12; i++) mark(m.line, 5.65, 205 + 4 * i, 0.13, 1.9);
}

function barriers(m: Kit) {
  for (const base of [0, HALF_LAP]) {
    for (let i = 0; i < 100; i++) {
      const station = (j: number) => base + (j <= 60 ? j * 6 : STRAIGHT + (j - 60) * (HALF_LAP - STRAIGHT) / 40);
      const a = station(i), b = station(i + 1);
      for (const side of [-1, 1]) {
        const l = 14 * side;
        const rail = (mesh: Batch, y: number, w: number, h: number, inset = 0) => {
          const d = l - inset * side;
          mesh.beam(at(a, d, y), at(b, d, y), w, h);
        };
        const seafront = base > 0 && i < 60 && side === 1;
        if (seafront || side < 0 && i >= 60) {
          for (const h of [0.24, 0.56, 0.88]) rail(m.rail, h, 0.16, 0.25, 0.12);
          m.steel.beam(at(a, l, 0), at(a, l, 1.05), 0.18);
          continue;
        }
        rail(i >= 60 && i % 4 < 2 ? m.teal : m.wall, 0.52, 0.6, 1.04);
        rail(i % 8 < 4 ? m.navy : m.teal, 0.89, 0.045, 0.19, 0.31);
        rail(m.rail, 1.09, 0.36, 0.1);
        m.steel.beam(at(a, l, 1), at(a, l, 3.64), 0.088);
        m.steel.beam(at(a, l, 3.64), at(a, l - 0.5 * side, 4.14), 0.076);
        rail(m.steel, 2.24, 0.032, 0.032);
        rail(m.steel, 3.62, 0.05, 0.05);
        rail(m.steel, 4.14, 0.05, 0.05, 0.5);
      }
      if (i >= 60 && i % 3 === 1) {
        const { x, z, yaw } = pointAt((a + b) / 2, 13.6);
        const p = frame(x, z, yaw);
        m.navy.box(x, 2.06, z, 0.12, 1.84, 3.6, yaw);
        for (const v of [-1.6, 0.04]) {
          const q = (h: number, d: number) => p(0.072, h, v + d);
          m.gold.quad(q(1.28, 0), q(2.06, 0.84), q(2.06, 1.51), q(1.28, 0.67));
          m.gold.quad(q(2.06, 0.84), q(2.84, 0), q(2.84, 0.67), q(2.06, 1.51));
        }
      }
    }
    finish(m, `Barriers-${base === 0 ? 'pit' : 'coast'}`);
    for (let n = 1; n <= 3; n++) {
      const { x, z, yaw } = pointAt(base + STRAIGHT - n * 50, 12.2);
      const p = frame(x, z, yaw);
      m.steel.box(x, 0.91, z, 0.13, 1.82, 0.16);
      m.shell.box(x, 2.03, z, 2.22, 1.48, 0.13);
      for (let k = 0; k < n; k++) {
        const offset = (k - (n - 1) / 2) * 0.53;
        m.navy.beam(p(offset - 0.18, 1.48, -0.09), p(offset + 0.18, 2.58, -0.09), 0.04, 0.29);
      }
      finish(m, `Brake-board-${base === 0 ? 'pit' : 'coast'}-${n * 50}`);
    }
  }
}

function lighting(m: Kit, lamps?: number[]) {
  for (const s of [128, HALF_LAP + 179]) {
    const { x, z, yaw } = pointAt(s);
    const p = frame(x, z, yaw);
    for (const side of [-1, 1]) {
      m.steel.beam(p(15 * side, 0, 0), p(15 * side, 8.48, 0), 0.67);
      m.steel.beam(p(15 * side, 4, 0), p(11.6 * side, 7.26, 0), 0.31);
      m.teal.beam(p(15 * side, 0, 0), p(15 * side, 2.6, 0), 0.75);
    }
    m.navy.box(x, 7.77, z, 30, 1.85, 1.32);
    m.teal.box(x, 8.56, z, 30.6, 0.23, 1.43);
    m.rail.box(x, 6.84, z, 30.6, 0.14, 1.43);
    for (let i = -6; i <= 6; i++) {
      m.lamp.beam(p(i * 2 - 0.64, 6.71, 0), p(i * 2 + 0.64, 6.71, 0), 0.34, 0.1);
      const ribbon = i % 3 === 0 ? m.shell : m.teal;
      ribbon.beam(p(i * 2 - 0.6, 7.1, -0.69), p(i * 2 + 0.6, 8.32, -0.69), 0.08, 0.54);
    }
    if (s === 128) {
      m.steel.box(x, 6.04, z, 5.13, 1.52, 0.58);
      for (let i = -2; i <= 2; i++) {
        m.navy.box(x + i, 6.02, z - 0.33, 0.87, 1.32, 0.14);
        for (const h of [5.72, 6.32]) m.lamp.box(x + i, h, z - 0.44, 0.45, 0.34, 0.1);
      }
    }
    finish(m, s === 128 ? 'Start-gantry' : 'Coast-gantry');
  }
  for (let i = 0; i < 28; i++) {
    const side = i % 2 ? -1 : 1;
    const { x, z, yaw } = pointAt((i + 0.43) * LENGTH / 28, side * 15.7);
    const p = frame(x, z, yaw);
    m.steel.taper(x, z, 0, 12.8, 0.23, 0.12);
    m.steel.beam(p(0, 11.5, 0), p(3 * side, 13.2, 0), 0.17);
    m.rail.beam(p(0, 12.7, 0), p(3 * side, 13.2, 0), 0.16);
    m.navy.box(...p(3 * side, 13, 0), 1.6, 0.48, 4.2, yaw);
    for (let j = -2; j <= 2; j++) {
      const bulb = p(3.28 * side, 12.76, 0.78 * j);
      if (j === 0) lamps?.push(...bulb);
      m.lamp.box(...bulb, 1.22, 0.26, 0.67, yaw);
    }
    finish(m, `Mast-${i + 1}`);
  }
}

function pits(m: Kit) {
  m.concrete.box(29, 0.01, 135, 29, 0.1, 220);
  m.navy.box(33, 2.5, 135, 18, 5, 220);
  m.shell.box(31.5, 5.12, 135, 22, 0.41, 221);
  m.glass.box(32, 7, 135, 18, 3.4, 219);
  m.shell.box(31, 8.81, 135, 22, 0.33, 222);
  m.teal.box(20, 8.64, 135, 0.16, 0.47, 222);
  m.rail.box(21.1, 6.23, 135, 0.11, 0.12, 220);
  m.shell.box(23.9, 2.42, 244.8, 1.12, 4.84, 0.44);
  finish(m, 'Pit-building');
  for (let i = 0; i < 22; i++) {
    const z = 30 + i * 10;
    const trim = i % 4 === 0 ? m.gold : m.teal;
    m.shell.box(23.9, 2.42, z - 4.78, 1.12, 4.84, 0.44);
    m.steel.box(23.85, 2.05, z, 0.46, 4.1, 8.96);
    for (let j = 0; j < 6; j++) m.rail.box(23.58, 0.54 + 0.6 * j, z, 0.055, 0.077, 8.9);
    trim.box(23.35, 4.41, z, 0.48, 0.67, 9.47);
    m.lamp.box(22, 4.85, z, 0.42, 0.18, 6.8);
    m.gold.box(19.45, 0.067, z - 4.75, 7.2, 0.012, 0.13);
    m.shell.box(22.94, 7, z - 4.9, 0.32, 3.45, 0.28);
    m.steel.box(22.96, 7, z, 0.15, 3.3, 0.13);
    m.rail.box(21.1, 5.76, z, 0.09, 0.94, 0.09);
    m.shell.beam([22.9, 5.32, z - 4.9], [20.1, 8.7, z - 4.9], 0.24);
    m.steel.beam([20.24, 8.88, z - 4.9], [29, 10.55, z - 4.9], 0.13);
    m.steel.beam([29, 8.9, z - 4.9], [29, 10.55, z - 4.9], 0.17);
    finish(m, `Garage-${i + 1}`);
  }
  for (let floor = 0; floor < 4; floor++) {
    const y = 10.52 + floor * 3.48;
    m.glass.box(29 - floor, y, 128, 14.4, 3.26, 25 - floor * 2);
    m.shell.box(28.6 - floor, y + 1.71, 128, 17, 0.38, 27 - floor * 2);
    m.teal.box(20.1 - floor, y + 1.62, 128, 0.15, 0.24, 27 - floor * 2);
    for (let i = -4; i <= 4; i++) m.steel.box(21.77 - floor, y, 128 + 2.2 * i, 0.16, 3.26, 0.13);
  }
  for (const z of [123, 130]) m.rail.taper(26, z, 22.7, z === 123 ? 30 : 26, 0.14, 0.046);
}

function grandstand(m: Kit, x: number, z: number, yaw: number) {
  const p = frame(x, z, yaw);
  const shirts = [m.teal, m.coral, m.gold, m.shell, m.navy, m.seat];
  for (let row = 0; row < 14; row++) {
    const u = -row * 0.95, h = 1.5 + 0.52 * row;
    m.concrete.box(...p(u, h - 0.32, 0), 0.96, 0.64, 58, yaw);
    m.seat.box(...p(u - 0.19, h + 0.18, 0), 0.51, 0.36, 58, yaw);
    for (let col = 0; col < 80; col++) {
      const n = 80 * row + col + z;
      if (col % 16 < 2 || noise(n) < 0.22) continue;
      const v = (col - 40) * 0.72, top = h + 0.91 + 0.22 * noise(n * 3);
      const shirt = shirts[Math.floor(noise(2 * n + 7) * shirts.length)];
      shirt.quad(p(u, h + 0.34, v - 0.24), p(u, top, v - 0.18), p(u, top, v + 0.18), p(u, h + 0.34, v + 0.24));
      m.faces.quad(p(u, top, v - 0.1), p(u, top + 0.23, v - 0.1), p(u, top + 0.23, v + 0.1), p(u, top, v + 0.1));
    }
  }
  m.navy.box(...p(-6.5, 0.6, 0), 13.8, 1.2, 58, yaw);
  m.steel.box(...p(-12.85, 4.4, 0), 0.32, 8.8, 58, yaw);
  for (let i = -2; i <= 2; i++) {
    const v = i * 11.6;
    m.rail.beam(p(0.5, 2.33, v - 5.32), p(-12.6, 9.54, v - 5.32), 0.085);
    m.steel.beam(p(-13.7, 0, v), p(-13.7, 16.65, v), 0.38);
    m.steel.beam(p(-13.7, 6.2, v), p(-5.8, 12.24, v), 0.29);
    m.steel.beam(p(-13.7, 16.65, v), p(0.6, 12.18, v), 0.109);
    m.canopy.beam(p(-15.4, 13.58, v), p(2.1, 11.91, v), 11.59, 0.38);
    m.teal.box(...p(2.1, 11.84, v), 0.28, 0.64, 11.6, yaw);
    m.navy.box(...p(2.03, 11.34, v), 0.32, 0.42, 11.6, yaw);
    m.lamp.box(...p(1.72, 11.22, v), 0.25, 0.18, 8.3, yaw);
  }
}

function vegetation(m: Kit) {
  function palm(x: number, z: number, h: number) {
    m.bark.taper(x, z, 0, h, 0.27, 0.14, 6);
    for (let i = 0; i < 9; i++) {
      const p = frame(x, z, 2.4 * i + h);
      const reach = h * (0.24 + 0.14 * noise(i + z));
      const a = p(0, h - 0.2, 0), b = p(-0.44, h + 0.54, reach * 0.47);
      const c = p(0, h - noise(i + x) * 1.68, reach), d = p(0.44, h + 0.54, reach * 0.47);
      const leaf = i % 3 === 1 ? m.pine : m.leaf;
      leaf.quad(a, b, c, d);
      leaf.quad(d, c, b, a);
    }
    finish(m, `Palm-${++palmCount}`);
  }
  let palmCount = 0;
  for (let i = 0; i < 26; i++) {
    palm(125 - 6 * noise(i), 10 + 13 * i, 7 + 5 * noise(i * 2));
    palm(-21 - 7 * noise(i + 11), 223 + i * 5.6, 7 + 5 * noise(i * 3));
  }
  for (let i = 0; i < 142; i++) {
    const x = i < 82 ? -46 - 66 * noise(i) : 56 + 52 * noise(i);
    const z = i < 82 ? -64 + 488 * noise(i + 31) : 36 + 285 * noise(i + 31);
    const h = 6 + 13 * noise(i + 51);
    m.bark.taper(x, z, -0.1, h * 0.7, 0.33, 0.16, 5);
    m.pine.taper(x, z, h * 0.38, h * 0.84, 0.24 * h, h * 0.069, 7);
    m.leaf.taper(x, z, h * 0.62, h, h * 0.18, 0.11, 7);
    finish(m, `Pine-${i + 1}`);
  }
}

function harbour(m: Kit) {
  m.meadow.quad([-530, -0.03, -360], [-530, -0.03, 465], [181, -0.03, 465], [181, -0.03, -360]);
  m.sea.quad([-1400, -3.1, -1300], [-1400, -3.1, 1580], [1560, -3.1, 1580], [1560, -3.1, -1300]);
  m.inlet.quad([0, -3, -215], [0, -3, 566], [283, -3, 535], [256, -3, -137]);
  m.sand.quad([181, -3.2, -360], [181, 0, -360], [181, 0, 465], [181, -3.2, 465]);
  m.sand.quad([-530, -3.2, 465], [181, -3.2, 465], [181, 0, 465], [-530, 0, 465]);
  for (let i = 0; i < 96; i++) {
    const z = -70 + i * 5.6;
    m.rock.box(183 + noise(i), -2.1, z, 5 + 4 * noise(i), 3 + noise(i), 6.4, noise(i) * 1.9);
    const x = 197 + 281 * noise(i - 2);
    m.foam.tri([x, -2.9, z], [x + 3, -2.9, z + 0.67], [x + 4 + 10 * noise(i), -2.9, z + 0.6]);
  }
  finish(m, 'Shore');
  for (let i = 0; i < 13; i++) {
    const h = 10 + noise(i + 7) * 12;
    const p = frame(218 + 130 * noise(i), -12 + i * 42, noise(i + 1) * 2 - 1);
    m.sail.beam(p(0, -2.66, -6), p(0, -2.66, 5), 3.2, 1.6);
    m.steel.beam(p(0, -2, 0), p(0, h, 0), 0.14);
    for (const side of [-1, 1]) {
      const a = p(0, 0, 0), b = p(0, h - (side > 0 ? 4 : 0.3), 0), c = p(0, 0, 6.8 * side);
      const cloth = i % 4 === 1 && side > 0 ? m.teal : m.sail;
      cloth.tri(a, b, c);
      cloth.tri(c, b, a);
    }
    finish(m, `Sailboat-${i + 1}`);
  }
  // Cape beacon, visible down the pit straight.
  m.rock.taper(23, 444, -0.1, 3.2, 6.8, 4, 12);
  for (let i = 0; i < 4; i++) {
    (i % 2 ? m.coral : m.shell).taper(23, 444, 3.2 + i * 4, 7.2 + i * 4, 3 - i * 0.3, 2.7 - i * 0.3, 16);
  }
  m.navy.taper(23, 444, 19.2, 20.2, 2.6, 2.6, 16);
  m.lamp.taper(23, 444, 20.2, 22.6, 1.51, 1.51, 12);
  m.coral.taper(23, 444, 22.6, 24, 2.2, 0.29, 16);
  finish(m, 'Lighthouse');
  for (let i = 0; i < 24; i++) {
    const x = -205 + noise(i + 17) * 67, z = -50 + 20 * i, h = 18 + noise(i + 33) * 47;
    m.glass.box(x, h / 2, z, 18, h, 15);
    for (let y = h; y > 0; y -= 4.2) m.shell.box(x, y, z, 19.4, 0.62, 16.4);
    m.navy.box(x, h + 1.2, z, 10, 2.4, 9);
    finish(m, `Tower-${i + 1}`);
  }
  for (let i = 0; i < 42; i++) {
    const t = 2 * Math.PI * i / 42;
    const island = Math.cos(t) > 0.2;
    const r = 406 + 140 * noise(i + 10);
    const x = 76 + r * Math.cos(t), z = 180 + (r + 113) * Math.sin(t);
    const h = (island ? 16 : 65) + (island ? 48 : 117) * noise(i + 12);
    m.ridge.taper(x, z, -5, h, 94 + 55 * noise(i + 2), 13 + 24 * noise(i + 3), 7);
    if (!island) m.hill.taper(0.76 * x, 0.82 * z, -4, h * 0.48, 104, 24, 7);
  }
}

export function buildCircuit(lamps?: number[]): Part[] {
  const kit = materials();
  pavement(kit);
  finish(kit);
  grid(kit);
  finish(kit, 'Finish-line');
  barriers(kit);
  lighting(kit, lamps);
  pits(kit);
  finish(kit, 'Race-control');
  for (const z of [46, 110, 174]) {
    grandstand(kit, -21, z, 0);
    finish(kit, `Grandstand-${z}`);
  }
  grandstand(kit, 76, -100, -Math.PI / 2);
  finish(kit, 'Grandstand-coast');
  vegetation(kit);
  harbour(kit);
  finish(kit, 'Headlands');
  return Object.values(kit).flatMap(batch => batch.parts);
}
