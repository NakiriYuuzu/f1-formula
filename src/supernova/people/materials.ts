/** What a person is made of: one number a vertex, a constant of the same name in wgsl/people.wgsl. */
export const MATERIALS = [
  'skin', 'eye', 'hair', 'suit', 'shirt', 'trousers', 'belt', 'glove', 'boot', 'shell', 'visor', 'gasket', 'pad', 'cap', 'plastic', 'metal',
  'poncho', 'umbrella', 'bag', 'lead', 'hood', 'collar', 'jacket', 'jeans', 'shoe', 'foam', 'brace',
] as const;
export type Material = (typeof MATERIALS)[number];
/** Pictures of folds, seams and wear, one layer each: normal in red and green, light in the folds and wear of the cloth in blue. */
export const SHEETS = ['overalls', 'tee', 'jacket', 'lady', 'shoe', 'face', 'lady face', 'hair'] as const;
export type Sheet = (typeof SHEETS)[number];
/** A vertex without a picture. */
export const NO_SHEET = 15;
