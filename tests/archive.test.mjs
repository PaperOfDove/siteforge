import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createTarGz, createZip, crc32 } from '../src/archive.mjs';

function parseTarGz(buffer) {
  const tar = zlib.gunzipSync(buffer);
  const files = [];
  let offset = 0;
  let longName = '';
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    let name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const size = parseInt(header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim(), 8);
    const content = tar.subarray(offset + 512, offset + 512 + size);
    const type = String.fromCharCode(header[156] || 48);
    if (type === 'L') {
      longName = content.toString('utf8').replace(/\0.*$/, '');
    } else {
      if (longName) { name = longName; longName = ''; }
      files.push({ name: prefix ? `${prefix}/${name}` : name, content });
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

test('tar.gz 保留目录结构与二进制内容', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tar-'));
  try {
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<h1>你好</h1>');
    fs.writeFileSync(path.join(dir, 'sub', 'a.bin'), Buffer.from([0, 1, 2, 3, 255]));
    const files = [
      { abs: path.join(dir, 'index.html'), rel: 'index.html', mtimeMs: Date.now() },
      { abs: path.join(dir, 'sub', 'a.bin'), rel: 'sub/a.bin', mtimeMs: Date.now() },
    ];
    const gz = createTarGz(files);
    const parsed = parseTarGz(gz);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].name, 'index.html');
    assert.equal(parsed[0].content.toString(), '<h1>你好</h1>');
    assert.equal(parsed[1].name, 'sub/a.bin');
    assert.deepEqual([...parsed[1].content], [0, 1, 2, 3, 255]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function parseZip(buffer) {
  const entries = [];
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const crc = buffer.readUInt32LE(offset + 14);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? zlib.inflateRawSync(compressed) : compressed;
    entries.push({ name, data, crc });
    offset = dataStart + compressedSize;
  }
  return entries;
}

test('zip 可被解析，CRC32 正确', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-zip-'));
  try {
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    const text = 'console.log("你好，世界");'.repeat(40);
    fs.writeFileSync(path.join(dir, 'index.html'), text);
    fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'alert(1)');
    const zip = createZip([
      { abs: path.join(dir, 'index.html'), rel: 'index.html', mtimeMs: Date.now() },
      { abs: path.join(dir, 'assets', 'app.js'), rel: 'assets/app.js', mtimeMs: Date.now() },
    ]);
    const entries = parseZip(zip);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].name, 'index.html');
    assert.equal(entries[0].data.toString(), text);
    assert.equal(entries[0].crc, crc32(entries[0].data));
    assert.equal(entries[1].name, 'assets/app.js');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CRC32 与标准测试值一致', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('zip 目录条目数按实际写入的文件计数（跳过读取失败的文件）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-zip-count-'));
  try {
    fs.writeFileSync(path.join(dir, 'ok.txt'), 'hello');
    const zip = createZip([
      { abs: path.join(dir, 'ok.txt'), rel: 'ok.txt', mtimeMs: Date.now() },
      { abs: path.join(dir, 'missing.txt'), rel: 'missing.txt', mtimeMs: Date.now() },
    ]);
    const entries = parseZip(zip);
    assert.equal(entries.length, 1);
    const eocd = zip.length - 22;
    assert.equal(zip.readUInt32LE(eocd), 0x06054b50);
    assert.equal(zip.readUInt16LE(eocd + 8), 1);
    assert.equal(zip.readUInt16LE(eocd + 10), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('超过 100 字节的中文路径使用 GNU LongLink', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-long-'));
  try {
    const rel = `图片/${'很长的中文文件名'.repeat(8)}.png`;
    fs.mkdirSync(path.join(dir, '图片'), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), Buffer.from('png-data'));
    const gz = createTarGz([{ abs: path.join(dir, rel), rel, mtimeMs: Date.now() }]);
    const parsed = parseTarGz(gz);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].name, rel);
    assert.equal(parsed[0].content.toString(), 'png-data');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
