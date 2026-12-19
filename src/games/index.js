// Every game with a high-score list. The key is the game's id in the URL:
//   https://api.maraudersarcade.com/scores/<id>
//
// To add a game: write a module like bricky-break.js with
//   maxEntries  – how many scores the list shows
//   score(data) – returns { score, playedMs } from what the game sent, or throws
// and add it here.
import brickyBreak from './bricky-break.js';
import tileBlast from './tile-blast.js';
import pixelGlide from './pixel-glide.js';

export default {
  'bricky-break': brickyBreak,
  'tile-blast': tileBlast,
  'pixel-glide': pixelGlide,
};
