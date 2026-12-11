import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";

/**
 * Draws the app icons.
 *
 * Kept as a script rather than a build step because these change roughly never,
 * and a dependency-free 80-line PNG writer is a better trade than adding an
 * image library to a project that otherwise has three runtime dependencies.
 *
 *   node scripts/make-icons.mjs
 *   node scripts/make-icons.mjs ../jarvis-desktop
 */

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // truecolour with alpha
  // Each scanline is prefixed with its filter type; 0 means none, which costs a
  // little size and saves implementing five filters nobody will read.
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Android launcher artwork: jarvis-glasses-android@85e065cc, core/src/main/res/
// drawable/ic_launcher_{background,foreground}.xml. Keep positions and colours in sync.
const dots = [30, 42, 54, 66, 78].flatMap((x, i) => {
  const [first, last] = i === 0 || i === 4 ? [38, 70] : [30, 78];
  return Array.from({ length: (last - first) / 8 + 1 }, (_, row) => {
    const y = first + 8 * row;
    return [x, y, i === 2 ? [76, 196, 110] : y === first || y === last ? [44, 44, 44] : [237, 237, 237]];
  });
});

// The black shape round the dots, for icons with nothing round it: the outermost
// dots' centres, joined, and how far outside that line the black reaches.
const outline = [[42, 30], [66, 30], [78, 38], [78, 70], [66, 78], [42, 78], [30, 70], [30, 38]];
const REACH = 7.4;

function pastOutline(x, y) {
  let nearest = Infinity;
  let inside = true;
  outline.forEach(([ax, ay], i) => {
    const [bx, by] = outline[(i + 1) % outline.length];
    const [ex, ey] = [bx - ax, by - ay];
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)));
    nearest = Math.min(nearest, Math.hypot(x - ax - t * ex, y - ay - t * ey));
    if (ex * (y - ay) - ey * (x - ax) < 0) inside = false;
  });
  return (inside ? -nearest : nearest) - REACH;
}

function drawMeter(size, viewport, shape = "full") {
  const buf = Buffer.alloc(size * size * 4);
  const unit = viewport / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - size / 2) * unit;
      const dy = (y + 0.5 - size / 2) * unit;
      const i = (y * size + x) * 4;
      buf.fill(14, i, i + 3);
      buf[i + 3] = 255;
      if (shape === "outline") {
        buf[i + 3] = Math.round(255 * Math.max(0, Math.min(1, 0.5 - pastOutline(dx + 54, dy + 54) / unit)));
      }
      if (shape === "rounded") {
        const radius = viewport * 0.21;
        const q = viewport / 2 - radius;
        const d = Math.hypot(Math.max(0, Math.abs(dx) - q), Math.max(0, Math.abs(dy) - q));
        buf[i + 3] = Math.round(255 * Math.max(0, Math.min(1, 0.5 + (radius - d) / unit)));
      }
      for (const [cx, cy, rgb] of dots) {
        const d = Math.hypot(dx + 54 - cx, dy + 54 - cy);
        const coverage = Math.max(0, Math.min(1, 0.5 + (3.4 - d) / unit));
        if (coverage === 0) continue;
        for (let c = 0; c < 3; c++) buf[i + c] = Math.round(14 + (rgb[c] - 14) * coverage);
        break;
      }
    }
  }
  return png(size, size, buf);
}

const desktop = process.argv[2];
const out = desktop ? [
  [`${desktop}/assets/icon.png`, 128, 78, "rounded"],
  [`${desktop}/build/icon.png`, 512, 78, "rounded"],
] : [
  ["public/icons/icon-192.png", 192, 64.8, "outline"],
  ["public/icons/icon-512.png", 512, 64.8, "outline"],
  // Phones cut an icon to a shape of their own and paint what is see-through, so
  // these two are black to the edge.
  ["public/icons/apple-touch-icon.png", 180, 78],
  // Full adaptive viewport keeps every dot within the maskable safe circle.
  ["public/icons/maskable-512.png", 512, 108],
];
if (!desktop) mkdirSync("public/icons", { recursive: true });
for (const [path, size, viewport, shape] of out) {
  writeFileSync(path, drawMeter(size, viewport, shape));
  console.log(`${path}  ${size}x${size}`);
}
