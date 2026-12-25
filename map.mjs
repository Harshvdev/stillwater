import { PNG } from 'pngjs';
import { readFileSync } from 'fs';
const png = PNG.sync.read(readFileSync(process.argv[2]));
const { width, height, data } = png;
const stepX = +(process.argv[3] || 12), stepY = +(process.argv[4] || 12) || stepX;
const cls = (r,g,b) => {
  if (b > 120 && b > r + 40 && b > g + 30) return 'W';            // water
  if (g > r + 25 && g > b + 40) return 'g';                       // grass
  if (r > 200 && g > 170 && b > 110 && r - b > 60) return 's';    // sand
  if (r > 150 && g > 110 && b < 130 && r - b > 45) return 'S';     // darker tan/dirt
  if (Math.abs(r-g) < 25 && Math.abs(g-b) < 25 && r > 110) return 't'; // grey rock
  if (r > 150 && g < 90) return 'R';                              // red (player)
  if (r < 70 && g < 70 && b < 70) return 'k';
  return '.';
};
for (let y = 0; y < height; y += stepY) {
  let row = '';
  for (let x = 0; x < width; x += stepX) {
    const i = (Math.round(y) * width + Math.round(x)) * 4;
    row += cls(data[i], data[i+1], data[i+2]);
  }
  console.log(String(y).padStart(3) + ' ' + row);
}
