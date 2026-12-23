/**
 * The red light at the back of a car flashes four times a second, lit for half of it (FIA 8874-2019). Nobody sets the clocks of
 * the cars by one another, so each flashes at moments of its own. They follow from its id and the race time, and are therefore the
 * same in a replay and on every screen of an online race.
 */
export function rearLight(carId: number, time: number): boolean {
  const cycle = time * 4 + carId * 0.618034;
  return cycle - Math.floor(cycle) >= 0.5;
}
