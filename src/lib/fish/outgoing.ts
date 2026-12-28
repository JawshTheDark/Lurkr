// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { socketSend, socketSendWithAck, type AckResult } from '../../services/socketBus';
import { useBuffersStore } from '../../stores/buffers';
import { useFishTargetsStore } from '../../stores/fishTargets';
import { useLocalFishKeysStore } from '../../stores/localFishKeys';
import { useNetworksStore } from '../../stores/networks';
import { textBudgetFor } from '../../utils/messageSplit';
import { encryptFish, fishBody, splitFishPlainChunks } from './codec';

export interface OutgoingFishLine {
  text: string;
  encrypted: boolean;
}

export function pushFishInfo(
  networkId: number | null | undefined,
  target: string,
  text: string,
): void {
  if (networkId == null || !target) return;
  useBuffersStore.getState().pushLive({
    networkId,
    target,
    type: 'motd',
    text,
    time: new Date().toISOString(),
  });
}

/**
 * If a local-only Blowfish key applies to `(networkId, target)` (and the server
 * does NOT already hold a FiSH key for it), transforms `text` into outgoing wire
 * lines (handling `+p ` plaintext escapes and byte-budget chunking). Returns
 * `null` when server-managed FiSH or plaintext sending should proceed as usual.
 */
export function prepareOutgoingLocalFish(
  networkId: number | null | undefined,
  target: string,
  text: string,
  opts?: { action?: boolean },
): OutgoingFishLine[] | null {
  if (networkId == null || !target) return null;
  if (useFishTargetsStore.getState().hasKey(networkId, target)) return null;
  const entry = useLocalFishKeysStore.getState().getKey(networkId, target);
  if (!entry) return null;

  const net = useNetworksStore.getState().networks.find((n) => n.id === networkId);
  const netState = useNetworksStore.getState().states[networkId];
  const budget = textBudgetFor(
    { nick: netState?.nick || net?.nick, userhostBytes: null },
    target,
    opts?.action ?? false,
  );

  const out: OutgoingFishLine[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.startsWith('+p ')) {
      out.push({ text: rawLine.slice(3), encrypted: false });
      continue;
    }
    if (rawLine === '') {
      out.push({ text: '', encrypted: false });
      continue;
    }
    const existingBody = fishBody(rawLine);
    if (existingBody) {
      out.push({ text: rawLine, encrypted: true });
      continue;
    }
    const chunks = splitFishPlainChunks(entry.mode, rawLine, budget);
    for (const chunk of chunks) {
      out.push({
        text: encryptFish(entry.key, entry.mode, chunk),
        encrypted: true,
      });
    }
  }
  return out;
}

/**
 * Encrypts a channel topic locally when only a client-side Blowfish key is set
 * (never double-encrypting if the server holds a FiSH key).
 */
export function prepareTopicForLocalFish(
  networkId: number | null | undefined,
  target: string,
  topicText: string,
): { topic: string; encrypted: boolean } {
  if (networkId == null || !target || !topicText) {
    return { topic: topicText, encrypted: false };
  }
  if (useFishTargetsStore.getState().hasKey(networkId, target)) {
    return { topic: topicText, encrypted: false };
  }
  const entry = useLocalFishKeysStore.getState().getKey(networkId, target);
  if (!entry) return { topic: topicText, encrypted: false };
  if (topicText.startsWith('+p ')) {
    return { topic: topicText.slice(3), encrypted: false };
  }
  if (fishBody(topicText)) {
    return { topic: topicText, encrypted: true };
  }
  return {
    topic: encryptFish(entry.key, entry.mode, topicText),
    encrypted: true,
  };
}

/** Initiates a client-side DH1080 exchange over IRC NOTICE with `nick`. */
export function sendLocalDhKeyx(
  networkId: number,
  nick: string,
  issuingTarget?: string,
): boolean {
  const trimmedNick = nick.trim();
  if (!trimmedNick) return false;
  const payload = useLocalFishKeysStore.getState().beginLocalKeyx(networkId, trimmedNick);
  const sent = socketSend({
    type: 'notice',
    networkId,
    target: trimmedNick,
    text: payload,
  });
  const reportTarget = issuingTarget || trimmedNick;
  if (sent) {
    pushFishInfo(
      networkId,
      reportTarget,
      `Sent local DH1080 (CBC) key exchange request to ${trimmedNick}. Once they respond with DH1080_FINISH, messages will be encrypted locally on this device.`,
    );
  } else {
    pushFishInfo(networkId, reportTarget, '/blowfish keyx: not connected to the Lurker server.');
  }
  return sent;
}

export async function sendWithLocalFishFallback(opts: {
  type: 'send' | 'action' | 'notice';
  networkId: number;
  target: string;
  text: string;
  buildPlainPayload: (lineText: string) => Record<string, unknown>;
  replyTo?: number | null;
}): Promise<AckResult> {
  const localLines = prepareOutgoingLocalFish(opts.networkId, opts.target, opts.text, {
    action: opts.type === 'action',
  });
  const replyPatch =
    typeof opts.replyTo === 'number' && Number.isInteger(opts.replyTo)
      ? { replyTo: opts.replyTo }
      : {};

  if (!localLines) {
    return socketSendWithAck({
      type: opts.type,
      networkId: opts.networkId,
      target: opts.target,
      ...opts.buildPlainPayload(opts.text),
      ...replyPatch,
    });
  }

  let lastAck: AckResult = { ok: true };
  for (let i = 0; i < localLines.length; i++) {
    const line = localLines[i]!;
    const body = line.encrypted ? { text: line.text } : opts.buildPlainPayload(line.text);
    lastAck = await socketSendWithAck({
      type: opts.type,
      networkId: opts.networkId,
      target: opts.target,
      ...body,
      ...(i === 0 ? replyPatch : {}),
    });
    if (!lastAck.ok) return lastAck;
  }
  return lastAck;
}

