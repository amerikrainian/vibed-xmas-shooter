// usage: node tools/node/build-icons.mjs
// Draws the Home Screen icons into public/icons/. They fill the whole square, because phones round the corners themselves.
import sharp from 'sharp';
const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><path fill='#16243a' d='M0 0h32v32H0z'/><path d='M16 5v22M5 16h22M8 8l16 16M24 8 8 24' stroke='#fff' stroke-width='2.5'/></svg>`;
for (const size of [180, 192, 512]) await sharp(Buffer.from(svg), { density: 72 * (size / 32) }).resize(size).flatten({ background: '#16243a' }).png({ palette: true }).toFile(`public/icons/icon-${size}.png`);
