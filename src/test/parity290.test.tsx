// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MessageList } from '../components/MessageList';
import { BufferList } from '../components/BufferList';
import { DeleteMessageModal } from '../components/DeleteMessageModal';
import { MergeBuffersModal } from '../components/MergeBuffersModal';
import { CategoryNameModal } from '../components/CategoryNameModal';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { UploadsModal } from '../components/UploadsModal';
import { LinkedText } from '../components/LinkedText';
import { registerAllSessionResets } from '../stores/registerResets';
import { resetSession } from '../stores/sessionReset';
import { useAuthStore } from '../stores/auth';
import { useBuffersStore } from '../stores/buffers';
import { useCategoriesStore } from '../stores/categories';
import { useConfigStore } from '../stores/config';
import { useDataExportStore } from '../stores/dataExport';
import { useFishTargetsStore } from '../stores/fishTargets';
import { useIgnoresStore } from '../stores/ignores';
import { useMergeBuffersStore } from '../stores/mergeBuffers';
import { useNetworksStore } from '../stores/networks';
import { useRedactionsStore } from '../stores/redactions';
import { useRelayBotsStore } from '../stores/relayBots';
import { useSettingsStore } from '../stores/settings';
import { useUploadsStore } from '../stores/uploads';
import { dispatchSlashCommand } from '../lib/commands/dispatch';
import { withoutFishKey } from '../lib/commands/fish';
import { parseThemeImport } from '../lib/themeGallery';
import { formatShortcut } from '../utils/formatShortcut';
import { MONOSPACE_RUN_FONT } from '../utils/nickColor';
import { cycleActiveBuffer } from '../utils/cycleBuffers';
import { registerSocketSenders } from '../services/socketBus';
import { connectSocket, resetSocket } from '../services/socket';
import { useTheme } from '../hooks/useTheme';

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

describe('Lurkr 2.9+ upstream feature parity suite', () => {
  const originalFetch = globalThis.fetch;
  const originalWs = globalThis.WebSocket;
  let container: HTMLDivElement;
  let root: Root | null = null;
  let sent: Record<string, unknown>[];
  let acked: Record<string, unknown>[];

  beforeEach(() => {
    resetSocket();
    resetSession();
    container = document.createElement('div');
    document.body.appendChild(container);
    sent = [];
    acked = [];
    registerSocketSenders(
      (payload) => {
        sent.push(payload);
        return true;
      },
      async (payload) => {
        acked.push(payload);
        return { ok: true };
      },
    );
    useAuthStore.setState({
      user: { id: 1, username: 'jawsh', role: 'admin' },
      checked: true,
      error: null,
    });
    useConfigStore.setState({
      checked: true,
      edition: 'standalone',
      features: { linkPreviews: false, bouncer: true, dcc: false, markup: false },
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    container.remove();
    resetSocket();
    resetSession();
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWs;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('scrubs /setkey secret via withoutFishKey and renders FiSH / private badges in MessageList', () => {
    expect(withoutFishKey('/setkey #secret top-secret-passphrase')).toBe('/setkey #secret ');
    expect(withoutFishKey('/msg alice hello')).toBe('/msg alice hello');

    useNetworksStore.getState().applySnapshot([
      {
        networkId: 1,
        nick: 'Jawsh',
        state: 'connected',
        channels: ['#sec'],
        canReply: true,
        canAddReaction: true,
      },
    ]);
    useBuffersStore.getState().ensure(1, '#sec', 10);
    useBuffersStore.getState().replaceBacklog(
      1,
      '#sec',
      [
        {
          id: 101,
          networkId: 1,
          target: '#sec',
          type: 'message',
          nick: 'alice',
          text: 'encrypted msg',
          time: '2026-12-01T10:00:00Z',
          fish: true,
        },
        {
          id: 102,
          networkId: 1,
          target: '#sec',
          type: 'message',
          nick: 'bob',
          text: 'plain notice',
          time: '2026-12-01T10:01:00Z',
          fishPlain: true,
        },
        {
          id: 103,
          networkId: 1,
          target: '#sec',
          type: 'message',
          nick: 'carol',
          text: 'corrupt frame',
          time: '2026-12-01T10:02:00Z',
          fishFailed: true,
        },
        {
          id: 104,
          networkId: 1,
          target: '#sec',
          type: 'message',
          nick: 'NickServ',
          text: 'only you see this',
          time: '2026-12-01T10:03:00Z',
          private: true,
        },
      ],
      undefined,
      { unread: 0, highlighted: 0, lastReadId: 104 },
      true,
    );
    const buf = useBuffersStore.getState().findByTarget(1, '#sec')!;
    root = createRoot(container);
    act(() => {
      root!.render(React.createElement(MessageList, { buffer: buf, onOpenReactionPicker: () => {} }));
    });

    expect(container.querySelector('[aria-label="Encrypted with FiSH"]')).toBeTruthy();
    expect(container.textContent).toContain('(not encrypted)');
    expect(container.textContent).toContain('(could not decrypt)');
    expect(container.textContent).toContain('(only visible to you)');
    // Row 104 is `private`, so only 3 non-private rows get Reply/React buttons
    expect(container.querySelectorAll('button[title="Reply"]').length).toBe(3);
    expect(container.querySelectorAll('button[title="Add reaction"]').length).toBe(3);
  });

  it('supports /category commands, sidebar custom categories, fold, hide_muted, and channelHighlights bell', async () => {
    useNetworksStore.setState({
      networks: [
        { id: 1, name: 'Libera', host: 'irc.libera.chat', port: 6697, nick: 'Jawsh', tls: true },
      ],
    });
    useNetworksStore.getState().applySnapshot([
      { networkId: 1, nick: 'Jawsh', state: 'connected', channels: ['#dev', '#muted', '#active'] },
    ]);
    useBuffersStore.getState().ensure(1, '#dev', 201);
    useBuffersStore.getState().ensure(1, '#muted', 202);
    useBuffersStore.getState().ensure(1, '#active', 203);
    useBuffersStore.getState().setJoined(1, '#dev', true);
    useBuffersStore.getState().setJoined(1, '#muted', true);
    useBuffersStore.getState().setJoined(1, '#active', true);
    useBuffersStore.getState().activate(1, '#active');

    // Mute #muted and add a highlight in #dev
    useIgnoresStore.setState({
      global: [],
      byNetwork: {
        1: [
          {
            id: 77,
            networkId: 1,
            pattern: '*',
            target: '#muted',
            levels: ['NOUNREAD'],
            createdAt: '2026-12-01T00:00:00Z',
          },
        ],
      },
    } as any);
    useBuffersStore.getState().ensure(1, ':server:1', 200);
    useBuffersStore.setState((s) => ({
      buffers: {
        ...s.buffers,
        '1:::server:1': { ...s.buffers['1:::server:1'], unread: 18 },
        '1::#dev': { ...s.buffers['1::#dev'], unread: 2, highlighted: 1 },
        '1::#active': { ...s.buffers['1::#active'], unread: 1 },
      },
    }));

    // /category add & move commands
    await dispatchSlashCommand('/category add Projects', 1, '#dev');
    expect(sent).toContainEqual({ type: 'create-category', name: 'Projects' });

    useCategoriesStore.getState().apply([
      {
        id: 5,
        name: 'Projects',
        collapsed: false,
        buffers: [{ networkId: 1, target: '#dev', bufferId: 201 }],
      },
    ]);
    await dispatchSlashCommand('/category rename Projects Work', 1, '#dev');
    expect(sent).toContainEqual({ type: 'rename-category', id: 5, name: 'Work' });
    await dispatchSlashCommand('/category unmove #dev', 1, '#dev');
    expect(sent).toContainEqual({
      type: 'set-buffer-category',
      networkId: 1,
      target: '#dev',
      bufferId: 201,
      categoryId: null,
    });

    // Fold network 1 & hide muted channels
    useNetworksStore.getState().setCollapsed(1, true);
    useNetworksStore.getState().setHideMuted(1, true);
    expect(sent).toContainEqual({ type: 'set-network-collapsed', networkId: 1, collapsed: true });
    expect(sent).toContainEqual({ type: 'set-network-hide-muted', networkId: 1, hideMuted: true });

    useFishTargetsStore.getState().applySnapshot([{ networkId: 1, fishTargets: ['#dev'] }]);

    root = createRoot(container);
    act(() => {
      root!.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            React.Fragment,
            null,
            React.createElement(BufferList, {
              onOpenNetworkModal: () => {},
              onOpenJoinChannel: () => {},
              onOpenChannelList: () => {},
              onOpenSearch: () => {},
              onOpenUploads: () => {},
              onOpenHighlights: () => {},
              onOpenBookmarks: () => {},
            }),
            React.createElement(CategoryNameModal),
          ),
        ),
      );
    });

    // Category header rendered and `#dev` moved into Projects (no duplicate row under network)
    expect(container.textContent).toContain('Projects');
    const devMatches = container.textContent?.match(/#dev/g) ?? [];
    expect(devMatches.length).toBe(1);
    // Activity bell reflects channelHighlights (1)
    const bellBtn = container.querySelector('[data-testid="activity-bell-btn"]') as HTMLButtonElement;
    expect(bellBtn.title).toContain('1 highlight');
    // `#muted` hidden under folded + hide_muted, `#active` stays visible when folded, `:server:1` never leaks as a child row
    expect(container.textContent).not.toContain('#muted');
    expect(container.textContent).toContain('#active');
    expect(container.textContent).not.toContain(':server:1');
    const serverBadge = container.querySelector('button[title="Open Libera server buffer"]') as HTMLButtonElement;
    expect(serverBadge?.textContent).toBe('18');

    // cycleActiveBuffer steps through visible rows only (#dev in category, :server:1, #active; skips #muted)
    useBuffersStore.getState().activate(1, '#dev');
    cycleActiveBuffer(1);
    expect(useNetworksStore.getState().activeKey).toBe('1:::server:1');
    cycleActiveBuffer(1);
    expect(useNetworksStore.getState().activeKey).toBe('1::#active');
  });

  it('dispatches /merge & /export, submits MergeBuffersModal, and updates dataExport.logJob', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/buffers/merge') && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/exports/logs') && init?.method === 'POST') {
        useDataExportStore.getState().applyLogs({
          id: 99,
          status: 'done',
          total: 10,
          processed: 10,
          byteSize: 2048,
          scopeLabel: '#general',
        });
        return new Response(
          JSON.stringify({
            alreadyRunning: false,
            job: {
              id: 99,
              status: 'done',
              total: 10,
              processed: 10,
              byteSize: 2048,
              scopeLabel: '#general',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    useNetworksStore.setState({
      networks: [{ id: 1, name: 'Net', host: 'irc.test', port: 6697, nick: 'Jawsh', tls: true }],
    });
    useBuffersStore.getState().ensure(1, '#general', 51);
    useBuffersStore.getState().ensure(1, '#oldchan', 52);

    // /merge opens MergeBuffersModal seeded with current buffer & typed source
    await dispatchSlashCommand('/merge #oldchan', 1, '#general');
    expect(useMergeBuffersStore.getState().prompt).toMatchObject({
      open: true,
      networkId: 1,
      intoId: 51,
      fromName: '#oldchan',
    });

    root = createRoot(container);
    act(() => {
      root!.render(React.createElement(MergeBuffersModal));
    });
    expect(container.textContent).toContain('Everything in #oldchan moves into #general');
    const mergeBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Merge',
    ) as HTMLButtonElement;
    await act(async () => {
      mergeBtn.click();
    });
    const mergeCall = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/api/buffers/merge'));
    expect(mergeCall).toBeTruthy();
    expect(JSON.parse(String(mergeCall![1]!.body))).toEqual({ intoBufferId: 51, fromBufferId: 52 });

    // /export buffer triggers POST /api/exports/logs
    await dispatchSlashCommand('/export', 1, '#general');
    const exportCall = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/api/exports/logs'));
    expect(exportCall).toBeTruthy();
    expect(JSON.parse(String(exportCall![1]!.body))).toEqual({ scope: 'buffer', bufferId: 51 });
    expect(useDataExportStore.getState().logJob?.id).toBe(99);
  });

  it('handles typed markup commands (/format, /plain, /shrug), shortcuts, and monospace runs', async () => {
    useNetworksStore.getState().applySnapshot([
      { networkId: 1, nick: 'Jawsh', state: 'connected', channels: ['#dev'] },
    ]);
    useBuffersStore.getState().ensure(1, '#dev', 61);

    await dispatchSlashCommand('/f `code()` **bold**', 1, '#dev');
    await dispatchSlashCommand('/plain _literal_', 1, '#dev');
    await dispatchSlashCommand('/shrug oh well', 1, '#dev');

    expect(acked[0]).toEqual({
      type: 'send',
      networkId: 1,
      target: '#dev',
      text: '\x11code()\x11 \x02bold\x02',
    });
    expect(acked[1]).toEqual({ type: 'send', networkId: 1, target: '#dev', text: '_literal_' });
    expect(acked[2]).toEqual({
      type: 'send',
      networkId: 1,
      target: '#dev',
      text: 'oh well ¯\\_(ツ)_/¯',
    });

    expect(formatShortcut({ key: 'e', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, false)).toBe(
      'monospace',
    );
    expect(formatShortcut({ key: 'x', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }, false)).toBe(
      'strike',
    );

    root = createRoot(container);
    act(() => {
      root!.render(React.createElement(LinkedText, { text: 'inline \x11mono_fn()\x11 text', networkId: 1 }));
    });
    const monoEl = Array.from(container.querySelectorAll('span')).find((s) =>
      s.textContent?.includes('mono_fn()'),
    ) as HTMLElement;
    expect(monoEl.style.fontFamily).toBe(MONOSPACE_RUN_FONT);
  });

  it('renders redaction reason/reveal chevron, RELAYMSG + relayed /me, mode words, and +l consolidation', () => {
    useNetworksStore.getState().applySnapshot([
      { networkId: 1, nick: 'Jawsh', state: 'connected', channels: ['#room'], canRedact: true },
    ]);
    useRelayBotsStore.getState().applyUpdate(1, 'Bridge', true, '[{source}] <{nick}> {message}');

    useBuffersStore.getState().ensure(1, '#room', 71);
    useBuffersStore.getState().replaceBacklog(
      1,
      '#room',
      [
        {
          id: 1,
          networkId: 1,
          target: '#room',
          type: 'message',
          nick: 'Jawsh',
          self: true,
          text: 'secret retracted words',
          time: '2026-12-01T12:00:00Z',
          redaction: { by: 'alice', reason: 'off-topic', time: '2026-12-01T12:00:10Z', text: 'secret retracted words' },
        },
        {
          id: 2,
          networkId: 1,
          target: '#room',
          type: 'action',
          nick: 'RelayBot',
          text: 'waves enthusiastically',
          relay: { nick: 'alice', source: 'Matrix', bot: 'RelayBot' },
          time: '2026-12-01T12:01:00Z',
        },
        {
          id: 3,
          networkId: 1,
          target: '#room',
          type: 'join',
          nick: 'bob',
          time: '2026-12-01T12:02:00Z',
        },
        {
          id: 4,
          networkId: 1,
          target: '#room',
          type: 'mode',
          nick: 'ChanServ',
          text: '+l 100',
          modes: [{ mode: '+l', param: '100', kind: 'chan' }],
          time: '2026-12-01T12:02:05Z',
        },
        {
          id: 5,
          networkId: 1,
          target: '#room',
          type: 'message',
          nick: 'carol',
          text: 'breaker message',
          time: '2026-12-01T12:03:00Z',
        },
        {
          id: 6,
          networkId: 1,
          target: '#room',
          type: 'mode',
          nick: 'alice',
          text: '+v dave',
          modes: [{ mode: '+v', param: 'dave', kind: 'prefix' }],
          time: '2026-12-01T12:04:00Z',
        },
      ],
      undefined,
      { unread: 0, highlighted: 0, lastReadId: 6 },
      true,
    );

    const buf = useBuffersStore.getState().findByTarget(1, '#room')!;
    root = createRoot(container);
    act(() => {
      root!.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(MessageList, { buffer: buf, onOpenReactionPicker: () => {} }),
          React.createElement(DeleteMessageModal),
        ),
      );
    });

    // Redaction placeholder + reveal toggle
    expect(container.textContent).toContain('message deleted by alice: off-topic');
    expect(container.textContent).not.toContain('secret retracted words');
    const revealBtn = container.querySelector('button[aria-label="What it said"]') as HTMLButtonElement;
    act(() => {
      revealBtn.click();
    });
    expect(useRedactionsStore.getState().isRevealed(1)).toBe(true);
    expect(container.textContent).toContain('secret retracted words');

    // RELAYMSG relayed /me attribution
    expect(container.textContent).toContain('* alice');
    expect(container.textContent).toContain('[Matrix]');
    expect(container.textContent).toContain('waves enthusiastically');

    // Consolidation of join + +l into one summary row and chevron expansion
    expect(container.textContent).toContain('bob joined; user limit set to 100');
    const consToggle = container.querySelector('button[aria-label="Each event"]') as HTMLButtonElement;
    expect(consToggle).toBeTruthy();
    act(() => {
      consToggle.click();
    });
    expect(container.textContent).toContain('bob joined #room');

    // Single mode narration (`gave voice to dave (+v)`)
    expect(container.textContent).toContain('gave voice to dave (+v)');
  });

  it('imports upstream settings themes, decouples look.font.base from --monospace-run, shows ConnectionBanner, and bulk-deletes Uploads', async () => {
    // 1. Theme import from upstream `.lurker-theme.json` `settings` format + font decoupling
    const parsed = parseThemeImport(
      JSON.stringify({
        name: 'Upstream Port',
        settings: {
          'look.color.bg': '#101418',
          'look.font.base': 'sans-serif',
        },
      }),
    );
    expect(parsed.values['look.font.base']).toBe('sans-serif');

    useSettingsStore.setState({
      values: { 'look.font.base': 'sans-serif', 'look.color.bg': '#101418' },
    });
    const ThemeHarness = () => {
      useTheme();
      return null;
    };
    root = createRoot(container);
    act(() => {
      root!.render(React.createElement(ThemeHarness));
    });
    expect(document.documentElement.style.getPropertyValue('--mono')).toContain('system-ui');
    expect(document.documentElement.style.getPropertyValue('--monospace-run')).not.toContain(
      'system-ui',
    );

    // 2. ConnectionBanner transitions from connecting/reconnecting to blockedOverlay after 3 failures
    vi.useFakeTimers();
    const instances: any[] = [];
    class FailingWs {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FailingWs.CLOSED;
      listeners: Record<string, Array<(ev?: any) => void>> = {};
      constructor() {
        instances.push(this);
      }
      addEventListener(ev: string, fn: (ev?: any) => void) {
        (this.listeners[ev] ||= []).push(fn);
      }
      send() {}
      close() {}
      fail() {
        for (const fn of this.listeners['close'] || []) fn({});
      }
    }
    globalThis.WebSocket = FailingWs as unknown as typeof WebSocket;
    connectSocket();

    act(() => {
      root!.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ConnectionBanner),
          React.createElement(ConnectionBanner, { blockedOnly: true }),
        ),
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(container.textContent).toContain('Connecting…');

    for (let i = 0; i < 3; i++) {
      await act(async () => {
        instances[instances.length - 1]?.fail();
        await vi.advanceTimersByTimeAsync(10000);
      });
    }
    expect(container.textContent).toContain("live connection won't open");

    vi.useRealTimers();

    // 3. UploadsModal multi-select bulk delete
    const deleteCalls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'DELETE') {
        deleteCalls.push(url);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ items: [], hasMore: false }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    useUploadsStore.setState({
      recent: [
        { id: 11, url: 'https://x.test/a.png', filename: 'a.png', mime: 'image/png', can_delete: true },
        { id: 12, url: 'https://x.test/b.png', filename: 'b.png', mime: 'image/png', can_delete: true },
      ],
      loading: false,
      hasMore: false,
    });

    act(() => {
      root!.render(React.createElement(UploadsModal, { open: true, onClose: () => {} }));
    });
    const selectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Select'),
    ) as HTMLButtonElement;
    act(() => {
      selectBtn.click();
    });
    const selectAllBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Select all',
    ) as HTMLButtonElement;
    act(() => {
      selectAllBtn.click();
    });
    const bulkDeleteBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Delete',
    ) as HTMLButtonElement;
    await act(async () => {
      bulkDeleteBtn.click();
    });
    expect(deleteCalls).toContain('/api/uploads/11');
    expect(deleteCalls).toContain('/api/uploads/12');
  });
});
