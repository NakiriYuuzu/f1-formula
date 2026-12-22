/** WGSL structs of a uniform buffer, laid out by one table: field names to `f32`, `vec2f`, `vec3f`, `vec4f`, `mat4x4f` or `array<vec4f, n>`. */

// Alignment and size in floats.
function space(type: string): [align: number, size: number] {
  const count = /^array<vec4f, (\d+)>$/.exec(type)?.[1];
  if (count) return [4, 4 * Number(count)];
  const known: Record<string, [number, number]> = { f32: [1, 1], vec2f: [2, 2], vec3f: [4, 3], vec4f: [4, 4], mat4x4f: [4, 16] };
  if (!known[type]) throw Error(`No layout for ${type}`);
  return known[type];
}

export function uniformStruct<Field extends string>(name: string, fields: Record<Field, string>) {
  const offsets = {} as Record<Field, number>;
  let end = 0;
  for (const field in fields) {
    const [align, size] = space(fields[field]);
    end = Math.ceil(end / align) * align;
    offsets[field] = end;
    end += size;
  }
  return {
    /** where each field starts, in floats */
    offsets: offsets as Readonly<Record<Field, number>>,
    floats: Math.ceil(end / 4) * 4,
    wgsl: `struct ${name} {\n${Object.entries(fields).map(([field, type]) => `  ${field}: ${type},\n`).join('')}}`,
    set(data: Float32Array, values: Partial<Record<Field, number | readonly number[]>>) {
      for (const field in values) {
        const value = values[field]!;
        if (typeof value === 'number') data[offsets[field]] = value;
        else data.set(value as readonly number[], offsets[field]);
      }
    },
  };
}
