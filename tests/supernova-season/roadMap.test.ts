import { expect, test } from 'bun:test';
import { getLayout, LAYOUTS } from '../../src/data/tracks';
import { crossing, RoadMap } from '../../src/supernova/render/roadMap';
import { installSeasonTracks } from '../../src/supernova/seasonTracks';
import { poseAt } from '../../src/track/project';

installSeasonTracks();
// In reverse the lap has the same heights. Only where it crosses over itself does a car take the roads in another order.
for (const { id, reverse } of LAYOUTS) if (!reverse || crossing(getLayout(id))) {
  test(`${id}: from every place on the lap the wet road mirrors at its own height, on bridges and below them`, () => {
    const track = getLayout(id), map = new RoadMap(track), over = crossing(track)?.over;
    let worst = 0;
    for (let i = 0; i < track.count; i++) for (const side of [-.75, 0, .75]) {
      const place = poseAt(track, track.s[i], side * track.halfWidth[i]);
      worst = Math.max(worst, Math.abs(map.mirrorHeight(place.x, place.z, place, !!over?.[i]) - place.y));
    }
    // The two roads of Monaco's hairpin lie 4 m apart and one 4 m above the other. That is as fine as the map is.
    expect(worst).toBeLessThan(id.startsWith('monaco') ? .5 : .05);
  });
}
