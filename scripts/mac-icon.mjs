import { deflateSync } from "node:zlib";

function crc32(bytes) {
  let checksum = 0xffffffff;
  for (const byte of bytes) {
    checksum ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      checksum = (checksum >>> 1) ^ ((checksum & 1) ? 0xedb88320 : 0);
    }
  }
  return (checksum ^ 0xffffffff) >>> 0;
}

function chunk(name, data) {
  const type = Buffer.from(name);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length);
  type.copy(header, 4);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([header, data, checksum]);
}

function png(size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = size * 4 + 1;
  const pixels = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;
      const dx = Math.abs(nx - 0.5);
      const dy = Math.abs(ny - 0.5);
      const corner = Math.hypot(Math.max(dx - 0.27, 0), Math.max(dy - 0.27, 0));
      const alpha = Math.max(0, Math.min(1, (0.16 - corner) * size + 0.5));
      const index = y * stride + x * 4 + 1;
      const diamond = dx + dy;
      const light = (diamond >= 0.19 && diamond <= 0.225) || diamond < 0.052;
      const blend = (nx + ny) * 10;
      pixels[index] = light ? 255 : 0;
      pixels[index + 1] = light ? 255 : Math.round(97 + blend);
      pixels[index + 2] = light ? 255 : Math.round(220 + blend);
      pixels[index + 3] = Math.round(alpha * 255);
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

export function appIcon() {
  const images = [["ic08", 256], ["ic09", 512], ["ic10", 1024]].map(([type, size]) => {
    const data = png(size);
    const header = Buffer.alloc(8);
    header.write(type);
    header.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([header, data]);
  });
  const header = Buffer.alloc(8);
  header.write("icns");
  header.writeUInt32BE(images.reduce((bytes, image) => bytes + image.length, 8), 4);
  return Buffer.concat([header, ...images]);
}
