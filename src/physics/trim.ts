/**
 * What a car is built up to for a circuit: the wing level, 0 = Monza … 1 = Monaco, that the setup's wing sliders move
 * around, and the grip of its asphalt against an average one. Wings are set so that the AI's qualifying laps reach the
 * speed-trap figures of the FIA timing sheets (2023 and 2025) where there are any, and the grip where the pole laps ask
 * for it; the other circuits follow the shape of the lap.
 */
export interface CircuitTrim {
  wing: number;
  grip: number;
}

/** A car built without a circuit: the middle of the range. */
export const MEDIUM_TRIM: CircuitTrim = { wing: 0.5, grip: 1 };

/** Downforce and drag area (m², Cl·A and Cd·A) of the top car at a wing level: a fit to poles and speed traps. */
export function wingAero(level: number): { downforceArea: number; dragArea: number } {
  return { downforceArea: 3.9 + 1.7 * level, dragArea: 1.2 + 0.4 * level + 0.2 * level * level };
}

const WINGS: Readonly<Record<string, number>> = {
  silverstone: 0.5, hungaroring: 1, monza: 0, zandvoort: 0.85, suzuka: 1, 'mexico-city': 0.2, spa: 0.3, 'las-vegas': 0.1, 'yas-marina': 0.55,
  bahrain: 0.5, jeddah: 0.3, melbourne: 0.45, baku: 0.15, miami: 0.35, monaco: 1, barcelona: 0.7, montreal: 0.3, spielberg: 0.5,
  singapore: 0.95, lusail: 0.6, cota: 0.55, interlagos: 0.3,
  shanghai: 0.4, sepang: 0.6, madrid: 0.6, imola: 0.6, 'paul-ricard': 0.5, hockenheim: 0.5, sochi: 0.5, nurburgring: 0.7,
  portimao: 0.7, mugello: 0.6, istanbul: 0.6, 'magny-cours': 0.8, estoril: 0.8, jacarepagua: 0.7, indianapolis: 0.2,
  'buenos-aires': 0.9, kyalami: 0.7, 'watkins-glen': 0.5,
  'porto-lumen': 0.7, 'mirage-sands': 0.5, 'highland-ridge': 0.5, 'koyo-hills': 0.6, 'isola-verde': 0.5,
};

/** Public roads and the dusty asphalt of Mexico City grip less, cold Las Vegas least of all. */
const GRIPS: Readonly<Record<string, number>> = {
  'las-vegas': 0.82, 'mexico-city': 0.888, baku: 0.89, montreal: 0.92, singapore: 0.93, monaco: 0.93, hungaroring: 0.96, miami: 0.98,
  suzuka: 0.99, cota: 0.99, zandvoort: 1.04, 'yas-marina': 1.04,
};

/** Trim of a circuit (TrackDef id; the same in both directions). */
export function circuitTrim(circuitId: string): CircuitTrim {
  return { wing: WINGS[circuitId] ?? MEDIUM_TRIM.wing, grip: GRIPS[circuitId] ?? MEDIUM_TRIM.grip };
}
