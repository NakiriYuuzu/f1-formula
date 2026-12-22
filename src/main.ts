/**
 * Page entry: `?practice=1` opens the practice lab, anything else the game. The lab's own parameters open it too (links
 * from the time it had its own page). Each side brings its own style sheet, so only one of them may load.
 */
const query = new URLSearchParams(location.search);
const practice = !query.has('quick') && ['practice', 'track', 'cars', 'team', 'night', 'wet'].some((key) => query.has(key));
void (practice ? import('./supernova/main') : import('./app/boot'));
