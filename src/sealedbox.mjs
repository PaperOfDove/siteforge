/**
 * GitHub Actions Secrets 需要的 libsodium sealed box（crypto_box_seal）。
 *
 * Node 自带 X25519，但没有 XSalsa20-Poly1305 / BLAKE2b-24，
 * 这里用纯 JS 实现三个基础件：
 *   - Salsa20 / HSalsa20 / XSalsa20（32 位整数运算）
 *   - Poly1305（BigInt 实现，消息很短，性能足够）
 *   - BLAKE2b 可变长度摘要（BigInt 实现）
 * 已用 libsodium 官方 secretbox 测试向量与 Node 的 blake2b512 交叉校验。
 */
import crypto from 'node:crypto';

const MASK64 = 0xffffffffffffffffn;
const MASK32 = 0xffffffff;

/* ------------------------------------------------------------------ */
/* Salsa20                                                             */
/* ------------------------------------------------------------------ */

const SIGMA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];

function rotl32(x, n) {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

function readU32(buffer, offset) {
  return (buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16) | (buffer[offset + 3] << 24)) >>> 0;
}

function writeU32(buffer, offset, value) {
  buffer[offset] = value & 0xff;
  buffer[offset + 1] = (value >>> 8) & 0xff;
  buffer[offset + 2] = (value >>> 16) & 0xff;
  buffer[offset + 3] = (value >>> 24) & 0xff;
}

function salsaRounds(x) {
  for (let i = 0; i < 10; i += 1) {
    x[4] ^= rotl32((x[0] + x[12]) >>> 0, 7); x[8] ^= rotl32((x[4] + x[0]) >>> 0, 9);
    x[12] ^= rotl32((x[8] + x[4]) >>> 0, 13); x[0] ^= rotl32((x[12] + x[8]) >>> 0, 18);

    x[9] ^= rotl32((x[5] + x[1]) >>> 0, 7); x[13] ^= rotl32((x[9] + x[5]) >>> 0, 9);
    x[1] ^= rotl32((x[13] + x[9]) >>> 0, 13); x[5] ^= rotl32((x[1] + x[13]) >>> 0, 18);

    x[14] ^= rotl32((x[10] + x[6]) >>> 0, 7); x[2] ^= rotl32((x[14] + x[10]) >>> 0, 9);
    x[6] ^= rotl32((x[2] + x[14]) >>> 0, 13); x[10] ^= rotl32((x[6] + x[2]) >>> 0, 18);

    x[3] ^= rotl32((x[15] + x[11]) >>> 0, 7); x[7] ^= rotl32((x[3] + x[15]) >>> 0, 9);
    x[11] ^= rotl32((x[7] + x[3]) >>> 0, 13); x[15] ^= rotl32((x[11] + x[7]) >>> 0, 18);

    x[1] ^= rotl32((x[0] + x[3]) >>> 0, 7); x[2] ^= rotl32((x[1] + x[0]) >>> 0, 9);
    x[3] ^= rotl32((x[2] + x[1]) >>> 0, 13); x[0] ^= rotl32((x[3] + x[2]) >>> 0, 18);

    x[6] ^= rotl32((x[5] + x[4]) >>> 0, 7); x[7] ^= rotl32((x[6] + x[5]) >>> 0, 9);
    x[4] ^= rotl32((x[7] + x[6]) >>> 0, 13); x[5] ^= rotl32((x[4] + x[7]) >>> 0, 18);

    x[11] ^= rotl32((x[10] + x[9]) >>> 0, 7); x[8] ^= rotl32((x[11] + x[10]) >>> 0, 9);
    x[9] ^= rotl32((x[8] + x[11]) >>> 0, 13); x[10] ^= rotl32((x[9] + x[8]) >>> 0, 18);

    x[12] ^= rotl32((x[15] + x[14]) >>> 0, 7); x[13] ^= rotl32((x[12] + x[15]) >>> 0, 9);
    x[14] ^= rotl32((x[13] + x[12]) >>> 0, 13); x[15] ^= rotl32((x[14] + x[13]) >>> 0, 18);
  }
  return x;
}

function salsaState(key, inputWords) {
  return [
    SIGMA[0],
    readU32(key, 0), readU32(key, 4), readU32(key, 8), readU32(key, 12),
    SIGMA[1],
    inputWords[0] >>> 0, inputWords[1] >>> 0, inputWords[2] >>> 0, inputWords[3] >>> 0,
    SIGMA[2],
    readU32(key, 16), readU32(key, 20), readU32(key, 24), readU32(key, 28),
    SIGMA[3],
  ];
}

/** HSalsa20(key32, nonce16) → 32 字节子密钥 */
export function hsalsa20(key, nonce16) {
  const input = [readU32(nonce16, 0), readU32(nonce16, 4), readU32(nonce16, 8), readU32(nonce16, 12)];
  const x = salsaState(key, input);
  salsaRounds(x);
  const out = Buffer.alloc(32);
  [0, 5, 10, 15, 6, 7, 8, 9].forEach((idx, i) => writeU32(out, i * 4, x[idx] >>> 0));
  return out;
}

/** XSalsa20 密钥流（从第 0 块开始） */
export function xsalsa20Stream(key, nonce24, length) {
  const subkey = hsalsa20(key, nonce24.subarray(0, 16));
  const nonce8 = nonce24.subarray(16, 24);
  const out = Buffer.alloc(length);
  let counter = 0;
  let offset = 0;
  while (offset < length) {
    const input = [readU32(nonce8, 0), readU32(nonce8, 4), counter >>> 0, Math.floor(counter / 2 ** 32) >>> 0];
    const state = salsaState(subkey, input);
    const original = state.slice();
    salsaRounds(state);
    for (let i = 0; i < 16; i += 1) {
      const word = (state[i] + original[i]) >>> 0;
      const bytes = Math.min(4, length - offset);
      for (let b = 0; b < bytes; b += 1) out[offset + b] = (word >>> (8 * b)) & 0xff;
      offset += bytes;
      if (offset >= length) break;
    }
    counter += 1;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Poly1305                                                            */
/* ------------------------------------------------------------------ */

function leToBigInt(buf) {
  let n = 0n;
  for (let i = buf.length - 1; i >= 0; i -= 1) n = (n << 8n) | BigInt(buf[i]);
  return n;
}

function bigIntToLE(n, length) {
  const out = Buffer.alloc(length);
  let v = n;
  for (let i = 0; i < length; i += 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function poly1305(message, key) {
  if (key.length !== 32) throw new Error('Poly1305 key 必须为 32 字节');
  const rClamp = 0x0ffffffc0ffffffc0ffffffc0fffffffn;
  const r = leToBigInt(key.subarray(0, 16)) & rClamp;
  const s = leToBigInt(key.subarray(16, 32));
  const p = (1n << 130n) - 5n;
  let acc = 0n;
  for (let offset = 0; offset < message.length; offset += 16) {
    const block = message.subarray(offset, offset + 16);
    const n = leToBigInt(block) + (1n << BigInt(block.length * 8));
    acc = ((acc + n) * r) % p;
  }
  acc = (acc + s) & ((1n << 128n) - 1n);
  return bigIntToLE(acc, 16);
}

/* ------------------------------------------------------------------ */
/* XSalsa20-Poly1305（crypto_secretbox）                               */
/* ------------------------------------------------------------------ */

/** 返回 tag(16) || ciphertext，与 libsodium crypto_secretbox 输出布局一致 */
export function secretbox(message, nonce24, key) {
  if (key.length !== 32) throw new Error('secretbox key 必须为 32 字节');
  if (nonce24.length !== 24) throw new Error('secretbox nonce 必须为 24 字节');
  const stream = xsalsa20Stream(key, nonce24, message.length + 32);
  const polyKey = stream.subarray(0, 32);
  const cipher = Buffer.alloc(message.length);
  for (let i = 0; i < message.length; i += 1) cipher[i] = message[i] ^ stream[32 + i];
  const tag = poly1305(cipher, polyKey);
  return Buffer.concat([tag, cipher]);
}

/* ------------------------------------------------------------------ */
/* BLAKE2b                                                             */
/* ------------------------------------------------------------------ */

const BLAKE_IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];

const BLAKE_SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];

const rotr64 = (x, n) => ((x >> BigInt(n)) | (x << BigInt(64 - n))) & MASK64;

function blakeG(v, a, b, c, d, x, y) {
  v[a] = (v[a] + v[b] + x) & MASK64;
  v[d] = rotr64(v[d] ^ v[a], 32);
  v[c] = (v[c] + v[d]) & MASK64;
  v[b] = rotr64(v[b] ^ v[c], 24);
  v[a] = (v[a] + v[b] + y) & MASK64;
  v[d] = rotr64(v[d] ^ v[a], 16);
  v[c] = (v[c] + v[d]) & MASK64;
  v[b] = rotr64(v[b] ^ v[c], 63);
}

function blakeCompress(h, block, counter, last) {
  const m = new Array(16);
  for (let i = 0; i < 16; i += 1) {
    let word = 0n;
    for (let b = 7; b >= 0; b -= 1) word = (word << 8n) | BigInt(block[i * 8 + b]);
    m[i] = word;
  }
  const v = new Array(16);
  for (let i = 0; i < 8; i += 1) { v[i] = h[i]; v[i + 8] = BLAKE_IV[i]; }
  const tLow = counter >>> 0;
  const tHigh = Math.floor(counter / 4294967296) >>> 0;
  v[12] ^= BigInt(tLow);
  v[13] ^= BigInt(tHigh);
  if (last) v[14] ^= MASK64;

  for (let round = 0; round < 12; round += 1) {
    const s = BLAKE_SIGMA[round % 10];
    blakeG(v, 0, 4, 8, 12, m[s[0]], m[s[1]]);
    blakeG(v, 1, 5, 9, 13, m[s[2]], m[s[3]]);
    blakeG(v, 2, 6, 10, 14, m[s[4]], m[s[5]]);
    blakeG(v, 3, 7, 11, 15, m[s[6]], m[s[7]]);
    blakeG(v, 0, 5, 10, 15, m[s[8]], m[s[9]]);
    blakeG(v, 1, 6, 11, 12, m[s[10]], m[s[11]]);
    blakeG(v, 2, 7, 8, 13, m[s[12]], m[s[13]]);
    blakeG(v, 3, 4, 9, 14, m[s[14]], m[s[15]]);
  }
  for (let i = 0; i < 8; i += 1) h[i] = h[i] ^ v[i] ^ v[i + 8];
}

/** BLAKE2b（无密钥），outLen 1..64 */
export function blake2b(message, outLen = 32) {
  if (!Number.isInteger(outLen) || outLen < 1 || outLen > 64) throw new Error('BLAKE2b 输出长度必须为 1..64');
  const h = BLAKE_IV.slice();
  h[0] ^= 0x01010000n ^ BigInt(outLen);
  const data = Buffer.from(message);
  const fullBlocks = Math.floor(data.length / 128);
  const remainder = data.length % 128;
  const blocks = data.length === 0 ? 1 : fullBlocks + (remainder > 0 ? 1 : 0);
  let counter = 0;
  for (let i = 0; i < blocks; i += 1) {
    const isLast = i === blocks - 1;
    const actualLen = isLast ? (remainder === 0 && data.length > 0 ? 128 : remainder) : 128;
    counter += isLast ? actualLen : 128;
    const block = Buffer.alloc(128, 0);
    const start = i * 128;
    data.copy(block, 0, start, Math.min(start + 128, data.length));
    blakeCompress(h, block, counter, isLast);
  }
  const out = Buffer.alloc(64);
  for (let i = 0; i < 8; i += 1) {
    let word = h[i];
    for (let b = 0; b < 8; b += 1) {
      out[i * 8 + b] = Number(word & 0xffn);
      word >>= 8n;
    }
  }
  return out.subarray(0, outLen);
}

/* ------------------------------------------------------------------ */
/* X25519 + sealed box                                                 */
/* ------------------------------------------------------------------ */

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

export function x25519PublicFromRaw(raw32) {
  if (!Buffer.isBuffer(raw32) || raw32.length !== 32) throw new Error('X25519 公钥必须为 32 字节');
  return crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, raw32]),
    format: 'der',
    type: 'spki',
  });
}

export function x25519PrivateFromRaw(raw32) {
  return crypto.createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, raw32]),
    format: 'der',
    type: 'pkcs8',
  });
}

export function rawX25519Public(keyObject) {
  return keyObject.export({ format: 'der', type: 'spki' }).subarray(-32);
}

/**
 * 对齐 libsodium crypto_box_beforenm：X25519 裸共享密钥不能直接当 box 密钥，
 * 必须再做一次 HSalsa20(shared, 16 字节零) 派生。
 */
function boxKeyFromSharedSecret(shared) {
  return hsalsa20(shared, Buffer.alloc(16));
}

/**
 * libsodium crypto_box_seal：
 *   epk = 临时 X25519 公钥（32 字节）
 *   nonce = BLAKE2b-24(epk || recipientPk)
 *   key   = HSalsa20(X25519(esk, recipientPk), 0^16)   ← 与 crypto_box_beforenm 一致
 *   cipher = XSalsa20-Poly1305(key, nonce, message)
 *   输出 = epk || tag || cipher
 *
 * 注意：crypto_box_seal 不是直接拿 X25519 的裸输出当密钥，libsodium 会先做一次
 * HSalsa20 派生（crypto_box_beforenm）；少了这一步，密文只有本实现能解开，
 * GitHub 的 Actions Secrets 无法解密。
 */
export function sealedBox(message, recipientPublicKey32) {
  const recipient = x25519PublicFromRaw(Buffer.from(recipientPublicKey32));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const ephemeralPublic = rawX25519Public(publicKey);
  const shared = crypto.diffieHellman({ privateKey, publicKey: recipient });
  const boxKey = boxKeyFromSharedSecret(shared);
  const nonce = blake2b(Buffer.concat([ephemeralPublic, Buffer.from(recipientPublicKey32)]), 24);
  const box = secretbox(Buffer.from(message), nonce, boxKey);
  return Buffer.concat([ephemeralPublic, box]);
}

/** 仅供测试/排障：解开 sealed box 需要接收方私钥 */
export function openSealedBox(sealed, recipientPrivateKey32) {
  const ephemeralPublic = sealed.subarray(0, 32);
  const box = sealed.subarray(32);
  const privateKey = x25519PrivateFromRaw(Buffer.from(recipientPrivateKey32));
  const shared = crypto.diffieHellman({ privateKey, publicKey: x25519PublicFromRaw(ephemeralPublic) });
  const boxKey = boxKeyFromSharedSecret(shared);
  const nonce = blake2b(Buffer.concat([ephemeralPublic, rawX25519Public(crypto.createPublicKey(privateKey))]), 24);
  const tag = box.subarray(0, 16);
  const cipher = box.subarray(16);
  const stream = xsalsa20Stream(boxKey, nonce, cipher.length + 32);
  const polyKey = stream.subarray(0, 32);
  const expected = poly1305(cipher, polyKey);
  if (!crypto.timingSafeEqual(tag, expected)) throw new Error('sealed box 校验失败');
  const message = Buffer.alloc(cipher.length);
  for (let i = 0; i < cipher.length; i += 1) message[i] = cipher[i] ^ stream[32 + i];
  return message;
}

/** 加密 GitHub Actions Secret：返回 base64 字符串 */
export function encryptSecret(value, publicKeyBase64) {
  const publicKey = Buffer.from(String(publicKeyBase64), 'base64');
  if (publicKey.length !== 32) throw new Error('GitHub 公钥长度不正确');
  return sealedBox(Buffer.from(String(value), 'utf8'), publicKey).toString('base64');
}
