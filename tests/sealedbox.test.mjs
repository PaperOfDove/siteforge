import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  secretbox, blake2b, poly1305, x25519PublicFromRaw, x25519PrivateFromRaw,
  rawX25519Public, sealedBox, openSealedBox, hsalsa20, xsalsa20Stream,
} from '../src/sealedbox.mjs';

const hex = (s) => Buffer.from(s.replace(/\s+/g, ''), 'hex');

test('XSalsa20-Poly1305 与 libsodium secretbox 官方测试向量一致', () => {
  const key = hex(`
    1b27556473e985d462cd51197a9a46c7 6009549eac6474f206c4ee0844f68389
  `);
  const nonce = hex('69696ee955b62b73cd62bda875fc73d68219e0036b7a0b37');
  const message = hex(`
    be075fc53c81f2d5cf141316ebeb0c7b
    5228c52a4c62cbd44b66849b64244ffc
    e5ecbaaf33bd751a1ac728d45e6c6129
    6cdc3c01233561f41db66cce314adb31
    0e3be8250c46f06dceea3a7fa1348057
    e2f6556ad6b1318a024a838f21af1fde
    048977eb48f59ffd4924ca1c60902e52
    f0a089bc76897040e082f93776384864
    5e0705
  `);
  const expected = hex(`
    f3ffc7703f9400e52a7dfb4b3d3305d9
    8e993b9f48681273c29650ba32fc76ce
    48332ea7164d96a4476fb8c531a1186a
    c0dfc17c98dce87b4da7f011ec48c972
    71d2c20f9b928fe2270d6fb863d51738
    b48eeee314a7cc8ab932164548e526ae
    90224368517acfeabd6bb3732bc0e9da
    99832b61ca01b6de56244a9e88d5f9b3
    7973f622a43d14a6599b1f654cb45a74
    e355a5
  `);
  assert.equal(message.length, 131);
  assert.equal(secretbox(message, nonce, key).toString('hex'), expected.toString('hex'));
});

test('Poly1305 与 RFC 8439 测试向量一致', () => {
  const key = hex('85d6be7857556d337f4452fe42d506a80103808afb0db2fd4abff6af4149f51b');
  const tag = poly1305(Buffer.from('Cryptographic Forum Research Group', 'utf8'), key);
  assert.equal(tag.toString('hex'), 'a8061dc1305136c6c22b8baf0c0127a9');
});

test('BLAKE2b 与 Node/OpenSSL blake2b512 一致', () => {
  for (const length of [0, 1, 3, 63, 127, 128, 129, 255, 256, 1000, 4096]) {
    const data = crypto.randomBytes(length);
    const mine = blake2b(data, 64).toString('hex');
    const official = crypto.createHash('blake2b512').update(data).digest('hex');
    assert.equal(mine, official, `长度 ${length} 不一致`);
  }
});

test('X25519 与 RFC 7748 测试向量一致', () => {
  const alicePriv = x25519PrivateFromRaw(hex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a'));
  const bobPriv = x25519PrivateFromRaw(hex('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb'));
  const alicePub = rawX25519Public(crypto.createPublicKey(alicePriv));
  const bobPub = rawX25519Public(crypto.createPublicKey(bobPriv));
  assert.equal(alicePub.toString('hex'), '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
  assert.equal(bobPub.toString('hex'), 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
  const shared = crypto.diffieHellman({ privateKey: alicePriv, publicKey: x25519PublicFromRaw(bobPub) });
  assert.equal(shared.toString('hex'), '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');
});

test('sealed box 可加密并用接收方私钥解开', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pubRaw = rawX25519Public(publicKey);
  const privRaw = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const message = Buffer.from('SSH_PRIVATE_KEY=-----BEGIN OPENSSH PRIVATE KEY-----\n中文与符号 ~!@#$%^&*()\n-----END-----');
  const sealed = sealedBox(message, pubRaw);
  assert.equal(sealed.length, 32 + 16 + message.length);
  const opened = openSealedBox(sealed, privRaw);
  assert.equal(opened.toString('utf8'), message.toString('utf8'));
});

test('HSalsa20 派生与 NaCl crypto_box_beforenm / crypto_box 官方测试向量一致', () => {
  // 取自 NaCl tests/box.c 与 tests/secretbox.c（两处的密钥互为 beforenm 的输出）
  const aliceSk = hex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
  const bobPk = hex('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
  const nonce = hex('69696ee955b62b73cd62bda875fc73d68219e0036b7a0b37');
  const message = hex(`
    be075fc53c81f2d5cf141316ebeb0c7b
    5228c52a4c62cbd44b66849b64244ffc
    e5ecbaaf33bd751a1ac728d45e6c6129
    6cdc3c01233561f41db66cce314adb31
    0e3be8250c46f06dceea3a7fa1348057
    e2f6556ad6b1318a024a838f21af1fde
    048977eb48f59ffd4924ca1c60902e52
    f0a089bc76897040e082f93776384864
    5e0705
  `);
  const expectedCipher = hex(`
    f3ffc7703f9400e52a7dfb4b3d3305d9
    8e993b9f48681273c29650ba32fc76ce
    48332ea7164d96a4476fb8c531a1186a
    c0dfc17c98dce87b4da7f011ec48c972
    71d2c20f9b928fe2270d6fb863d51738
    b48eeee314a7cc8ab932164548e526ae
    90224368517acfeabd6bb3732bc0e9da
    99832b61ca01b6de56244a9e88d5f9b3
    7973f622a43d14a6599b1f654cb45a74
    e355a5
  `);
  const shared = crypto.diffieHellman({
    privateKey: x25519PrivateFromRaw(aliceSk),
    publicKey: x25519PublicFromRaw(bobPk),
  });
  // crypto_box_beforenm 的期望值：与 secretbox 测试向量用的 sk 完全相同
  const boxKey = hsalsa20(shared, Buffer.alloc(16));
  assert.equal(boxKey.toString('hex'), '1b27556473e985d462cd51197a9a46c76009549eac6474f206c4ee0844f68389');
  assert.equal(secretbox(message, nonce, boxKey).toString('hex'), expectedCipher.toString('hex'));
});

test('sealed box 与 crypto_box_seal 标准流程互通（按标准算法独立解密）', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pubRaw = rawX25519Public(publicKey);
  const privRaw = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const message = Buffer.from('SF_1_KEY=-----BEGIN OPENSSH PRIVATE KEY-----\n中文\n-----END-----');
  const sealed = sealedBox(message, pubRaw);

  // 不调用 openSealedBox：完全按 libsodium crypto_box_seal_open 的步骤独立推导
  const epk = sealed.subarray(0, 32);
  const tag = sealed.subarray(32, 48);
  const cipher = sealed.subarray(48);
  const shared = crypto.diffieHellman({
    privateKey: x25519PrivateFromRaw(privRaw),
    publicKey: x25519PublicFromRaw(epk),
  });
  const key = hsalsa20(shared, Buffer.alloc(16));              // crypto_box_beforenm
  const nonce = blake2b(Buffer.concat([epk, pubRaw]), 24);     // _crypto_box_seal_nonce
  const stream = xsalsa20Stream(key, nonce, cipher.length + 32);
  assert.ok(crypto.timingSafeEqual(tag, poly1305(cipher, stream.subarray(0, 32))), 'MAC 必须能用标准 HSalsa20 派生密钥校验');
  const plain = Buffer.alloc(cipher.length);
  for (let i = 0; i < cipher.length; i += 1) plain[i] = cipher[i] ^ stream[32 + i];
  assert.equal(plain.toString('utf8'), message.toString('utf8'));
});
