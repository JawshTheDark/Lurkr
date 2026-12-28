// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// Browser/Electron-compatible FiSH codec (#1607):
//   ECB  `+OK <fish-base64>`  12 chars per 8-byte block
//   CBC  `+OK *<base64>`      8-byte IV + Blowfish-CBC ciphertext

import { Blowfish, BLOCK_BYTES, MAX_KEY_BYTES } from './blowfish';

export type FishMode = 'cbc' | 'ecb';

export const DEFAULT_MODE: FishMode = 'cbc';

const PREFIXES = ['+OK ', 'mcps '] as const;
const SEND_PREFIX = '+OK ';

const FISH_B64 = './0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const FISH_UNB64 = new Int8Array(128).fill(-1);
for (let i = 0; i < FISH_B64.length; i++) FISH_UNB64[FISH_B64.charCodeAt(i)] = i;

const STD_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const STD_UNB64 = new Int8Array(128).fill(-1);
for (let i = 0; i < STD_B64.length; i++) STD_UNB64[STD_B64.charCodeAt(i)] = i;

const utf8Encode = new TextEncoder();
const utf8DecodeFatal = new TextDecoder('utf-8', { fatal: true });

export type ParsedKey = { ok: true; key: string; mode: FishMode } | { ok: false; reason: string };

export function parseFishKey(input: string): ParsedKey {
  let mode = DEFAULT_MODE;
  let key = input;
  const prefix = /^(cbc|ecb):/i.exec(input);
  if (prefix) {
    mode = prefix[1]!.toLowerCase() as FishMode;
    key = input.slice(prefix[0].length);
  }
  const bytes = utf8Encode.encode(key).length;
  if (bytes < 1) return { ok: false, reason: 'the key is empty' };
  if (bytes > MAX_KEY_BYTES) {
    return { ok: false, reason: `the key is longer than ${MAX_KEY_BYTES} bytes` };
  }
  if (/\s/.test(key)) return { ok: false, reason: 'the key has a space in it' };
  return { ok: true, key, mode };
}

/** The ciphertext of a FiSH line (`+OK …` or `mcps …`), else null. */
export function fishBody(text: string): string | null {
  for (const p of PREFIXES) {
    if (text.startsWith(p) && text.length > p.length) return text.slice(p.length);
  }
  return null;
}

export function stdBase64Encode(data: Uint8Array): string {
  let out = '';
  for (let i = 0; i < data.length; i += 3) {
    const a = data[i]!;
    const b = i + 1 < data.length ? data[i + 1]! : 0;
    const c = i + 2 < data.length ? data[i + 2]! : 0;
    const n = (a << 16) | (b << 8) | c;
    out += STD_B64[(n >>> 18) & 0x3f];
    out += STD_B64[(n >>> 12) & 0x3f];
    out += i + 1 < data.length ? STD_B64[(n >>> 6) & 0x3f] : '=';
    out += i + 2 < data.length ? STD_B64[n & 0x3f] : '=';
  }
  return out;
}

export function stdBase64Decode(b64: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) return null;
  if (b64.length === 0) return new Uint8Array(0);
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((b64.length / 4) * 3 - pad);
  let j = 0;
  for (let i = 0; i < b64.length; i += 4) {
    const a = STD_UNB64[b64.charCodeAt(i)]!;
    const b = STD_UNB64[b64.charCodeAt(i + 1)]!;
    const c = b64[i + 2] === '=' ? 0 : STD_UNB64[b64.charCodeAt(i + 2)]!;
    const d = b64[i + 3] === '=' ? 0 : STD_UNB64[b64.charCodeAt(i + 3)]!;
    if (a < 0 || b < 0 || c < 0 || d < 0) return null;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[j++] = (n >>> 16) & 0xff;
    if (b64[i + 2] !== '=') out[j++] = (n >>> 8) & 0xff;
    if (b64[i + 3] !== '=') out[j++] = n & 0xff;
  }
  return out;
}

function cipherFor(key: string): Blowfish {
  return new Blowfish(utf8Encode.encode(key));
}

function zeroPadded(text: string): Uint8Array {
  const raw = utf8Encode.encode(text);
  const out = new Uint8Array(Math.ceil(Math.max(raw.length, 1) / BLOCK_BYTES) * BLOCK_BYTES);
  out.set(raw);
  return out;
}

function fishBase64(data: Uint8Array): string {
  let out = '';
  for (let o = 0; o < data.length; o += BLOCK_BYTES) {
    let left = ((data[o]! << 24) | (data[o + 1]! << 16) | (data[o + 2]! << 8) | data[o + 3]!) >>> 0;
    let right =
      ((data[o + 4]! << 24) | (data[o + 5]! << 16) | (data[o + 6]! << 8) | data[o + 7]!) >>> 0;
    for (let i = 0; i < 6; i++) {
      out += FISH_B64[right & 0x3f];
      right >>>= 6;
    }
    for (let i = 0; i < 6; i++) {
      out += FISH_B64[left & 0x3f];
      left >>>= 6;
    }
  }
  return out;
}

function fishUnbase64(text: string): Uint8Array | null {
  if (text.length === 0 || text.length % 12 !== 0) return null;
  const out = new Uint8Array((text.length / 12) * BLOCK_BYTES);
  for (let b = 0; b * 12 < text.length; b++) {
    const words = [0, 0];
    for (let w = 0; w < 2; w++) {
      let word = 0;
      for (let i = 0; i < 6; i++) {
        const code = text.charCodeAt(b * 12 + w * 6 + i);
        const v = code < 128 ? FISH_UNB64[code]! : -1;
        if (v < 0) return null;
        word = (word | (v << (i * 6))) >>> 0;
      }
      words[w] = word;
    }
    const [right, left] = words as [number, number];
    const o = b * BLOCK_BYTES;
    out[o] = left >>> 24;
    out[o + 1] = (left >>> 16) & 0xff;
    out[o + 2] = (left >>> 8) & 0xff;
    out[o + 3] = left & 0xff;
    out[o + 4] = right >>> 24;
    out[o + 5] = (right >>> 16) & 0xff;
    out[o + 6] = (right >>> 8) & 0xff;
    out[o + 7] = right & 0xff;
  }
  return out;
}

function randomBlock(): Uint8Array {
  const block = new Uint8Array(BLOCK_BYTES);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(block);
    return block;
  }
  for (let i = 0; i < BLOCK_BYTES; i++) block[i] = Math.floor(Math.random() * 256);
  return block;
}

export function encryptFish(key: string, mode: FishMode, text: string, iv?: Uint8Array): string {
  const bf = cipherFor(key);
  const plain = zeroPadded(text);
  if (mode === 'ecb') return SEND_PREFIX + fishBase64(bf.ecb(plain, false));
  const block = iv ?? randomBlock();
  const cipher = bf.cbcEncrypt(plain, block);
  const body = new Uint8Array(block.length + cipher.length);
  body.set(block, 0);
  body.set(cipher, block.length);
  return `${SEND_PREFIX}*${stdBase64Encode(body)}`;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]!);
  return out;
}

function plainText(data: Uint8Array): string {
  const nul = data.indexOf(0);
  const bytes = nul < 0 ? data : data.subarray(0, nul);
  let text: string;
  try {
    text = utf8DecodeFatal.decode(bytes);
  } catch {
    text = decodeLatin1(bytes);
  }
  return text.replace(/[\r\n\u0000]/g, ' ');
}

export function decryptFish(key: string, body: string): { text: string; mode: FishMode } | null {
  const bf = cipherFor(key);
  const trimmed = body.trimEnd();
  if (!trimmed) return null;
  if (trimmed.startsWith('*')) {
    const b64 = trimmed.slice(1);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
    const data = stdBase64Decode(b64);
    if (!data || data.length < 2 * BLOCK_BYTES || data.length % BLOCK_BYTES !== 0) return null;
    const plain = bf.cbcDecrypt(data.subarray(BLOCK_BYTES), data.subarray(0, BLOCK_BYTES));
    return { text: plainText(plain), mode: 'cbc' };
  }
  const data = fishUnbase64(trimmed);
  if (!data) return null;
  return { text: plainText(bf.ecb(data, true)), mode: 'ecb' };
}

export function fishLineLength(mode: FishMode, plainBytes: number): number {
  const blocks = Math.ceil(Math.max(plainBytes, 1) / BLOCK_BYTES);
  if (mode === 'ecb') return SEND_PREFIX.length + blocks * 12;
  return SEND_PREFIX.length + 1 + Math.ceil(((blocks + 1) * BLOCK_BYTES) / 3) * 4;
}

export function maxFishPlainBytes(mode: FishMode, budget: number): number {
  let blocks = 0;
  while (fishLineLength(mode, (blocks + 1) * BLOCK_BYTES) <= budget) blocks++;
  return blocks * BLOCK_BYTES;
}

/** Splits `text` on line breaks and UTF-8 codepoint boundaries so every FiSH ciphertext fits `budget`. */
export function splitFishPlainChunks(mode: FishMode, text: string, budget: number): string[] {
  const room = Math.max(maxFishPlainBytes(mode, budget), BLOCK_BYTES);
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (const line of lines) {
    if (!line) {
      out.push('');
      continue;
    }
    let cur = '';
    let curBytes = 0;
    for (const ch of line) {
      const chBytes = utf8Encode.encode(ch).length;
      if (cur && curBytes + chBytes > room) {
        out.push(cur);
        cur = ch;
        curBytes = chBytes;
      } else {
        cur += ch;
        curBytes += chBytes;
      }
    }
    if (cur) out.push(cur);
  }
  return out.length ? out : [''];
}
