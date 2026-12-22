/** Shapes the survey cannot give: outlines say where these stand, and what they look like is modelled here, simple enough to be known from the lap. */
import type { P3 } from './solid';
import { paint, type Paint, type Solid } from './solid';
import type { Style } from './regions';

export interface Site {
  solid: Solid;
  /** From survey metres to the race's. */
  at(x: number, z: number): [number, number];
  heightAt(x: number, z: number): number;
  /** A place beside the lap: share of a lap, metres to the right. */
  beside(share: number, right: number): [x: number, z: number, alongX: number, alongZ: number];
}
export interface Landmarks {
  /** Buildings of the survey that make way: around a place (survey metres), only those off the ground with `parts`. */
  gone?: readonly { x: number; z: number; r: number; parts?: boolean; tall?: number }[];
  /** How the building over a place looks. */
  looks?: readonly { x: number; z: number; style: Style; colour: string; mansard?: boolean; flat?: boolean }[];
  draw?(site: Site): void;
}

const white = paint('eceeee', 'steel'), grey = paint('9aa0a4', 'steel');

/** An observation wheel standing in the plane of (ux, uz). */
function wheel({ solid }: Site, [x, z]: [number, number], ground: number, radius: number, [ux, uz]: [number, number], cabins: number, look: { rim: string; glow: string; cabin: string; legs: number }) {
  const hub = ground + radius * 1.09 + 4, nx = -uz, nz = ux, rim = paint(look.rim, 'steel'), light = paint(look.glow, 'neon'), cabin = paint(look.cabin, 'pane');
  const on = (t: number, r: number, off: number): P3 => [x + ux * r * Math.cos(t) + nx * off, hub + r * Math.sin(t), z + uz * r * Math.cos(t) + nz * off];
  const steps = 72, ring = (r: number, off: number) => Array.from({ length: steps }, (_, k) => on(2 * Math.PI * k / steps, r, off)), wide = radius * .035;
  for (const off of [-wide, wide]) solid.tube(ring(radius, off), radius * .008, 6, rim, true);
  solid.tube(ring(radius * .955, 0), radius * .006, 5, rim, true);
  solid.tube(ring(radius * 1.012, 0), radius * .005, 4, light, true);
  for (let k = 0; k < steps; k++) {
    const t = 2 * Math.PI * k / steps, next = 2 * Math.PI * (k + 1) / steps;
    solid.beam(on(t, radius, -wide), on(t, radius, wide), .18, .18, rim);
    solid.beam(on(t, radius, k % 2 ? -wide : wide), on(next, radius * .955, 0), .14, .14, rim);
  }
  for (let k = 0; k < 28; k++) { const t = 2 * Math.PI * k / 28; solid.beam(on(t, 0, k % 2 ? -radius * .05 : radius * .05), on(t, radius * .955, 0), .1, .1, white); }
  for (let k = 0; k < cabins; k++) {
    const t = 2 * Math.PI * (k + .5) / cabins, [cx, cy, cz] = on(t, radius * 1.05, 0), s = radius * .032;
    solid.round(cx, cz, [[.01, cy - s], [s * .8, cy - s * .8], [s, cy], [s * .8, cy + s * .8], [.01, cy + s]], 10, cabin);
    solid.round(cx, cz, [[s * 1.02, cy - .25], [s * 1.02, cy + .05]], 10, light);
  }
  solid.beam(on(0, 0, -radius * .1), on(0, 0, radius * .1), radius * .05, radius * .05, rim);
  for (const side of [-1, 1]) for (const lean of look.legs === 4 ? [-.45, .45] : [-.55, 0, .55]) {
    const foot: P3 = [x + ux * radius * lean + nx * side * radius * .34, ground - 1, z + uz * radius * lean + nz * side * radius * .34];
    solid.tube([foot, on(0, 0, side * radius * .09)], radius * .018, 8, white);
  }
}

/** Rings one above the other: `profile` gives height, radius, and how far the middle has moved. */
function stack(solid: Solid, x: number, z: number, y: number, profile: readonly (readonly [height: number, radius: number, dx?: number, dz?: number])[], sides: number, look: Paint, square = 0) {
  solid.lathe(profile.map(([h, r, dx = 0, dz = 0]) => Array.from({ length: sides }, (_, k): P3 => {
    const t = -2 * Math.PI * (k + .5) / sides, c = Math.cos(t), s = Math.sin(t), m = 1 + square * (1 / Math.max(Math.abs(c), Math.abs(s)) - 1);
    return [x + dx + r * m * c, y + h, z + dz + r * m * s];
  })), look);
}

/** A tower of lattice on four legs, square in plan and curved inwards. */
function latticeTower(solid: Solid, x: number, z: number, y: number, height: number, foot: number, yaw: number, look: Paint, light: Paint) {
  const half = (h: number) => foot / 2 * (.06 + .94 * Math.exp(-h / height * 3.1)), c = Math.cos(yaw), s = Math.sin(yaw);
  const corner = (h: number, k: number, share = 1): P3 => { const [u, v] = [[-1, -1], [1, -1], [1, 1], [-1, 1]][k & 3], r = half(h) * share; return [x + (u * c + v * s) * r, y + h, z + (v * c - u * s) * r]; };
  const levels = Array.from({ length: 19 }, (_, i) => height * .93 * (i / 18) ** .85);
  for (let i = 0; i + 1 < levels.length; i++) for (let k = 0; k < 4; k++) {
    const thick = .25 + foot * .014 * (1 - i / 18), [low, high] = [levels[i], levels[i + 1]];
    solid.beam(corner(low, k), corner(high, k), thick, thick, look);
    if (low < height * .16) { solid.beam(corner(low, k, .62), corner(high, k, .62), thick * .7, thick * .7, look); continue; }
    solid.beam(corner(low, k), corner(high, k + 1), thick * .5, thick * .5, look);
    solid.beam(corner(low, k + 1), corner(high, k), thick * .5, thick * .5, look);
    solid.beam(corner(high, k), corner(high, k + 1), thick * .5, thick * .5, i % 3 === 1 ? light : look);
  }
  for (const [h, w] of [[height * .17, 1.12], [height * .36, 1.2], [height * .9, 2.2]]) solid.box(x, y + h, z, half(h) * 2 * w, height * .016, half(h) * 2 * w, yaw, look, false);
  solid.beam([x, y + height * .92, z], [x, y + height, z], .5, .5, look);
}

const flame = (solid: Solid, x: number, z: number, y: number, height: number, radius: number, turn: number) => {
  const c = Math.cos(turn), s = Math.sin(turn);
  stack(solid, x, z, y, Array.from({ length: 25 }, (_, i) => {
    const t = i / 24, r = radius * (t < .3 ? .9 + .2 * Math.sin(t / .3 * Math.PI / 2) : 1.1 * Math.cos((t - .3) / .7 * Math.PI / 2) ** .8), lean = radius * (.55 * t * t - .1 * Math.sin(t * Math.PI));
    return [height * t, Math.max(.05, r), c * lean, s * lean] as const;
  }), 28, paint('5f7d90', 'flame'));
};

export const LANDMARKS: Partial<Record<string, Landmarks>> = {
  'las-vegas': {
    gone: [{ x: 386, z: -544, r: 60 }, { x: -541, z: 462, r: 45 }, { x: 975, z: -3456, r: 45 }, { x: -174, z: -117, r: 30 }],
    draw(site) {
      const { solid, at, heightAt } = site;
      { // The sphere of screens, 157 m wide and 112 m high.
        const [x, z] = at(386, -544), y = heightAt(x, z) - 1, r = 78.5, middle = 112 - r;
        stack(solid, x, z, y, Array.from({ length: 33 }, (_, i) => { const t = -.45 + (Math.PI / 2 + .45) * i / 32; return [middle + r * Math.sin(t), Math.max(.05, r * Math.cos(t))] as const; }), 72, paint('3b4048', 'led'));
        stack(solid, x, z, y, [[0, 84], [7, 84], [7.2, 70]], 48, paint('2a2d31', 'pane'));
      }
      { const p = at(-174, -117); wheel(site, p, heightAt(...p), 76, [.17, .985], 28, { rim: 'e9ebec', glow: 'b04dff', cabin: '9fb4c2', legs: 4 }); }
      { const [x, z] = at(-541, 462); latticeTower(solid, x, z, heightAt(x, z), 165, 62, .1, paint('6d5a45', 'steel'), paint('ffb352', 'neon')); }
      { // The tower at the north end: a tripod under a pod.
        const [x, z] = at(975, -3456), y = heightAt(x, z), concrete = paint('d8d2c6', 'concrete');
        stack(solid, x, z, y, [[0, 22], [40, 13], [110, 8], [220, 6.5], [238, 8]], 20, concrete);
        stack(solid, x, z, y, [[236, 9], [246, 20], [256, 21], [266, 19], [276, 11], [281, 9]], 32, paint('4a5a66', 'pane'));
        stack(solid, x, z, y, [[245.5, 21.5], [247, 21.7]], 32, paint('ff4a7a', 'neon'));
        stack(solid, x, z, y, [[281, 4], [310, 2.2], [350, .3]], 10, white);
      }
    },
  },
  singapore: {
    gone: [{ x: 571, z: 157, r: 78, parts: true }, { x: 557, z: 156, r: 75, tall: 24 }],
    looks: [[284, 804], [228, 906], [317, 698]].map(([x, z]) => ({ x, z, style: 'glass' as const, colour: 'a9b6bd' })),
    draw(site) {
      const p = site.at(557, 156);
      wheel(site, p, site.heightAt(...p) + 4, 74, [.79, -.613], 28, { rim: 'dfe3e6', glow: '5aa0ff', cabin: '8fa6b5', legs: 4 });
    },
  },
  suzuka: { draw(site) {
    const [x, z, ax, az] = site.beside(.942, -89), l = Math.hypot(ax, az);
    wheel(site, [x, z], site.heightAt(x, z), 24, [ax / l, az / l], 26, { rim: 'e8e6e0', glow: 'ffd27a', cabin: 'c8503c', legs: 4 });
  } },
  baku: {
    gone: [{ x: -2236, z: 1506, r: 40 }, { x: -2327, z: 1420, r: 40 }, { x: -2259, z: 1337, r: 40 }, { x: -2531, z: 2360, r: 45 }],
    draw({ solid, at, heightAt }) {
      const middle = [-2274, 1421];
      for (const [fx, fz, h] of [[-2236, 1506, 182], [-2327, 1420, 165], [-2259, 1337, 161]]) {
        const [x, z] = at(fx, fz);
        flame(solid, x, z, heightAt(x, z) - 2, h, 24, Math.atan2(middle[1] - fz, middle[0] - fx));
      }
      { // The television tower.
        const [x, z] = at(-2531, 2360), y = heightAt(x, z);
        stack(solid, x, z, y, [[0, 14], [20, 8], [120, 5.5], [172, 4.5]], 16, paint('d5d3cc', 'concrete'));
        stack(solid, x, z, y, [[172, 5], [178, 13], [190, 13], [196, 6]], 24, paint('55626b', 'pane'));
        stack(solid, x, z, y, [[196, 3.5], [250, 2.2], [310, .4]], 10, paint('c9583f', 'steel'));
      }
      { // The old round tower by the shore, with its buttress.
        const [x, z] = at(-487, 361), y = heightAt(x, z), stone = paint('b9a27a', 'masonry');
        stack(solid, x, z, y - 1, [[0, 8.4], [29, 8.1], [29.02, 7], [28, 7], [28, .1]], 28, stone);
        solid.box(x + 9.5, y - 1, z, 9, 27, 4.6, 0, stone);
      }
    },
  },
  monaco: {
    looks: [{ x: 202, z: -299, style: 'stone', colour: 'efe0c0', mansard: true }, { x: 244, z: -222, style: 'stone', colour: 'f0e4cb', mansard: true }, { x: 151, z: -310, style: 'stone', colour: 'efe3cc' },
      { x: -434, z: 653, style: 'stone', colour: 'eadcb8' }, { x: -37, z: 692, style: 'stone', colour: 'e9e0cc' }, { x: 352, z: -253, style: 'slab', colour: 'efe6d6' }],
  },
  'yas-marina': {
    gone: [{ x: 95, z: 242, r: 20 }],
    looks: [{ x: 123, z: 241, style: 'ribbon', colour: 'e8eaec', flat: true }, { x: -19, z: 260, style: 'ribbon', colour: 'e8eaec', flat: true }],
    draw({ solid, at, heightAt }) {
      const net = paint('dfe3e8', 'steel'), glow = paint('7a5cff', 'neon'), [x, z] = at(52, 251), y = Math.max(heightAt(...at(123, 241)), heightAt(...at(-19, 260))), columns = 62, rows = 18;
      // The wing over the lap that joins the two halves of the hotel.
      const [bx, bz] = at(80, 246);
      solid.box(bx, y + 11, bz, 92, 8.5, 15, .13, paint('b9c4cb', 'pane'), false);
      solid.box(bx, y + 10.4, bz, 93, .6, 16, .13, white, false);
      solid.box(bx, y + 19.5, bz, 93, .5, 16, .13, white, false);
      // Over all of it a shell of steel and glass: a net of diamonds that glows after dark.
      const p = (i: number, j: number): P3 => {
        const u = i / columns * 2 - 1, v = j / rows * 2 - 1, wide = 44 * (1 - .5 * u ** 4) + 5 * Math.sin(u * 6), long = 116;
        const crown = 47 + 9 * Math.cos(u * 4.2) + 4 * Math.sin(u * 2.6), side = Math.abs(v) ** 2.6, end = Math.abs(u) ** 6;
        return [x + u * long * .991 - v * wide * .131, y + 15 + crown * (1 - side) * (1 - .8 * end), z - u * long * .131 + v * wide * .991];
      };
      for (let i = 0; i <= columns; i++) for (let j = 0; j <= rows; j++) if ((i + j) % 2 === 0) {
        const middle = p(i, j);
        for (const b of [-1, 1]) if (i < columns && j + b >= 0 && j + b <= rows) solid.beam(middle, p(i + 1, j + b), .32, .32, net);
        if (i + 2 <= columns && (j === 0 || j === rows)) solid.beam(middle, p(i + 2, j), .6, .6, net);
        solid.round(middle[0], middle[2], [[.01, middle[1] - .7], [.75, middle[1]], [.01, middle[1] + .7]], 5, glow);
      }
    },
  },
  jeddah: { looks: [{ x: 315, z: 902, style: 'glass', colour: 'b9c6cc' }] },
  cota: { gone: [{ x: -278, z: 117, r: 14 }], draw({ solid, at, heightAt }) {
    const [x, z] = at(-278, 117), y = heightAt(x, z), red = paint('b3202b', 'steel');
    stack(solid, x, z, y, [[0, 3.4], [68, 3]], 12, white);
    solid.box(x, y + 66, z, 17, 1.2, 11, .4, grey, false);
    solid.box(x, y + 67.2, z, 16, 2.6, 10, .4, paint('5b7080', 'pane'), false);
    // A bundle of tubes sweeps up over the platform and falls away behind it.
    for (let k = -4; k <= 4; k++) solid.tube(Array.from({ length: 26 }, (_, i): P3 => { const t = i / 25, u = k * .85 * (1 + t), v = -9 - 20 * (1 - t) ** 2 + (t > .8 ? (t - .8) * 90 : 0); return [x + u * Math.cos(.4) + v * Math.sin(.4), y + Math.min(77, 80 * t ** .8) , z - u * Math.sin(.4) + v * Math.cos(.4)]; }), .2, 5, red);
  } },
  'mexico-city': { looks: [{ x: -954, z: -403, style: 'ribbon', colour: 'b8a58a' }], gone: [{ x: -954, z: -403, r: 30 }], draw({ solid, at, heightAt }) {
    const [x, z] = at(-954, -403), y = heightAt(x, z);
    stack(solid, x, z, y - 1, [[0, 72], [9, 72], [9.5, 70]], 48, paint('b9b2a4', 'concrete'));
    stack(solid, x, z, y, [[8, 69], [15, 66], [24, 56], [31, 42], [35, 26], [37, 10], [37.4, .1]], 48, paint('a4683f', 'sheet'));
  } },
};
