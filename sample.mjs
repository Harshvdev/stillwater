import { PNG } from 'pngjs';
import { readFileSync } from 'fs';
const png = PNG.sync.read(readFileSync(process.argv[2]));
const { width, height, data } = png;
const pts = JSON.parse(process.argv[3]);
for (const [x, y] of pts) {
  const i = (Math.round(y) * width + Math.round(x)) * 4;
  console.log(`(${x},${y}) = rgb(${data[i]},${data[i+1]},${data[i+2]}) #${data[i].toString(16).padStart(2,'0')}${data[i+1].toString(16).padStart(2,'0')}${data[i+2].toString(16).padStart(2,'0')}`);
}
