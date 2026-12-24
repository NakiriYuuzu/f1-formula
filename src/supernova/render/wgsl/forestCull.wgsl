// Sorts the plants of the squares in view into lists to draw: whole plants, simpler ones, pictures of them, and what throws
// shadows or shows in mirrors. In three steps, so that a list always has the same order: `count` how many of its 64 plants a
// job puts in each list, `place` where in each list that job begins, `fill` the lists.
// jobs: first plant, and in the top 6 bits how many more. trees: see Woods in flora/planting.ts. lists: first place and size of
// each. tally: for each job and list. counts: the arguments of the indirect draws, five words each, the second is how many.

const BENDS = .08; // the share of a distance over which one level gives way to the next

var<workgroup> takers: array<array<atomic<u32>, 2>, LISTS>; // which of the 64 go in a list, a bit each
struct Entry { list: u32, tree: vec4u }
var<private> entries: array<Entry, 12>;
var<private> many = 0u;
fn put(list: u32, tree: vec4u) {
  entries[many] = Entry(list, tree);
  many++;
}
// How far a plant has given way, 0 to 1, in 7 bits. `later`: it is the one that takes over.
fn giving(tree: vec4u, t: f32, later: bool) -> vec4u {
  return vec4u(tree.xy, (tree.z & 0xFC00FFFF) | (u32(round(saturate(t) * 127)) << 16) | select(0u, 1u << 23, later), tree.w);
}
// At the end of the reach a plant sinks into the ground: made of fewer and fewer samples it would be a grid of dots against the sky.
fn sunk(tree: vec4u, t: f32) -> vec4u { return vec4u(tree.xyz, (tree.w & 0xFFFFFF00) | max(1, u32(f32(tree.w & 255) * (1 - saturate(t))))); }
fn seen(centre: vec3f, radius: f32) -> bool {
  for (var i = 0; i < 4; i++) { if (dot(cull.planes[i], vec4f(centre, 1)) < -radius) { return false; } }
  return true;
}
// Does the view hold any of its shadow? Crowns ask for their light some metres nearer to the sun than they are.
fn shadowSeen(centre: vec3f, height: f32, radius: f32) -> bool {
  let end = centre - f.sun * ((height + 30) / max(f.sun.y, .1));
  for (var i = 0; i < 4; i++) { if (max(dot(cull.planes[i], vec4f(centre, 1)), dot(cull.planes[i], vec4f(end, 1))) < -radius - 15) { return false; } }
  return true;
}

fn sort(tree: vec4u) {
  if ((tree.w & 255) == 0) { return; } // gone, see clearWoods()
  let plant = (tree.w >> 19) & 31;
  let looks = cull.plants[plant]; // half its width for each metre of height, 1 for a bush
  let height = f32(tree.w & 255) * HEIGHT_STEP;
  let radius = height * looks.x;
  let foot = vec3f(bitcast<f32>(tree.x), cull.ground.x + cull.ground.y * f32(tree.z & 0xFFFF), bitcast<f32>(tree.y));
  let centre = foot + vec3f(0, height * .5, 0);
  let away = distance(centre, f.eye);
  let dice = f32(tree.w >> 24) / 256;
  let bush = looks.y > 0;
  let bound = length(vec2f(radius, height * .5));

  if (seen(centre, bound)) {
    // What counts is how large it looks. Single trees vanish at different distances, the last at the end of the reach.
    let size = away * cull.levels.w / clamp(height / 16, .3, 1.7);
    let end = select(cull.levels.z * (.42 + .58 * dice), cull.levels.z * .24, bush);
    let first = (size / cull.levels.x - 1 + BENDS) / BENDS;
    let second = (size / cull.levels.y - 1 + BENDS) / BENDS;
    let gone = (away * cull.levels.w / end - .9) / .1;
    if (first < 1) { put(plant, giving(tree, first, false)); }
    if (first > 0 && second < 1) { put(PLANTS + plant, giving(tree, select(first, second, second > 0), second <= 0)); }
    // Small enough to need less than a picture has.
    let small = height * f.size.y < .67 * PICTURE * away * cull.levels.w;
    if (second > 0 && gone < 1) { put(select(PICTURES, SMALL, small), sunk(giving(tree, select(0, second, second < 1), second < 1), gone)); }
    if (away * cull.levels.w < ROOTED && !bush) { put(ROOTS, tree); }
  }
  // A shadow is seen where the tree may not be.
  if (away < CASTS && height > 3 && f.sun.y > 0 && ((tree.z >> 26) & 7) < 6 && seen(foot, bound + height / max(f.sun.y, .14))) {
    put(SHADES, tree);
  }
  if (cull.focus.w > 0 && distance(foot.xz, cull.focus.xz) < cull.focus.w && height > 3) { put(AROUND, giving(tree, 0, false)); }
  // Into the boxes of the sun: as meshes while a leaf is larger than a texel, else as pictures. The largest box may serve
  // another view of a split screen as well, so it takes what this one does not see.
  for (var box = 0u; box < BOXES; box++) {
    if (!reachesBox(centre, bound, box)) { continue; }
    if (box + 1 < BOXES && !shadowSeen(centre, height, bound)) { continue; }
    if (box < MESHED && f.cascades[box].w < LEAF) { if (!bush || away < 60) { put(CASTERS + box * PLANTS + plant, tree); } }
    else if (!bush) { put(CASTER_PICTURES + box, tree); }
  }
  if (f.mirrorLevel > -1e5 && away < MIRRORED) {
    if (foot.y > f.mirrorLevel - 4 && seen(vec3f(centre.x, 2 * f.mirrorLevel - centre.y, centre.z), bound)) { put(IMAGES, giving(tree, 0, false)); }
  }
}
fn sorted(job: u32, i: u32) {
  if (i > job >> 26) { return; }
  sort(trees[(job & 0x3FFFFFF) + i]);
  for (var k = 0u; k < many; k++) { atomicOr(&takers[entries[k].list][i >> 5], 1u << (i & 31)); }
}

@compute @workgroup_size(64) fn count(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
  sorted(jobs[group.x], i);
  workgroupBarrier();
  if (i < LISTS) { tally[group.x * LISTS + i] = countOneBits(atomicLoad(&takers[i][0])) + countOneBits(atomicLoad(&takers[i][1])); }
}

var<workgroup> sums: array<u32, 256>;
@compute @workgroup_size(256) fn place(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
  let list = group.x;
  let all = u32(cull.ground.z);
  let share = (all + 255) / 256;
  let first = min(all, i * share);
  let end = min(all, first + share);
  var sum = 0u;
  for (var job = first; job < end; job++) { sum += tally[job * LISTS + list]; }
  sums[i] = sum;
  workgroupBarrier();
  var at = 0u;
  for (var k = 0u; k < i; k++) { at += sums[k]; }
  if (i == 255) { counts[list * 5 + 1] = min(at + sum, lists[list].y); }
  for (var job = first; job < end; job++) {
    let here = tally[job * LISTS + list];
    tally[job * LISTS + list] = at;
    at += here;
  }
}

@compute @workgroup_size(64) fn fill(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
  sorted(jobs[group.x], i);
  workgroupBarrier();
  for (var k = 0u; k < many; k++) {
    let list = entries[k].list;
    let low = atomicLoad(&takers[list][0]);
    let high = atomicLoad(&takers[list][1]);
    let bit = (1u << (i & 31)) - 1;
    let before = select(countOneBits(low) + countOneBits(high & bit), countOneBits(low & bit), i < 32);
    let at = tally[group.x * LISTS + list] + before;
    if (at < lists[list].y) { drawn[lists[list].x + at] = entries[k].tree; }
  }
}
