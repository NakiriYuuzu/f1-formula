/** What the crew holds: each about the origin and in the axes that stop.ts moves it by. */
import type { Part } from '../../contract';
import { alloy, box, dark, gunmetal, oval, rod, tube, type Finish, type Point } from '../../car/geometry';
import type { ToolName } from './pitLane';

/** The finish of the crew: each has a matrix of its own. */
const part = (name: string, geometry: Part['geometry'], finish: Finish): Part => ({ name, geometry, ...finish, finish: 'crew' });
const red: Finish = { color: 0xa3141a, roughness: .38, metalness: .3 }, grey: Finish = { color: 0x2b2e34, roughness: .5, metalness: .35 };
/** A bar across, with a rubber grip at each end. */
const bar = (name: string, z: number): Part[] => [part(name, rod([-.27, 0, z], [.27, 0, z], .015), alloy), ...[-1, 1].map(s => part(name, rod([s * .13, 0, z], [s * .28, 0, z], .0185, .0185, 12), dark))];

/** Axles, a wheel at each side, and the frame of a jack up to where its arm turns. */
const trolley = (): Part[] => [
  part('jack', rod([-.2, -.02, 0], [.2, -.02, 0], .014), gunmetal),
  ...[-1, 1].flatMap(s => [part('jack', rod([s * .2, -.02, 0], [s * .235, -.02, 0], .07, .07, 18), dark), part('jack', rod([s * .197, -.02, 0], [s * .238, -.02, 0], .035, .035, 12), alloy),
    part('jack', tube([[s * .15, -.02, 0], [s * .13, -.055, -.16], [s * .1, -.06, -.34]], .014), red), part('jack', rod([s * .1, -.065, -.34], [s * .13, -.065, -.34], .025, .025, 12), dark)]),
  part('jack', rod([-.13, -.055, -.16], [.13, -.055, -.16], .012), red), part('jack', rod([-.11, -.06, -.34], [.11, -.06, -.34], .012), red),
];

export const toolParts: Record<ToolName, () => Part[]> = {
  // The origin is where the socket sits on the nut, the body behind it.
  gun: () => [
    part('gun', rod([0, 0, -.10], [0, 0, -.145], .036, .05, 20), gunmetal), part('gun', rod([0, 0, -.145], [0, 0, -.275], .05, .05, 20), red),
    part('gun', rod([0, 0, -.275], [0, 0, -.335], .05, .036, 20), grey), part('gun', rod([0, .0, -.19], [0, 0, -.20], .0525, .0525, 20), alloy),
    part('gun', tube([[0, -.035, -.25], [0, -.105, -.267], [0, -.18, -.286]], [.0175, .0185], { sides: 12 }), dark),
    part('gun', box([0, -.066, -.226], [.012, .03, .012]), alloy), part('gun', rod([0, -.18, -.286], [0, -.215, -.295], .012), alloy),
    part('gun', tube([[0, -.21, -.294], [0, -.29, -.325], [.01, -.43, -.40], [.02, -.60, -.44]] as Point[], .011, { steps: 6 }), dark),
  ],
  socket: () => [part('socket', rod([0, 0, .03], [0, 0, -.045], .041, .044, 6), alloy), part('socket', rod([0, 0, -.045], [0, 0, -.10], .028, .034, 12), gunmetal)],
  jack: trolley,
  // Lies back along -z when it is down; its far end lifts the car.
  jackArm: () => [
    ...[-1, 1].map(s => part('jack', rod([s * .075, 0, 0], [s * .06, 0, -.35], .02, .015), gunmetal)), part('jack', rod([-.085, 0, 0], [.085, 0, 0], .024, .024, 12), gunmetal),
    part('jack', box([0, .004, -.36], [.24, .022, .09]), red), part('jack', box([0, .019, -.36], [.22, .01, .08]), dark),
  ],
  jackHandle: () => [
    part('jack', rod([-.055, 0, 0], [-.055, 0, .5], .016), red), part('jack', rod([.055, 0, 0], [.055, 0, .5], .016), red), part('jack', rod([-.06, 0, .5], [.06, 0, .5], .015), red),
    part('jack', rod([0, 0, .5], [0, 0, 1.3], .018), red), ...bar('jack', 1.15), ...bar('jack', 1.3),
  ],
  // A cordless driver with a long bit, for the flap of the front wing.
  driver: () => [
    part('driver', rod([0, 0, 0], [0, 0, -.27], .0055), alloy), part('driver', rod([0, 0, -.27], [0, 0, -.33], .016, .026, 14), gunmetal), part('driver', rod([0, 0, -.33], [0, 0, -.5], .031, .029, 16), grey),
    part('driver', tube([[0, -.02, -.448], [0, -.08, -.4625], [0, -.15, -.48]], [.0165, .019], { sides: 12 }), dark), part('driver', box([0, -.177, -.484], [.062, .05, .1]), red), part('driver', oval([0, 0, -.5], [.028, .028, .012]), dark),
  ],
};
