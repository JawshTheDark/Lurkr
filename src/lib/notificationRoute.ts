// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { jumpToMessage } from './jumpToMessage';
import { useBuffersStore } from '../stores/buffers';

export interface ParsedNotificationRoute {
  networkId: number | null;
  target: string;
  messageId: number | null;
}

/**
 * Build an in-app deep link route for an OS notification click, carrying the
 * database message id when present so click-to-jump scrolls directly to that line.
 */
export function buildNotificationPath(
  networkId: number | null,
  target: string,
  messageId?: number | string | null,
): string {
  const netSeg = networkId == null ? 'system' : String(networkId);
  const parsedId = messageId != null ? Number(messageId) : NaN;
  const qs = Number.isInteger(parsedId) && parsedId > 0 ? `?msg=${parsedId}` : '';
  return `/chat/${encodeURIComponent(netSeg)}/${encodeURIComponent(target)}${qs}`;
}

/**
 * Parse a `/chat/:networkId/:target(?msg=<id>)` route (from React Router or
 * Electron `lurker:navigate`).
 */
export function parseNotificationRoute(
  rawNetworkId: string | undefined,
  rawTarget: string | undefined,
  search: string = '',
): ParsedNotificationRoute | null {
  if (!rawNetworkId) return null;
  let networkId: number | null;
  if (rawNetworkId === 'system' || rawNetworkId === 'null') {
    networkId = null;
  } else {
    const n = Number(rawNetworkId);
    if (!Number.isInteger(n) || n <= 0) return null;
    networkId = n;
  }

  let target = '';
  if (rawTarget) {
    try {
      target = decodeURIComponent(rawTarget);
    } catch {
      target = rawTarget;
    }
  }
  if (!target) {
    target = networkId == null ? ':system:' : `:server:${networkId}`;
  }

  let messageId: number | null = null;
  if (search) {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const rawMsg = params.get('msg');
    if (rawMsg) {
      const m = Number(rawMsg);
      if (Number.isInteger(m) && m > 0) {
        messageId = m;
      }
    }
  }

  return { networkId, target, messageId };
}

let cancelDeferredJump: (() => void) | null = null;

export function cancelPendingNotificationJump(): void {
  cancelDeferredJump?.();
  cancelDeferredJump = null;
}

function runJumpNow(parsed: ParsedNotificationRoute): void {
  const { networkId, target, messageId } = parsed;
  const buffers = useBuffersStore.getState();

  if (target.startsWith(':server:') || target === ':system:') {
    buffers.activate(networkId, target);
    return;
  }

  if (messageId != null) {
    jumpToMessage({ networkId, target, messageId });
    return;
  }

  buffers.activate(networkId, target);
}

/**
 * Navigate to and highlight a notified buffer/message. If the initial socket
 * snapshot hasn't populated buffers yet (e.g. cold notification click), wait
 * for hydration before triggering `jumpToMessage`.
 */
export function executeNotificationJump(parsed: ParsedNotificationRoute): void {
  cancelPendingNotificationJump();
  const state = useBuffersStore.getState();
  const hasAnyBuffers = Object.keys(state.buffers).length > 0;

  if (hasAnyBuffers || state.hasBuffer(parsed.networkId, parsed.target)) {
    runJumpNow(parsed);
    return;
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  const unsub = useBuffersStore.subscribe((next) => {
    const targetBuf = next.findByTarget(parsed.networkId, parsed.target);
    const hasMessagesReady =
      parsed.messageId == null ||
      parsed.target.startsWith(':server:') ||
      parsed.target === ':system:' ||
      (targetBuf != null && targetBuf.messages.length > 0);
    if (hasMessagesReady && (targetBuf != null || Object.keys(next.buffers).length > 0)) {
      unsub();
      if (timer !== null) clearTimeout(timer);
      if (cancelDeferredJump === stop) cancelDeferredJump = null;
      runJumpNow(parsed);
    }
  });
  timer = setTimeout(() => {
    unsub();
    if (cancelDeferredJump === stop) cancelDeferredJump = null;
    runJumpNow(parsed);
  }, 8000);
  const stop = () => {
    unsub();
    if (timer !== null) clearTimeout(timer);
  };
  cancelDeferredJump = stop;
}
