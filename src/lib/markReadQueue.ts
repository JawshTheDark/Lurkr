// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// The `mark-read` frames of the buffer being read, at most one a second (#1721).
// One per live line could trip the server's inbound burst limit; the server only
// moves the pointer forward, so intermediate ids are covered by the newest.

import { socketSend } from '../services/socketBus';

export interface MarkReadFrame {
  bufferId?: number;
  networkId: number | string | null;
  target: string;
  messageId: number;
}

export const MARK_READ_INTERVAL_MS = 1000;

let lastKey: string | null = null;
let lastSentAt = 0;
const held = new Map<string, MarkReadFrame>();
let timer: ReturnType<typeof setTimeout> | null = null;

function send(key: string, frame: MarkReadFrame): boolean {
  if (!socketSend({ type: 'mark-read', ...frame })) return false;
  lastKey = key;
  lastSentAt = Date.now();
  return true;
}

/**
 * The first frame for a buffer goes at once; subsequent updates inside the
 * interval wait, with the newest messageId replacing any earlier held one.
 */
export function markRead(key: string, frame: MarkReadFrame): void {
  if (held.size > (held.has(key) ? 1 : 0)) flushMarkRead();
  const waiting = held.get(key);
  if (!waiting || frame.messageId > waiting.messageId) held.set(key, frame);
  const since = Date.now() - lastSentAt;
  if (lastKey !== key || since < 0 || since >= MARK_READ_INTERVAL_MS) {
    flushMarkRead();
  } else if (!timer) {
    timer = setTimeout(flushMarkRead, MARK_READ_INTERVAL_MS - since);
  }
}

/**
 * Sends held `mark-read` updates immediately (on leaving a buffer, page
 * unload, or socket reconnect). Any frame that still cannot send remains held.
 */
export function flushMarkRead(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  for (const [key, frame] of Array.from(held.entries())) {
    if (send(key, frame)) held.delete(key);
  }
}

/** Drops held state when a session ends. */
export function resetMarkRead(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  held.clear();
  lastKey = null;
  lastSentAt = 0;
}
