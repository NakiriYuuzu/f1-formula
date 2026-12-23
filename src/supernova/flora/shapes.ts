/**
 * Builds the meshes of a plant: trunk and branches as tubes, leaves as cards with a spray on each. A crown grows by space
 * colonisation (Runions, Lane and Prusinkiewicz, "Modeling trees with a space colonization algorithm", 2007): points in the
 * crown stand for light, the nearest twig grows towards them, and thickness follows from what a branch carries. No DOM, no three.
 */
import { clamp01, lerp, nextRandom, smoothstep, TAU, type RngState } from '../../core/math';
import { speciesOf, SPRAYS, type BushForm, type CrownForm, type FirForm, type PalmForm, type Species, type SpeciesName } from './species';

type V = [number, number, number];
const add = (a: V, b: V, k = 1): V => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mix = (a: V, b: V, t: number): V => add(a, sub(b, a), t);

/** Bytes of a vertex: place (3 floats), normal and openness to the sky (snorm8), place in the picture over UV_REACH (unorm16), then unorm8: picture, phase, flutter, leaf. */
export const PLANT_VERTEX = 24;
export const UV_REACH = 16;
/** Metres of a trunk that a picture of bark covers. */
const BARK = 1.7;
/** How leafy a vertex is: wood, a withered frond, a leaf. */
const WOOD = 0, DRY = .5, LEAF = 1;

export interface PlantMesh { first: number; count: number }
export interface Plant {
  vertices: Uint8Array<ArrayBuffer>;
  indices: Uint16Array<ArrayBuffer>;
  /** the whole plant, then with fewer and larger cards */
  meshes: [near: PlantMesh, middle: PlantMesh];
  /** the crown as an ellipsoid: height of its middle, its radii across and up (m) */
  crown: [middle: number, across: number, up: number];
  /** what a picture of it must hold: half its width, its foot and its top (m) */
  extent: [half: number, foot: number, top: number];
}

interface Card { at: V; up: V; face: V; width: number; height: number; phase: number; leaf: number; flutter: number;
  /** the half of the picture it shows, -1 left, 1 right, 0 all, and the parts of its length */ side: number; from: number; to: number; }
interface Tube { points: V[]; radii: number[]; phase: number }

class Growth {
  readonly random: () => number;
  readonly cards: Card[] = [];
  readonly tubes: Tube[] = [];
  constructor(seed: number) {
    const state: RngState = { s: Math.imul(seed + 1, 2654435761) >>> 0 };
    this.random = () => nextRandom(state);
  }
  range(low: number, high: number) { return low + (high - low) * this.random(); }
  /** a direction with every component between -1 and 1 */
  any(): V { return [this.range(-1, 1), this.range(-1, 1), this.range(-1, 1)]; }
  normal() { return Math.sqrt(-2 * Math.log(1 - this.random())) * Math.cos(TAU * this.random()); }
  card(card: Partial<Card> & Pick<Card, 'at' | 'up' | 'face' | 'width' | 'height'>) {
    const up = unit(card.up), face = unit(add(card.face, up, -dot(card.face, up)));
    this.cards.push({ phase: this.random(), leaf: LEAF, flutter: 1, side: 0, from: 0, to: 1, ...card, up, face });
  }
}

function growCrown(g: Growth, form: CrownForm, height: number) {
  const base = form.base * height, depth = height - base, across = form.radius * height, step = Math.max(.42, height * .034);
  const width = (t: number) => across * (t < form.widest ? Math.sin(Math.PI / 2 * clamp01(t / form.widest)) ** form.below
    : Math.cos(Math.PI / 2 * clamp01((t - form.widest) / (1 - form.widest))) ** form.above);
  const spot = (t: number, out: number, angle: number): V => [Math.cos(angle) * out * width(t), base + t * depth, Math.sin(angle) * out * width(t)];
  // Light: evenly in the crown, more of it towards the outside, or in groups that leave sky between them.
  const light: V[] = [], count = Math.round(380 + 160 * Math.min(2, across * depth / 60));
  const groups = Array.from({ length: form.clumps }, (_, i) => spot(.06 + .88 * ((i * .618 + g.range(0, .2)) % 1), g.range(.5, .92), i * 2.4 + g.range(-.4, .4)));
  for (let i = 0; i < count; i++) {
    const inGroup = groups.length && g.random() > form.filled, spreadAcross = across * .19, t = g.random();
    const p = inGroup ? add(groups[i % groups.length], [g.normal() * spreadAcross, g.normal() * Math.min(spreadAcross, depth * .13), g.normal() * spreadAcross])
      : spot(t, g.random() ** .4, g.range(0, TAU));
    if (p[1] > base * .92 && p[1] < height) light.push(p);
  }
  const place: V[] = [[0, -.3, 0]], parent = [-1], children = [0], trunkTop = base + depth * form.leader * .92;
  const lean = (form.lean ?? .15) * height * .06, way = g.range(0, TAU), wave = g.range(0, TAU);
  for (let y = step; y < Math.max(trunkTop, base * .95); y += step) {
    const s = y / height, off = lean * (s * s * 2 + .35 * Math.sin(s * 7 + wave));
    children[place.length - 1]++;
    parent.push(place.length - 1);
    place.push([Math.cos(way) * off, y, Math.sin(way) * off]);
    children.push(0);
  }
  const reach = step * 7.5, kill = step * 1.75, nearest = light.map(() => -1), distance = light.map(() => Infinity);
  let known = 0;
  for (let round = 0; round < 90 && light.length; round++) {
    // Only what has grown since the last round can have come nearer.
    for (let i = light.length - 1; i >= 0; i--) {
      const p = light[i];
      for (let n = known; n < place.length; n++) {
        const q = place[n], d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        if (d < distance[i]) { distance[i] = d; nearest[i] = n; }
      }
      if (distance[i] < kill) { light.splice(i, 1); nearest.splice(i, 1); distance.splice(i, 1); }
    }
    known = place.length;
    const pull = new Map<number, V>();
    light.forEach((p, i) => { if (distance[i] < reach || round < 8) pull.set(nearest[i], add(pull.get(nearest[i]) ?? [0, 0, 0], unit(sub(p, place[nearest[i]])))); });
    for (const [n, sum] of pull) {
      if (children[n] > 3) continue;
      const along = parent[n] < 0 ? [0, 1, 0] as V : unit(sub(place[n], place[parent[n]]));
      const to = unit(add(add(add(unit(sum), along, .35), [0, form.rise, 0], .4), g.any(), .22)), p = add(place[n], to, step);
      if (p[1] > height * .985) continue;
      children[n]++;
      parent.push(n);
      place.push(p);
      children.push(0);
    }
    if (place.length === known) break;
  }

  // A branch is as thick as what it carries.
  const load = place.map(() => 0), first = place.map(() => -1);
  for (let n = place.length - 1; n >= 0; n--) {
    load[n] = load[n] ? load[n] ** (1 / 2.35) : 1;
    const up = parent[n];
    if (up < 0) continue;
    load[up] += load[n] ** 2.35;
    if (first[up] < 0 || load[n] > load[first[up]]) first[up] = n;
  }
  const thick = form.trunk * height / 2 / load[0], radius = (n: number) => load[n] * thick;
  for (let n = 0; n < place.length; n++) {
    if (n && first[parent[n]] === n) continue;
    const points: V[] = [], radii: number[] = [];
    if (n) { points.push(place[parent[n]]); radii.push(Math.min(radius(parent[n]), radius(n) * 1.25)); }
    for (let k = n; k >= 0; k = first[k]) {
      points.push(place[k]);
      // The foot of a trunk widens into its roots.
      radii.push(radius(k) * (n ? 1 : 1 + .75 * Math.exp(-(place[k][1] + .3) / (height * .022))));
    }
    if (points.length > 1) g.tubes.push({ points, radii, phase: g.random() });
  }

  const middle: V = [0, base + depth * .45, 0], twigs = place.map((_, n) => n).filter(n => n && load[n] < 2.3 && place[n][1] > base * .9);
  for (let i = 0; i < form.cards && twigs.length; i++) {
    const n = twigs[Math.floor((i + g.random()) * twigs.length / form.cards) % twigs.length], from = place[parent[n]], size = form.size * g.range(.72, 1.2);
    const along = unit(sub(place[n], from)), out = unit([(place[n][0] - middle[0]) / across, (place[n][1] - middle[1]) / (depth * .5), (place[n][2] - middle[2]) / across]);
    const up = unit(add(add(add(add(add([0, 0, 0], along, .7), out, .65), [0, .3 + .2 * form.rise - 1.6 * form.hang, 0]), g.any(), .75), [0, 0, 0]));
    const at = add(mix(from, place[n], g.random()), up, -.22 * size);
    g.card({ at, up, face: add(add(out, [0, .55, 0]), g.any(), .8), width: size * 1.02, height: size });
  }
}

function growFir(g: Growth, { base, radius, whorls, boughs, droop, trunk }: FirForm, height: number) {
  const bend = g.range(0, TAU), axis = (y: number): V => [Math.cos(bend) * .006 * y * (y / height), y, Math.sin(bend) * .006 * y * (y / height)];
  const steps = 9, points = Array.from({ length: steps + 1 }, (_, i) => axis(-.3 + (height * .97 + .3) * i / steps));
  g.tubes.push({ points, radii: points.map((_, i) => trunk * height / 2 * (1.03 - i / steps) * (i ? 1 : 1.5)), phase: 0 });
  for (let i = 0; i < whorls; i++) {
    const turn = g.range(0, TAU);
    for (let k = 0; k < boughs; k++) {
      // Between the whorls of each year smaller boughs grow all along the trunk: no two leave it at the same height, else a tree is a stack of discs.
      // They stand closer towards the top, where they are short.
      const t = Math.min(.985, 1 - (1 - base) * (1 - clamp01((i + (k + g.range(-.3, .3)) / boughs + g.range(-.3, .3)) / whorls)) ** 1.3), y = t * height * .985;
      // Widest a little above the ground, where the lowest boughs are old and thin. The last ones are as long as a hand and the crown ends in a point.
      const long = radius * height * ((1 - t) ** .86 * (.72 + .28 * smoothstep(0, .16, t - base)) + .026), old = g.random();
      const angle = turn + TAU * (k * .618 + g.range(-.07, .07)), length = long * (old < .16 ? g.range(1.1, 1.3) : g.range(.66, 1.06)), out: V = [Math.cos(angle), 0, Math.sin(angle)];
      // Old boughs hang, young ones reach for the light.
      const pitch = lerp(-droop, .8, smoothstep(.4, 1, t) ** 1.5) + g.range(-.2, .2), wide = length * g.range(.62, .86), phase = g.random(), root = axis(y);
      // Down from the trunk and up again at the tip, the twigs hanging to both sides.
      const near = unit([out[0], pitch - .16, out[2]]), far = unit([out[0], pitch + .3, out[2]]), elbow = add(root, near, length * .5);
      for (const side of [-1, 1]) {
        const across: V = [-out[2] * side, 0, out[0] * side], hang = g.range(.5, 1);
        for (const [at, up, from] of [[root, near, 0], [elbow, far, .5]] as const) {
          const face = unit(add(cross(unit(add(across, [0, -hang, 0])), up), [0, 0, 0]));
          g.card({ at, up, face: face[1] < 0 ? [-face[0], -face[1], -face[2]] : face, width: wide, height: length * .5, side, from, to: from + .5, phase, flutter: .5 });
        }
      }
      // What hangs under it, seen from the side.
      g.card({ at: add(root, [0, -.07 * length, 0]), up: add(add(near, far), [0, -.16, 0]), face: [-out[2], 0, out[0]], width: wide * .95, height: length * .97, phase, flutter: .5 });
    }
  }
  for (let k = 0; k < 3; k++) {
    const angle = Math.PI * k / 3;
    g.card({ at: axis(height * .96), up: [0, 1, 0], face: [Math.cos(angle), 0, Math.sin(angle)], width: height * .017, height: height * .04, flutter: .4 });
  }
}

function growPalm(g: Growth, { fronds, length, arch, width, stem, bend, skirt }: PalmForm, height: number, fan: boolean) {
  const way = g.range(0, TAU), head = height - length * (fan ? .55 : .42), curve = bend * height, steps = 10;
  const axis = (s: number): V => [Math.cos(way) * curve * s * s, -.3 + s * (head + .3), Math.sin(way) * curve * s * s];
  const points = Array.from({ length: steps + 1 }, (_, i) => axis(i / steps)), thick = stem * height / 2;
  g.tubes.push({ points, radii: points.map((_, i) => thick * (i ? 1.02 - .28 * i / steps : 1.45) * (i === steps ? 1.15 : 1)), phase: 0 });
  const top = axis(1), segments = fan ? 2 : 5;
  for (let i = 0; i < fronds; i++) {
    const age = (i + g.random()) / fronds, angle = i * 2.39996 + g.range(-.2, .2), out: V = [Math.cos(angle), 0, Math.sin(angle)], long = length * g.range(.85, 1.08) * (.8 + .2 * Math.sin(Math.PI * Math.min(1, age + .3)));
    const dry = age > 1 - skirt * .6, across: V = [-out[2], 0, out[0]], phase = g.random();
    let pitch = dry ? g.range(-1.45, -1.1) : lerp(1.38, fan ? -.75 : -.55, age ** .85), at = add(top, [out[0] * thick, dry ? -g.range(0, skirt * length * (fan ? 1.6 : .3)) : 0, out[2] * thick]);
    for (let k = 0; k < segments; k++) {
      const up: V = [out[0] * Math.cos(pitch), Math.sin(pitch), out[2] * Math.cos(pitch)], over: V = [-out[0] * Math.sin(pitch), Math.cos(pitch), -out[2] * Math.sin(pitch)];
      for (const side of [-1, 1]) {
        // Leaflets stand up from the rib in a V; those of an old frond hang.
        const lift = fan ? .18 : dry ? -.7 : lerp(.5, -.35, age), blade = unit(add([across[0] * side, across[1], across[2] * side], over, lift));
        const face = cross(blade, up), turned = dot(face, over) < 0 ? [-face[0], -face[1], -face[2]] as V : face;
        g.card({ at, up, face: turned, width: long * width * (fan ? 1 : 2), height: long / segments, side, from: k / segments, to: (k + 1) / segments, phase, leaf: dry ? DRY : LEAF, flutter: .25 + .75 * (k + 1) / segments });
      }
      at = add(at, up, long / segments);
      pitch -= arch * (.55 + .5 * k / segments) * Math.max(.12, Math.cos(pitch)) * (dry ? .2 : 2.1) / segments;
    }
  }
}

function growBush(g: Growth, { radius, cards, size, upright }: BushForm, height: number) {
  // Several stems, one higher than the others.
  const stems = Array.from({ length: 5 }, (_, i) => ({ angle: i * TAU / 4 + g.range(-.5, .5), away: i === 4 ? 0 : radius * height * g.range(.38, .6), tall: i === 4 ? 1 : g.range(.6, .95) }));
  for (let i = 0; i < cards; i++) {
    const { angle: way, away, tall: share } = stems[i % 5], across = radius * height * (.45 + .2 * share);
    const angle = i * 2.39996 + g.range(-.3, .3), t = (i + .5) / cards, out = Math.sqrt(1 - t * t) * g.range(.55, 1), rise = (t * .82 + g.range(-.05, .08)) * share;
    const direction: V = [Math.cos(angle) * out, .15 + upright + rise, Math.sin(angle) * out], tall = size * g.range(.75, 1.2);
    const at: V = [Math.cos(way) * away + Math.cos(angle) * out * across, Math.max(-.1, rise * height * .8 - .12), Math.sin(way) * away + Math.sin(angle) * out * across];
    g.card({ at, up: add(direction, g.any(), .3), face: add([Math.cos(angle) * out, .5, Math.sin(angle) * out], g.any(), .6), width: tall, height: tall });
  }
}

/** The corners of a card, from its lower left around. */
function corners({ at, up, face, width, height, side }: Card): V[] {
  const right = cross(up, face), left = side > 0 ? 0 : -width / 2, far = side < 0 ? 0 : width / 2;
  return [add(at, right, left), add(at, right, far), add(add(at, right, far), up, height), add(add(at, right, left), up, height)];
}

/** Every second or third card, grown to cover what the others did. The shares keep pairs and strips of cards together. */
function fewer(cards: Card[], form: Species['form']): Card[] {
  if (form.kind === 'crown' || form.kind === 'bush') {
    const every = 3, grown = Math.sqrt(every) * .85;
    return cards.filter((_, i) => i % every === 0).map(card => ({ ...card, at: add(card.at, card.up, -card.height * .18), width: card.width * grown, height: card.height * grown }));
  }
  if (form.kind === 'fir') {
    // Five cards a bough: two are left, one that lies and the one that hangs, below on every second bough.
    const top = Math.max(...cards.map(card => card.at[1]));
    return cards.flatMap((card, i) => {
      if (i >= cards.length - 3) return [card];
      const sparse = card.at[1] < top * .55;
      if (sparse && i % 10 > 4) return [];
      const wide = card.width * (sparse ? 1.3 : 1);
      return i % 5 === 0 ? [{ ...card, up: unit(add(card.up, cards[i + 1].up)), face: unit([card.up[0] * -.3, 1, card.up[2] * -.3]), height: card.height * 1.92, side: 0, to: 1, width: wide }] : i % 5 === 4 ? [{ ...card, width: wide }] : [];
    });
  }
  const segments = form.width === 1 ? 2 : 5, frond = segments * 2;
  return cards.filter((_, i) => Math.floor(i / frond) % 5 < 3).map(card => ({ ...card, width: card.width * 1.35 }));
}

export function buildPlant(name: SpeciesName, seed: number): Plant {
  const species = speciesOf(name), { form, height } = species, g = new Growth(seed * 977 + SPRAYS[species.leaf] * 31 + Math.round(height * 10));
  if (form.kind === 'crown') growCrown(g, form, height);
  else if (form.kind === 'fir') growFir(g, form, height);
  else if (form.kind === 'palm') growPalm(g, form, height, species.leaf === 'fan');
  else growBush(g, form, height);

  // The crown is what the leaves fill, without the few that reach out of it.
  const middles = g.cards.map(card => add(card.at, card.up, card.height / 2)), heights = middles.map(p => p[1]).sort((a, b) => a - b), outs = middles.map(p => Math.hypot(p[0], p[2])).sort((a, b) => a - b);
  const share = (sorted: number[], s: number) => sorted[Math.floor((sorted.length - 1) * s)], low = share(heights, .03), high = share(heights, .97);
  const middle: V = [0, (low + high) / 2, 0], up = (high - low) / 2 * 1.12 + .2, across = share(outs, .95) * 1.08 + .1;

  const vertices: number[] = [], indices: number[] = [], bytes = new DataView(new ArrayBuffer(PLANT_VERTEX));
  const signed = (v: number) => Math.round(127 * Math.max(-1, Math.min(1, v))), whole = (v: number) => Math.round(255 * clamp01(v)), out = new Uint8Array(bytes.buffer);
  let half = 0, top = 0;
  const bark = SPRAYS[species.bark], leaf = SPRAYS[species.leaf], clump = `${species.leaf}Clump`, clumped = clump in SPRAYS ? SPRAYS[clump as keyof typeof SPRAYS] : leaf;
  function vertex(p: V, n: V, open: number, u: number, v: number, picture: number, phase: number, flutter: number, leaf: number) {
    p.forEach((value, i) => bytes.setFloat32(4 * i, value, true));
    n.forEach((value, i) => bytes.setInt8(12 + i, signed(value)));
    bytes.setInt8(15, signed(open * 2 - 1));
    bytes.setUint16(16, Math.round(65535 * clamp01(u / UV_REACH)), true);
    bytes.setUint16(18, Math.round(65535 * clamp01(v / UV_REACH)), true);
    [picture / 255, phase, flutter, leaf].forEach((value, i) => bytes.setUint8(20 + i, whole(value)));
    vertices.push(...out);
    half = Math.max(half, Math.hypot(p[0], p[2]));
    top = Math.max(top, p[1]);
    return vertices.length / PLANT_VERTEX - 1;
  }
  /** How much sky a place in the crown sees. */
  function open(p: V) {
    const q: V = [(p[0] - middle[0]) / across, (p[1] - middle[1]) / up, (p[2] - middle[2]) / across];
    return lerp(.3, 1, smoothstep(.15, 1.05, Math.hypot(...q))) * lerp(.72, 1, clamp01(.5 + .5 * q[1]));
  }
  function mesh(cards: Card[], picture: number, thinnest: number, sides: (radius: number) => number, every: number): PlantMesh {
    const first = indices.length;
    for (const { points, radii, phase } of g.tubes) {
      if (radii[Math.min(1, radii.length - 1)] < thinnest) continue;
      let ring: number[] | undefined, along = phase * 3, side: V = [1, 0, 0];
      const count = sides(radii[Math.min(1, radii.length - 1)]), around = Math.max(1, Math.round(TAU * radii[0] / BARK * 1.4));
      for (let i = 0; i < points.length; i++) {
        const last = i === points.length - 1 || radii[Math.min(radii.length - 1, i + 1)] < thinnest * .6;
        if (i % every && !last && i > 1) continue;
        const direction = unit(sub(points[Math.min(i + 1, points.length - 1)], points[Math.max(0, i - 1)]));
        side = unit(add(side, direction, -dot(side, direction)));
        const other = cross(direction, side);
        if (i) along += Math.hypot(...sub(points[i], points[Math.max(0, i - every)])) / BARK;
        const now = Array.from({ length: count + 1 }, (_, k) => {
          const angle = TAU * k / count, n = add(add([0, 0, 0], side, Math.cos(angle)), other, Math.sin(angle)), p = add(points[i], n, radii[i]);
          return vertex(p, n, Math.max(.15, open(p) ** 1.6) * lerp(.55, 1, clamp01(p[1] / 1.5)), around * k / count, along % 8, bark, phase, 0, WOOD);
        });
        if (ring) for (let k = 0; k < count; k++) indices.push(ring[k], now[k], now[k + 1], ring[k], now[k + 1], ring[k + 1]);
        ring = now;
        if (last) break;
      }
    }
    for (const card of cards) {
      const { side, from, to, face, phase, leaf, flutter } = card, u = [side > 0 ? .5 : 0, side < 0 ? .5 : 1], v = [1 - from, 1 - to];
      const ring = corners(card).map((p, k) => {
        const outward = unit([(p[0] - middle[0]) / across, (p[1] - middle[1]) / up + .12, (p[2] - middle[2]) / across]), turn = Math.sign(dot(face, outward)) || 1;
        const n = unit(add(outward, face, (form.kind === 'crown' ? .5 : 1.1) * turn));
        return vertex(p, n, open(p), u[k === 1 || k === 2 ? 1 : 0], v[k > 1 ? 1 : 0], picture, phase, flutter * (k > 1 ? 1 : .35), leaf);
      });
      indices.push(ring[0], ring[1], ring[2], ring[0], ring[2], ring[3]);
    }
    return { first, count: indices.length - first };
  }
  const round = (radius: number) => radius > .13 ? 8 : radius > .055 ? 5 : 3;
  const meshes: Plant['meshes'] = [mesh(g.cards, leaf, height * .0009, round, 1), mesh(fewer(g.cards, form), clumped, height * .0042, radius => radius > .13 ? 5 : 3, 2)];
  return { vertices: Uint8Array.from(vertices), indices: Uint16Array.from(indices), meshes, crown: [middle[1], across, up], extent: [half, -.3, top] };
}
