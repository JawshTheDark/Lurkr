// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Blowfish } from '../lib/fish/blowfish';
import {
  decryptFish,
  encryptFish,
  fishBody,
  fishLineLength,
  maxFishPlainBytes,
  parseFishKey,
  splitFishPlainChunks,
} from '../lib/fish/codec';
import {
  dh1080Secret,
  formatDh1080,
  generateDh1080,
  parseDh1080,
  sha256Bytes,
} from '../lib/fish/dh1080';
import {
  prepareOutgoingLocalFish,
  prepareTopicForLocalFish,
} from '../lib/fish/outgoing';
import { withoutFishKey } from '../lib/commands/fish';
import { dispatchSlashCommand } from '../lib/commands/dispatch';
import { FishKeyModal } from '../components/FishKeyModal';
import { ScrollingTopic } from '../components/ScrollingTopic';
import { MessageList } from '../components/MessageList';
import { registerAllSessionResets } from '../stores/registerResets';
import { resetSession } from '../stores/sessionReset';
import { useBuffersStore } from '../stores/buffers';
import { useConfigStore } from '../stores/config';
import { useDesktopUiStore } from '../stores/desktopUi';
import { useFishTargetsStore } from '../stores/fishTargets';
import { useLocalFishKeysStore } from '../stores/localFishKeys';
import { useNetworksStore } from '../stores/networks';
import { registerSocketSenders } from '../services/socketBus';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = vi.fn();
}
if (typeof ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

registerAllSessionResets();

describe('FiSH Blowfish cipher, local keyring, commands, and UI', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let sent: Record<string, unknown>[];
  let acked: Record<string, unknown>[];

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    resetSession();
    useLocalFishKeysStore.getState().clearAll();
    useLocalFishKeysStore.getState().setAutoAnswerDh1080(false);
    useDesktopUiStore.getState().closeFishModal();
    useNetworksStore.setState({
      networks: [
        {
          id: 1,
          name: 'Libera',
          host: 'irc.libera.chat',
          port: 6697,
          nick: 'alice',
          tls: true,
        },
      ],
      states: {
        1: { networkId: 1, channels: ['#secret'], state: 'connected', nick: 'alice' },
      },
      activeKey: '1::#secret',
    });
    sent = [];
    acked = [];
    registerSocketSenders(
      (payload) => {
        sent.push(payload);
        return true;
      },
      async (payload) => {
        acked.push(payload);
        return { ok: true, data: {} };
      },
    );
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
  });

  it('matches known Blowfish ECB test vector and handles FiSH CBC/ECB roundtrips', () => {
    // Classic Schneier test vector: key "Who is John Galt?" -> block FEDCBA9876543210
    const key = new TextEncoder().encode('Who is John Galt?');
    const pt = new Uint8Array([0xfe, 0xdc, 0xba, 0x98, 0x76, 0x54, 0x32, 0x10]);
    const bf = new Blowfish(key);
    const ct = bf.ecb(pt, false);
    expect(Array.from(ct).map((b) => b.toString(16).padStart(2, '0')).join('')).toBe(
      'cc91732b8022f684',
    );
    expect(bf.ecb(ct, true)).toEqual(pt);

    // Key parsing
    expect(parseFishKey('mysecret')).toEqual({ ok: true, key: 'mysecret', mode: 'cbc' });
    expect(parseFishKey('ecb:oldpass')).toEqual({ ok: true, key: 'oldpass', mode: 'ecb' });
    expect(parseFishKey('CBC:newpass')).toEqual({ ok: true, key: 'newpass', mode: 'cbc' });
    expect(parseFishKey('has space').ok).toBe(false);
    expect(parseFishKey('').ok).toBe(false);
    expect(parseFishKey('x'.repeat(57)).ok).toBe(false);

    // CBC roundtrip (+OK *...) and UTF-8 / control sanitization
    const cbcWire = encryptFish('hunter2', 'cbc', 'Hello 🔐 café!');
    expect(cbcWire.startsWith('+OK *')).toBe(true);
    const cbcBody = fishBody(cbcWire)!;
    expect(decryptFish('hunter2', cbcBody)).toEqual({ text: 'Hello 🔐 café!', mode: 'cbc' });

    // ECB roundtrip (+OK 12-char blocks) and mcps prefix tolerance
    const ecbWire = encryptFish('hunter2', 'ecb', 'classic FiSH');
    expect(ecbWire.startsWith('+OK ')).toBe(true);
    expect(ecbWire.startsWith('+OK *')).toBe(false);
    const mcpsAlias = `mcps ${fishBody(ecbWire)!}`;
    expect(decryptFish('hunter2', fishBody(mcpsAlias)!)).toEqual({
      text: 'classic FiSH',
      mode: 'ecb',
    });

    // Rejects malformed / truncated payloads cleanly
    expect(decryptFish('hunter2', '*notbase64!!')).toBeNull();
    expect(decryptFish('hunter2', 'short')).toBeNull();

    // Chunk splitter keeps every ciphertext within IRC line budget
    const chunks = splitFishPlainChunks('cbc', '😀'.repeat(60), 180);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      const byteCount = new TextEncoder().encode(c).length;
      expect(fishLineLength('cbc', byteCount)).toBeLessThanOrEqual(180);
    }
    expect(maxFishPlainBytes('cbc', 200)).toBeGreaterThan(0);
  });

  it('computes SHA-256 and completes DH1080 key exchange for local keys', () => {
    // NIST SHA-256("abc")
    const digest = sha256Bytes(new TextEncoder().encode('abc'));
    const hex = Array.from(digest)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(hex).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

    const alice = generateDh1080();
    const bob = generateDh1080();
    const initWire = formatDh1080('init', alice.publicKey, true);
    const parsedInit = parseDh1080(initWire);
    expect(parsedInit?.kind).toBe('init');
    expect(parsedInit?.cbc).toBe(true);

    const bobShared = dh1080Secret(bob.secret, parsedInit!.publicKey);
    const finishWire = formatDh1080('finish', bob.publicKey, true);
    const parsedFinish = parseDh1080(finishWire);
    const aliceShared = dh1080Secret(alice.secret, parsedFinish!.publicKey);

    expect(bobShared).toBeTruthy();
    expect(aliceShared).toBe(bobShared);

    // End-to-end store handshake between Alice's store and standalone Bob peer
    const initPayload = useLocalFishKeysStore.getState().beginLocalKeyx(1, 'bob');
    const parsedForBob = parseDh1080(initPayload)!;
    const bobSecret = dh1080Secret(bob.secret, parsedForBob.publicKey)!;
    const finishNotice = formatDh1080('finish', bob.publicKey, true);

    const aliceRes = useLocalFishKeysStore.getState().handleLocalKeyx(1, 'bob', finishNotice);
    expect(aliceRes).toEqual({ kind: 'keyed', mode: 'cbc', replaced: false });

    const cipher = useLocalFishKeysStore.getState().encryptText(1, 'Bob', 'top secret');
    expect(cipher?.encrypted).toBe(true);
    expect(decryptFish(bobSecret, fishBody(cipher!.text)!)?.text).toBe('top secret');
  });

  it('never double-encrypts when the server holds a FiSH key and handles +p / topics', () => {
    const localStore = useLocalFishKeysStore.getState();
    localStore.setKey(1, '#secret', 'cbc:localpass');

    // Server does NOT have key -> local Blowfish encrypts + handles +p escape & topic
    const out = prepareOutgoingLocalFish(1, '#secret', 'hello world');
    expect(out).toHaveLength(1);
    expect(out![0]!.encrypted).toBe(true);
    expect(out![0]!.text.startsWith('+OK *')).toBe(true);
    expect(localStore.decryptText(1, '#secret', out![0]!.text)?.text).toBe('hello world');

    const plainOut = prepareOutgoingLocalFish(1, '#secret', '+p hello in clear');
    expect(plainOut).toEqual([{ text: 'hello in clear', encrypted: false }]);

    const topicOut = prepareTopicForLocalFish(1, '#secret', 'Hidden Topic');
    expect(topicOut.encrypted).toBe(true);
    expect(localStore.decryptText(1, '#secret', topicOut.topic)?.text).toBe('Hidden Topic');

    // Now simulate server holding FiSH key -> client MUST defer to server
    useFishTargetsStore.getState().applyChange(1, ['#secret']);
    expect(prepareOutgoingLocalFish(1, '#secret', 'hello world')).toBeNull();
    expect(prepareTopicForLocalFish(1, '#secret', 'Hidden Topic')).toEqual({
      topic: 'Hidden Topic',
      encrypted: false,
    });

    // Target rename preserves local key
    expect(localStore.renameTarget(1, '#secret', '#renamed')).toBe(true);
    expect(localStore.hasKey(1, '#renamed')).toBe(true);
    expect(localStore.hasKey(1, '#secret')).toBe(false);
  });

  it('scrubs keys from history and dispatches /blowfish, /setkey, /me, /topic', async () => {
    expect(withoutFishKey('/setkey #room hunter2')).toBe('/setkey #room ');
    expect(withoutFishKey('/setkey hunter2')).toBe('/setkey ');
    expect(withoutFishKey('/blowfish set #room hunter2')).toBe('/blowfish set #room ');
    expect(withoutFishKey('/fish local ecb:secret')).toBe('/fish local ');
    expect(withoutFishKey('/say hello')).toBe('/say hello');

    useBuffersStore.getState().ensure(1, '#secret', 100);
    useConfigStore.setState((s) => ({
      ...s,
      features: { ...s.features, markup: true },
    }));

    // `/blowfish` with no args opens GUI modal
    await dispatchSlashCommand('/blowfish', 1, '#secret');
    expect(useDesktopUiStore.getState().fishModalTarget).toEqual({
      networkId: 1,
      target: '#secret',
    });

    // `/blowfish local` sets local key, then `/me` and `/topic` encrypt without markup flag
    await dispatchSlashCommand('/blowfish local #secret ecb:chankey', 1, '#secret');
    expect(useLocalFishKeysStore.getState().getKey(1, '#secret')?.mode).toBe('ecb');

    await dispatchSlashCommand('/me waves', 1, '#secret');
    expect(acked).toHaveLength(1);
    expect(acked[0]!.type).toBe('action');
    expect(String(acked[0]!.text).startsWith('+OK ')).toBe(true);
    expect(acked[0]!).not.toHaveProperty('markup');
    expect(
      useLocalFishKeysStore.getState().decryptText(1, '#secret', String(acked[0]!.text))?.text,
    ).toBe('waves');

    await dispatchSlashCommand('/topic Secret Agenda', 1, '#secret');
    const topicRaw = sent.find((f) => f.type === 'raw');
    expect(topicRaw).toBeTruthy();
    const wireTopic = String(topicRaw!.line).replace(/^TOPIC #secret :/, '');
    expect(wireTopic.startsWith('+OK ')).toBe(true);
    expect(useLocalFishKeysStore.getState().decryptText(1, '#secret', wireTopic)?.text).toBe(
      'Secret Agenda',
    );

    // `/blowfish show` prints local key locally without hitting server
    sent.length = 0;
    await dispatchSlashCommand('/blowfish show #secret', 1, '#secret');
    const buf = useBuffersStore.getState().findByTarget(1, '#secret')!;
    expect(buf.messages.some((m) => String(m.text).includes('ecb:chankey'))).toBe(true);
    expect(sent).toHaveLength(0);

    // `/blowfish del` removes local key cleanly
    await dispatchSlashCommand('/blowfish del #secret', 1, '#secret');
    expect(useLocalFishKeysStore.getState().hasKey(1, '#secret')).toBe(false);
  });

  it('renders FishKeyModal, decrypts ScrollingTopic, and decrypts MessageList rows locally', () => {
    useLocalFishKeysStore.getState().setKey(1, '#room', 'cbc:uipass');
    const topicCipher = encryptFish('cbc:uipass'.slice(4), 'cbc', 'Decrypted Header Topic');
    const msgCipher = encryptFish('uipass', 'cbc', 'Decrypted chat message');

    const buf = useBuffersStore.getState().ensure(1, '#room', 42);
    buf.messages = [
      {
        id: 1,
        networkId: 1,
        target: '#room',
        type: 'message',
        nick: 'bob',
        text: msgCipher,
        time: new Date().toISOString(),
      },
    ];
    useDesktopUiStore.getState().openFishModal(1, '#room');

    root = createRoot(container);
    act(() => {
      root!.render(
        <div>
          <ScrollingTopic topic={topicCipher} networkId={1} target="#room" />
          <MessageList buffer={buf} onOpenReactionPicker={() => {}} />
          <FishKeyModal />
        </div>,
      );
    });

    expect(container.querySelector('[data-testid="channel-topic"]')?.textContent).toContain(
      'Decrypted Header Topic',
    );
    expect(container.textContent).toContain('Decrypted chat message');
    expect(container.querySelector('[aria-label="Encrypted with FiSH"]')).toBeTruthy();

    // Modal renders Local CBC pill and lets user reveal local key
    expect(document.body.textContent).toContain('Blowfish Encryption');
    expect(document.body.textContent).toContain('Local CBC');
    const showBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Show Local Key'),
    );
    expect(showBtn).toBeTruthy();
    act(() => {
      showBtn!.click();
    });
    expect(document.body.textContent).toContain('cbc:uipass');
  });
});
