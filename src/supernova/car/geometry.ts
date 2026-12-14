import {
  BufferGeometry, CatmullRomCurve3, CylinderGeometry, ExtrudeGeometry, Float32BufferAttribute,
  Quaternion, Shape, ShapeUtils, SphereGeometry, TubeGeometry, Vector2, Vector3,
} from 'three';
import type { Part } from '../contract';

export type Point = [x: number, y: number, z: number];
export type Finish = Pick<Part, 'color' | 'roughness' | 'metalness' | 'finish'>;
export const ivory: Finish = { color: 0xfff1cf, roughness: 0.31, metalness: 0.12 };
export const carbon: Finish = { color: 0x232933, roughness: 0.42, metalness: 0.24 };
export const dark: Finish = { color: 0x090e17, roughness: 0.67 };
export const gunmetal: Finish = { color: 0x586171, roughness: 0.31, metalness: 0.78 };
export const alloy: Finish = { color: 0xc0c9d2, roughness: 0.23, metalness: 0.88 };
export const gold: Finish = { color: 0xffb32c, roughness: 0.3, metalness: 0.61 };
export const glass: Finish = { color: 0x235076, roughness: 0.11, metalness: 0.68, finish: 'glass' };
export const lamp: Finish = { color: 0xff2515, roughness: 0.18, finish: 'rainLight' };

export function part(name: string, geometry: BufferGeometry, finish: Finish): Part {
  return { name, geometry, group: 'body', ...finish };
}

export function mirror(source: BufferGeometry): BufferGeometry {
  const result = source.clone().scale(-1, 1, 1);
  const count = result.index?.count ?? result.getAttribute('position').count;
  const indices: number[] = [];
  const at = (j: number) => result.index?.getX(j) ?? j;
  for (let i = 0; i < count; i += 3) {
    indices.push(at(i), at(i + 2), at(i + 1));
  }
  return result.setIndex(indices);
}

export function pair(name: string, geometry: BufferGeometry, finish: Finish): Part[] {
  return [part(`${name}-left`, geometry, finish), part(`${name}-right`, mirror(geometry), finish)];
}

function mesh(points: Point[], indices: number[]): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(points.flat(), 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

// One row per station. The section tangent crossed with the path tangent faces out.
export function skin(rows: Point[][], { caps = false, wrap = false, loop = false, reverse = false } = {}): BufferGeometry {
  const width = rows[0].length;
  const points = rows.flat();
  const indices: number[] = [];
  for (let i = 0; i < rows.length - (loop ? 0 : 1); i++) {
    const a = i * width;
    const b = ((i + 1) % rows.length) * width;
    for (let j = 0; j < width - (caps || wrap ? 0 : 1); j++) {
      const k = (j + 1) % width;
      indices.push(a + j, a + k, b + j, a + k, b + k, b + j);
    }
  }
  if (caps) {
    // Split the rim so a flat end face cannot soften the moulded sides.
    for (const row of [rows[0], rows[rows.length - 1]]) {
      const start = points.length;
      points.push(...(row === rows[0] ? row.slice().reverse() : row));
      for (let i = 1; i < width - 1; i++) indices.push(start, start + i, start + i + 1);
    }
  }
  return mesh(points, reverse ? indices.reverse() : indices);
}

type Section = [z: number, x: number, halfWidth: number, bottom: number, top: number];

// Round the silhouette between design stations, retaining both terminal sections.
export function shell(stations: Section[], power = 0.68, lean = 0): Point[][] {
  const rings = stations.map(([z, x, w, low, high]) => Array.from({ length: 32 }, (_, i): Point => {
    const a = i * Math.PI / 16;
    const curve = (t: number) => Math.sign(t) * Math.abs(t) ** power;
    const y = curve(Math.sin(a));
    return [x + w * (curve(Math.cos(a)) + lean * y), low + (high - low) * (1 + y) / 2, z];
  }));
  const rows = [rings[0]];
  for (let i = 1; i < rings.length; i++) {
    for (const t of [0.25, 0.75]) {
      rows.push(rings[i].map(([x, y, z], j): Point => {
        const [u, v, w] = rings[i - 1][j];
        return [u + (x - u) * t, v + (y - v) * t, w + (z - w) * t];
      }));
    }
  }
  rows.push(rings[rings.length - 1]);
  return rows;
}

export function loft(stations: Section[], power?: number): BufferGeometry {
  return skin(shell(stations, power), { caps: true });
}

export function oval(center: Point, radii: Point, segments = 16): BufferGeometry {
  return new SphereGeometry(1, segments, segments / 2).scale(...radii).translate(...center);
}

export function rod(from: Point, to: Point, base: number, tip = base, sides = 8): BufferGeometry {
  const axis = new Vector3(...to).sub(new Vector3(...from));
  const center = new Vector3(...from).addScaledVector(axis, 0.5);
  const geometry = new CylinderGeometry(tip, base, axis.length(), sides);
  geometry.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize()));
  return geometry.translate(center.x, center.y, center.z);
}

export function tube(points: Point[], radius: number, steps: number, closed = false): BufferGeometry {
  const curve = new CatmullRomCurve3(points.map(p => new Vector3(...p)), closed);
  return new TubeGeometry(curve, steps, radius, 8, closed);
}

export function plate(x: number, thickness: number, zy: [number, number][]): BufferGeometry {
  const shape = new Shape(zy.map(([z, y]) => new Vector2(z, y)));
  return new ExtrudeGeometry(shape, {
    depth: thickness, bevelSize: 0.002, bevelThickness: 0.002, bevelSegments: 1,
  }).rotateY(-Math.PI / 2).translate(x + thickness / 2, 0, 0);
}

// Original team-neutral stencil. Map onto the surface rather than placing a rectangular billboard.
export function novaMark(place: (u: number, v: number) => Point): BufferGeometry {
  const points: Point[] = [], indices: number[] = [];
  const stroke = (x: number, y: number, width: number, height: number, lean = 0) => {
    const at = (u: number, v: number) => place((u + v * .13) / 4.85, v);
    const i = points.length;
    points.push(at(x, y), at(x + width, y), at(x + width + lean, y + height), at(x + lean, y + height));
    indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  stroke(0, 0, .22, 1); stroke(.78, 0, .22, 1);
  stroke(.57, 0, .21, 1, -.36);
  stroke(1.18, 0, .23, 1); stroke(1.95, 0, .23, 1);
  stroke(1.41, 0, .54, .21); stroke(1.41, .79, .54, .21);
  stroke(2.68, 0, .24, 1, -.34); stroke(2.92, 0, .24, 1, .34);
  stroke(3.57, 0, .25, 1, .32); stroke(4.44, 0, .25, 1, -.31);
  stroke(3.92, .27, .42, .18);
  return mesh(points, indices);
}

export function raceNumber(number: number, place: (u: number, v: number) => Point): BufferGeometry {
  const digits = String(number);
  const segments = ['abcdef', 'bc', 'abdeg', 'abcdg', 'bcfg', 'acdfg', 'acdefg', 'abc', 'abcdefg', 'abcdfg'];
  const points: Point[] = [];
  const indices: number[] = [];
  for (let i = 0; i < digits.length; i++) {
    const glyph = Number(digits[i]);
    const draw = (poly: number[][]) => {
      const outline = poly.map(([x, y]) => new Vector2(
        0.5 + (i - (digits.length - 1) / 2) * 0.539 + (x - 5) * 0.045 + (y - 8) * 0.007, y / 16,
      ));
      for (const face of ShapeUtils.triangulateShape(outline, [])) {
        indices.push(...face.map(j => points.length + j));
      }
      points.push(...outline.map(p => place(p.x, p.y)));
    };
    if (glyph === 1) {
      draw([[1, 10], [1, 13], [4, 16], [7, 16], [7, 0], [3.5, 0], [3.5, 12]]);
      continue;
    }
    for (const stroke of segments[glyph]) {
      if (stroke === 'a' || stroke === 'g' || stroke === 'd') {
        const y = { a: 13, g: 6.5, d: 0 }[stroke];
        draw([[0.2, y + 1.5], [1.7, y], [8.3, y], [9.8, y + 1.5], [8.3, y + 3], [1.7, y + 3]]);
      } else {
        const right = stroke === 'b' || stroke === 'c';
        const y = stroke === 'e' || stroke === 'c' ? 1.7 : 8.2;
        const outer = right ? 10 : 0, inner = right ? 7 : 3;
        draw([[outer, y], [inner, y + 1.5], [inner, y + 4.6], [outer, y + 6.1]]);
      }
    }
  }
  return mesh(points, indices);
}
