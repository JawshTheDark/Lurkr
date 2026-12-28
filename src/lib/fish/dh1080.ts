// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// Pure-TypeScript DH1080 key exchange for FiSH (browser + Electron safe).

import { stdBase64Decode, stdBase64Encode } from './codec';

const PRIME = BigInt(
  '0x' +
    'FBE1022E23D213E8ACFA9AE8B9DFADA3EA6B7AC7A7B7E95AB5EB2DF858921FEADE95E6AC7BE7DE6A' +
    'DBAB8A783E7AF7A7FA6A2B7BEB1E72EAE2B72F9FA2BFB2A2EFBEFAC868BADB3E828FA8BADFADA3E4' +
    'CC1BE7E8AFE85E9698A783EB68FA07A77AB6AD7BEB618ACF9CA2897EB28A6189EFA07AB99A8A7FA9' +
    'AE299EFA7BA66DEAFEFBEFBF0B7D8B',
);
const PRIME_BYTES = 135;
const PUBLIC_CHARS = 181;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Bytes(msg: Uint8Array): Uint8Array {
  const bitLen = BigInt(msg.length) * 8n;
  const paddedLen = Math.ceil((msg.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(msg, 0);
  buf[msg.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setBigUint64(paddedLen - 8, bitLen, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let o = 0; o < buf.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(o + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = [h0, h1, h2, h3, h4, h5, h6, h7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((val, idx) => outView.setUint32(idx * 4, val, false));
  return out;
}

function bytesOf(n: bigint): Uint8Array {
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, '0');
  return out;
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function encode(data: Uint8Array): string {
  const b64 = stdBase64Encode(data);
  const pad = b64.indexOf('=');
  return pad < 0 ? `${b64}A` : b64.slice(0, pad);
}

function decode(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]+$/.test(text)) return null;
  let b64 = text.length % 4 === 1 && text.endsWith('A') ? text.slice(0, -1) : text;
  if (b64.length % 4 === 1) return null;
  while (b64.length % 4) b64 += '=';
  return stdBase64Decode(b64);
}

export interface Dh1080Keypair {
  secret: bigint;
  publicKey: string;
}

export function generateDh1080(): Dh1080Keypair {
  for (;;) {
    const rand = new Uint8Array(PRIME_BYTES);
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      globalThis.crypto.getRandomValues(rand);
    } else {
      for (let i = 0; i < rand.length; i++) rand[i] = Math.floor(Math.random() * 256);
    }
    const secret = (BigInt(`0x${bytesToHex(rand)}`) % (PRIME - 3n)) + 2n;
    const pub = bytesOf(modPow(2n, secret, PRIME));
    if (pub.length !== PRIME_BYTES) continue;
    return { secret, publicKey: encode(pub) };
  }
}

export function dh1080Secret(secret: bigint, theirPublic: string): string | null {
  if (theirPublic.length !== PUBLIC_CHARS) return null;
  const raw = decode(theirPublic);
  if (!raw || raw.length === 0) return null;
  const y = BigInt(`0x${bytesToHex(raw)}`);
  if (y <= 1n || y >= PRIME - 1n) return null;
  const shared = bytesOf(modPow(y, secret, PRIME));
  return encode(sha256Bytes(shared));
}

export type Dh1080Message = { kind: 'init' | 'finish'; publicKey: string; cbc: boolean };

export function parseDh1080(text: string): Dh1080Message | null {
  const m = /^DH1080_(INIT|FINISH)(_CBC)? ([A-Za-z0-9+/]+)(?: (\S+))?\s*$/i.exec(text);
  if (!m) return null;
  return {
    kind: m[1]!.toUpperCase() === 'INIT' ? 'init' : 'finish',
    publicKey: m[3]!,
    cbc: !!m[2] || m[4]?.toUpperCase() === 'CBC',
  };
}

export function formatDh1080(kind: 'init' | 'finish', publicKey: string, cbc: boolean): string {
  return `DH1080_${kind === 'init' ? 'INIT' : 'FINISH'} ${publicKey}${cbc ? ' CBC' : ''}`;
}
