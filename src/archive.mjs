/**
 * 归档：把构建产物打包为 tar.gz（SSH 部署直传）或 zip（手动上传/下载）。
 * 纯 Node 实现，不依赖系统 tar。
 */
import zlib from 'node:zlib';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { toPosix } from './util.mjs';

/* ------------------------------------------------------------------ */
/* tar.gz                                                              */
/* ------------------------------------------------------------------ */

function octal(value, width) {
  const s = Math.max(0, Math.floor(value)).toString(8);
  return `${'0'.repeat(Math.max(0, width - 1 - s.length))}${s}\0`;
}

function tarHeader({ name, size, mtimeMs, mode = 0o644, type = '0' }) {
  const header = Buffer.alloc(512, 0);
  let fileName = name;
  let prefix = '';
  if (Buffer.byteLength(fileName) > 100) {
    // 实际路径由前面的 GNU LongLink 头给出，这里只放一个截断占位
    fileName = Buffer.from(name, 'utf8').subarray(0, 100).toString('utf8');
  }

  header.write(fileName, 0, 100, 'utf8');
  header.write(octal(mode, 8), 100, 8, 'ascii');
  header.write(octal(0, 8), 108, 8, 'ascii');
  header.write(octal(0, 8), 116, 8, 'ascii');
  header.write(octal(size, 12), 124, 12, 'ascii');
  header.write(octal(Math.floor((mtimeMs || Date.now()) / 1000), 12), 136, 12, 'ascii');
  header.write('        ', 148, 8, 'ascii');
  header.write(type, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.write(prefix, 345, 155, 'utf8');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${octal(checksum, 7)} `, 148, 8, 'ascii');
  return header;
}

/**
 * 把一组文件打包为 tar.gz。
 * @param {Array<{abs:string, rel:string, size?:number, mtimeMs?:number}>} files
 */
export function createTarGz(files) {
  const chunks = [];
  for (const file of files) {
    let buffer;
    try { buffer = fs.readFileSync(file.abs); } catch { continue; }
    const rel = toPosix(file.rel).replace(/^\/+/, '');
    if (!rel || rel.split('/').some((part) => part === '..')) continue;
    if (Buffer.byteLength(rel) > 100) {
      // GNU longname：先写一个 LongLink 头，再写真实文件头
      const nameBuffer = Buffer.concat([Buffer.from(rel, 'utf8'), Buffer.from([0])]);
      chunks.push(tarHeader({ name: '././@LongLink', size: nameBuffer.length, mtimeMs: file.mtimeMs, type: 'L' }));
      chunks.push(nameBuffer);
      const namePadding = (512 - (nameBuffer.length % 512)) % 512;
      if (namePadding) chunks.push(Buffer.alloc(namePadding, 0));
    }
    chunks.push(tarHeader({ name: rel, size: buffer.length, mtimeMs: file.mtimeMs }));
    chunks.push(buffer);
    const padding = (512 - (buffer.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
}

export async function createTarGzFromDir(root, files) {
  return createTarGz(files);
}

/* ------------------------------------------------------------------ */
/* zip                                                                 */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | (Math.floor(date.getSeconds() / 2) & 0x1f),
    date: (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f),
  };
}

/**
 * 创建 zip（deflate）。适合 dist 下载备用，不写入临时文件。
 * @param {Array<{abs:string, rel:string, mtimeMs?:number}>} files
 */
export function createZip(files, rootLabel = '') {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  let written = 0;

  for (const file of files) {
    let data;
    try { data = fs.readFileSync(file.abs); } catch { continue; }
    const rel = toPosix(file.rel || path.relative(path.dirname(file.abs), file.abs)).replace(/^\/+/, '');
    if (!rel || rel.split('/').some((part) => part === '..')) continue;
    const nameBuf = Buffer.from(rel, 'utf8');
    const crc = crc32(data);
    let compressed;
    let method = 8;
    try {
      compressed = zlib.deflateRawSync(data, { level: 9 });
      if (compressed.length >= data.length) { compressed = data; method = 0; }
    } catch {
      compressed = data;
      method = 0;
    }
    const dt = dosDateTime(file.mtimeMs ? new Date(file.mtimeMs) : new Date());

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dt.time, 10);
    local.writeUInt16LE(dt.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localChunks.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dt.time, 12);
    central.writeUInt16LE(dt.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
    written += 1;
  }

  const centralSize = centralChunks.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(written, 8);
  end.writeUInt16LE(written, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, ...centralChunks, end]);
}

export async function writeZip(file, files) {
  await fsp.writeFile(file, createZip(files));
  return file;
}
