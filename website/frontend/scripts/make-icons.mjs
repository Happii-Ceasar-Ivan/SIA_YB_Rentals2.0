// Generates placeholder PWA icons (solid #15181c with a white "YB") with no dependencies.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";

const BG = [0x15, 0x18, 0x1c];
const FONT = {
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
};

function crc32(buf) {
  let c,
    crc = ~0;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return ~crc >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size) {
  const cell = Math.floor(size / 16); // glyph pixel size
  const textW = (5 + 1 + 5) * cell;
  const x0 = Math.floor((size - textW) / 2);
  const y0 = Math.floor((size - 7 * cell) / 2);
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) {
      let on = false;
      const gy = Math.floor((y - y0) / cell);
      const gx = Math.floor((x - x0) / cell);
      if (y >= y0 && x >= x0 && gy < 7 && gx < 11) {
        if (gx < 5) on = FONT.Y[gy][gx] === "1";
        else if (gx >= 6) on = FONT.B[gy][gx - 6] === "1";
      }
      const px = on ? [255, 255, 255] : BG;
      row.set(px, 1 + x * 3);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

mkdirSync("public/icons", { recursive: true });
for (const s of [192, 512]) writeFileSync(`public/icons/icon-${s}.png`, png(s));
