// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MessageList } from '../components/MessageList';
import { isBufferNumber, parseBufferNumber } from '../shared/bufferNumbers';
import { getOption } from '../shared/settingsRegistry';
import { dispatchSlashCommand } from '../lib/commands/dispatch';
import { GO_USAGE, NUMBER_USAGE, parseGoCommand, parseNumberCommand } from '../lib/commands/number';
import {
  MARK_READ_INTERVAL_MS,
  flushMarkRead,
  markRead,
  resetMarkRead,
} from '../lib/markReadQueue';
import { setReaderPlace } from '../lib/readerPlace';
import { smartSortRows, matchSwitcherRows } from '../utils/switcherSort';
import { registerAllSessionResets } from '../stores/registerResets';
import { resetSession } from '../stores/sessionReset';
import { useBufferNumbersStore } from '../stores/bufferNumbers';
import { useBuffersStore } from '../stores/buffers';
import { useChannelNotifyStore } from '../stores/channelNotify';
import { useNetworksStore } from '../stores/networks';
import { useNicklistCollapseStore } from '../stores/nicklistCollapse';
import { usePinsStore } from '../stores/pins';
import { useScrollStateStore } from '../stores/scrollState';
import { useSettingsStore } from '../stores/settings';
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

describe('Upstream 2.10 parity: numbered buffers, bufferIds, switcher highlights, markReadQueue, open_at_unread', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let sent: Record<string, unknown>[];
  let acked: Record<string, unknown>[];

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    resetSession();
    resetMarkRead();
    sent = [];
    acked = [];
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
        1: { networkId: 1, channels: ['#general'], state: 'connected', nick: 'alice' },
      },
      activeKey: '1::#general',
    });
    registerSocketSenders(
      (payload) => {
        sent.push(payload);
        return true;
      },
      async (payload) => {
        acked.push(payload);
        if (payload.type === 'set-buffer-number') {
          const id = Number(payload.bufferId);
          const number = payload.number as number | null;
          const prev = useBufferNumbersStore.getState().numberOf(id);
          const next = useBufferNumbersStore
            .getState()
            .entries.filter((e) => e.bufferId !== id && (number == null || e.number !== number));
          const holder =
            number != null
              ? useBufferNumbersStore.getState().bufferIdFor(number)
              : null;
          if (number != null) next.push({ bufferId: id, number });
          useBufferNumbersStore.getState().apply(next);
          return {
            ok: true,
            data: {
              number,
              had: prev,
              takenFrom: holder !== id ? holder : null,
            },
          };
        }
        return { ok: true, data: {} };
      },
    );
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.useRealTimers();
  });

  it('parses buffer numbers and executes /number and /go (#1734, #1771)', async () => {
    expect(parseBufferNumber('007')).toBe(7);
    expect(parseBufferNumber('999999999')).toBe(999_999_999);
    expect(parseBufferNumber('1000000000')).toBeNull();
    expect(isBufferNumber(0)).toBe(true);
    expect(isBufferNumber(-1)).toBe(false);

    expect(parseNumberCommand('')).toEqual({ kind: 'clear' });
    expect(parseNumberCommand('LIST')).toEqual({ kind: 'list' });
    expect(parseNumberCommand('42')).toEqual({ kind: 'set', number: 42 });
    expect(parseNumberCommand('abc')).toEqual({ kind: 'error', message: NUMBER_USAGE });
    expect(parseGoCommand(' 12 ')).toBe(12);
    expect(GO_USAGE).toContain('/go');

    useBuffersStore.getState().ensure(1, '#general', 101);
    useBuffersStore.getState().ensure(1, '#dev', 102);

    await dispatchSlashCommand('/number 5', 1, '#general');
    await Promise.resolve();
    expect(useBufferNumbersStore.getState().numberOf(101)).toBe(5);

    await dispatchSlashCommand('/number 5', 1, '#dev');
    await Promise.resolve();
    expect(useBufferNumbersStore.getState().bufferIdFor(5)).toBe(102);
    expect(useBufferNumbersStore.getState().numberOf(101)).toBeNull();

    // Activate #general first, then `/go 5` switches back to #dev
    useBuffersStore.getState().activate(1, '#general');
    expect(useNetworksStore.getState().activeKey).toBe('1::#general');

    await dispatchSlashCommand('/go 5', 1, '#general');
    expect(useNetworksStore.getState().activeKey).toBe('1::#dev');

    await dispatchSlashCommand('/number list', 1, '#dev');
    const devBuf = useBuffersStore.getState().findByTarget(1, '#dev')!;
    expect(devBuf.messages.some((m) => String(m.text).includes('Libera/#dev'))).toBe(true);

    // Absorb & close cleanup
    useBufferNumbersStore.getState().absorbBuffer(102, 101);
    expect(useBufferNumbersStore.getState().numberOf(101)).toBe(5);
    useBufferNumbersStore.getState().closeBuffer(101);
    expect(useBufferNumbersStore.getState().entries).toHaveLength(0);
  });

  it('sorts Quick Switcher with highlights before recents (#1771)', () => {
    const rows = [
      { key: '1::#recent', label: '#recent', networkName: 'Libera', pinned: true, unread: 3, highlighted: 0, sortKey: '#recent' },
      { key: '1::#alpha', label: '#alpha', networkName: 'Libera', pinned: false, unread: 0, highlighted: 0, sortKey: '#alpha' },
      { key: '1::#ping', label: '#ping', networkName: 'OFTC', pinned: false, unread: 1, highlighted: 2, sortKey: '#ping' },
      { key: '1::#unread', label: '#unread', networkName: 'Libera', pinned: false, unread: 4, highlighted: 0, sortKey: '#unread' },
    ];
    const sorted = smartSortRows(rows, {
      recencyRank: (k) => (k === '1::#recent' ? 0 : Infinity),
    });
    expect(sorted.map((r) => r.key)).toEqual([
      '1::#ping',
      '1::#recent',
      '1::#unread',
      '1::#alpha',
    ]);

    const matched = matchSwitcherRows(sorted, 'oftc');
    expect(matched.byName).toHaveLength(0);
    expect(matched.byNetwork.map((r) => r.key)).toEqual(['1::#ping']);
  });

  it('keys pins, notify, and nicklistCollapse by bufferId (#1770) and protects readerPlace (#1714)', () => {
    useBuffersStore.getState().ensure(1, '#oldname', 55);
    usePinsStore.getState().applySnapshot([{ networkId: 1, pinnedIds: [55] }]);
    useChannelNotifyStore.getState().applySnapshot([
      { networkId: 1, channelNotifyBuffers: [{ bufferId: 55, target: '#oldname' }] },
    ]);
    useNicklistCollapseStore.getState().applySnapshot([
      { networkId: 1, collapsedNicklistIds: { 55: true } },
    ]);

    expect(usePinsStore.getState().isPinned(1, '#oldname')).toBe(true);
    expect(useChannelNotifyStore.getState().levelFor(1, '#oldname')).toBe('all');
    expect(useNicklistCollapseStore.getState().isCollapsed(1, '#oldname')).toBe(true);

    // Server updates by bufferId work seamlessly
    usePinsStore.getState().setNetworkIds(1, []);
    expect(usePinsStore.getState().isPinned(1, '#oldname')).toBe(false);

    // Empty around slice keeps existing rows intact
    const buf = useBuffersStore.getState().ensure(1, '#history', 77);
    buf.messages = [
      { id: 10, networkId: 1, target: '#history', type: 'message', nick: 'a', text: 'ten', time: '2026-12-27T00:00:00Z' },
    ];
    const tok = useBuffersStore.getState().loadAround(1, '#history', 5, { nearest: true });
    expect(sent.find((f) => f.mode === 'around')).toMatchObject({ nearest: true, anchorId: 5 });
    useBuffersStore.getState().applyAroundSlice(1, '#history', {
      events: [],
      hasMoreOlder: false,
      hasMoreNewer: false,
      token: tok,
      anchorMissing: true,
    });
    expect(useBuffersStore.getState().findByTarget(1, '#history')!.messages).toHaveLength(1);

    // ReaderPlace prevents live cap from dropping visible messages while scrolled back
    useBuffersStore.getState().ensure(1, '#reader', 78);
    useBuffersStore.getState().replaceBacklog(
      1,
      '#reader',
      Array.from({ length: 500 }, (_, i) => ({
        id: i + 1,
        networkId: 1,
        target: '#reader',
        type: 'message',
        nick: 'a',
        text: `m${i + 1}`,
        time: new Date(Date.now() + i * 1000).toISOString(),
      })),
      [],
      undefined,
      true,
      { reset: true },
    );
    const dropReader = setReaderPlace((k) => (k.toLowerCase() === '1::#reader' ? 2 : 'fine'));
    useBuffersStore.getState().pushLive({
      id: 501,
      networkId: 1,
      target: '#reader',
      type: 'message',
      nick: 'a',
      text: 'm501',
      time: new Date(Date.now() + 501_000).toISOString(),
    });
    useBuffersStore.getState().pushLive({
      id: 502,
      networkId: 1,
      target: '#reader',
      type: 'message',
      nick: 'a',
      text: 'm502',
      time: new Date(Date.now() + 502_000).toISOString(),
    });
    const kept = useBuffersStore.getState().findByTarget(1, '#reader')!.messages;
    // Row 1 dropped (< place=2), but row 2 is protected past MAX_PER_BUFFER (length = 501)
    expect(kept[0]!.id).toBe(2);
    expect(kept).toHaveLength(501);
    expect(kept[kept.length - 1]!.id).toBe(502);
    dropReader();
    useBuffersStore.getState().pruneToLiveCap(1, '#reader');
    expect(useBuffersStore.getState().findByTarget(1, '#reader')!.messages).toHaveLength(500);
  });

  it('coalesces mark-read requests via markReadQueue (#1776)', () => {
    markRead('1::#q', { bufferId: 99, networkId: 1, target: '#q', messageId: 10 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'mark-read', bufferId: 99, messageId: 10 });

    // Rapid updates within the interval coalesce to the newest messageId
    markRead('1::#q', { bufferId: 99, networkId: 1, target: '#q', messageId: 15 });
    markRead('1::#q', { bufferId: 99, networkId: 1, target: '#q', messageId: 25 });
    expect(sent).toHaveLength(1);

    vi.advanceTimersByTime(MARK_READ_INTERVAL_MS);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ type: 'mark-read', bufferId: 99, messageId: 25 });

    // flushMarkRead immediately flushes queued updates prior to timer
    markRead('1::#q', { bufferId: 99, networkId: 1, target: '#q', messageId: 40 });
    expect(sent).toHaveLength(2);
    flushMarkRead();
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatchObject({ type: 'mark-read', bufferId: 99, messageId: 40 });
  });

  it('auto-jumps to unread marker once when chat.open_at_unread is enabled (#1713)', () => {
    const def = getOption('chat.open_at_unread');
    expect(def?.default).toBe(false);

    useSettingsStore.setState((s) => ({
      ...s,
      loaded: true,
      values: { ...s.values, 'chat.open_at_unread': true },
    }));

    const buf = useBuffersStore.getState().ensure(1, '#unreadtest', 88);
    buf.lastReadId = 1;
    buf.dividerAfterId = 1;
    buf.messages = [
      { id: 1, networkId: 1, target: '#unreadtest', type: 'message', nick: 'a', text: 'read', time: '2026-12-27T00:00:01Z' },
      { id: 2, networkId: 1, target: '#unreadtest', type: 'message', nick: 'b', text: 'unread', time: '2026-12-27T00:00:02Z' },
    ];
    useBuffersStore.setState((s) => ({ buffers: { ...s.buffers } }));

    const beforeNonce = useScrollStateStore.getState().scrollToUnreadNonce;
    root = createRoot(container);
    act(() => {
      root!.render(
        <MessageList
          buffer={useBuffersStore.getState().findByTarget(1, '#unreadtest')!}
          onOpenReactionPicker={() => {}}
        />,
      );
    });

    expect(useScrollStateStore.getState().scrollToUnreadNonce).toBe(beforeNonce + 1);
    expect(useBuffersStore.getState().findByTarget(1, '#unreadtest')?.openedAtUnread).toBe(true);
  });
});
