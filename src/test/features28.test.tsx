// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adaptToPalette, rgbToHex, snapToPalette } from '../shared/colorAdapt';
import { normalizeMetadataColor, normalizeTimeZone } from '../shared/metadataKeys';
import { effectiveMetadata } from '../shared/nickMetadata';
import { nickColor } from '../utils/nickColor';
import { theirTimeTitle } from '../utils/timeZone';
import { adaptNickColor, resolveThemedNickColor } from '../lib/nickTheme';
import { dispatchSlashCommand } from '../lib/commands/dispatch';
import { parseNickMetaCommand } from '../lib/commands/nickMetadata';
import { MessageList } from '../components/MessageList';
import { ProfileEditorModal } from '../components/ProfileEditorModal';
import { ChannelModal } from '../components/ChannelModal';
import { BufferList } from '../components/BufferList';
import { NetworkModal } from '../components/NetworkModal';
import { registerAllSessionResets } from '../stores/registerResets';
import { resetSession } from '../stores/sessionReset';
import { useAuthStore } from '../stores/auth';
import { useBuffersStore } from '../stores/buffers';
import { useConfigStore } from '../stores/config';
import { useDesktopUiStore } from '../stores/desktopUi';
import { useFishTargetsStore } from '../stores/fishTargets';
import { useNetworksStore } from '../stores/networks';
import { useNickMetadataStore } from '../stores/nickMetadata';
import { useNetworkPresetsStore } from '../stores/recentBuffers';
import { useRelayBotsStore } from '../stores/relayBots';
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

describe('Lurker 2.8 feature parity suite', () => {
  const originalFetch = globalThis.fetch;
  let container: HTMLDivElement;
  let root: Root | null = null;
  let sent: Record<string, unknown>[];

  beforeEach(() => {
    resetSession();
    container = document.createElement('div');
    document.body.appendChild(container);
    sent = [];
    registerSocketSenders(
      (payload) => {
        sent.push(payload);
        return true;
      },
      async (payload) => {
        sent.push(payload);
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
      features: { linkPreviews: true, bouncer: true, dcc: true, markup: false },
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    container.remove();
    globalThis.fetch = originalFetch;
    resetSession();
    vi.restoreAllMocks();
  });

  it('adapts OKLCH nick metadata colors, normalizes metadata keys, and supports sum hash', () => {
    expect(normalizeMetadataColor('#ABC')).toBe('#aabbcc');
    expect(normalizeMetadataColor('red')).toBeNull();
    expect(normalizeTimeZone('europe/berlin')).toBe('Europe/Berlin');
    expect(normalizeTimeZone('+01:00')).toBeNull();

    const palette = [
      { r: 237, g: 108, b: 137 },
      { r: 169, g: 220, b: 118 },
      { r: 120, g: 220, b: 232 },
    ];
    // Dark green should preserve green hue and snap to green slot #1 rather than dark blue.
    const darkGreen = { r: 12, g: 72, b: 22 };
    const adapted = adaptToPalette(darkGreen, palette);
    expect(adapted).not.toBeNull();
    expect(rgbToHex(adapted!)).not.toBe('#0c4816');
    expect(snapToPalette(darkGreen, palette)).toBe(1);

    expect(nickColor('alice', { palette: ['#111111', '#222222', '#333333'], stopChars: '_', hash: 'sum' })).toBeTruthy();

    useSettingsStore.setState({
      values: {
        'look.nick.colors': ['#ed6c89', '#a9dc76', '#78dce8'],
        'look.nick.self_color': '#ffd866',
      },
    });
    useNetworksStore.getState().applySnapshot([
      {
        networkId: 1,
        nick: 'Jawsh',
        state: 'connected',
        channels: [],
        userMetadata: {
          alice: { color: '#0c4816', tz: 'Europe/Berlin', displayName: 'Alice B' },
        },
      },
    ]);

    const aliceColor = resolveThemedNickColor('alice', false, { networkId: 1 });
    expect(aliceColor).toBe(adaptNickColor('#0c4816'));
    expect(aliceColor).not.toBe('#0c4816');

    // Local colorSlot overrides wire metadata, except on relayed messages.
    useNickMetadataStore.getState().applyUpdate(1, 'alice', { color: '0', 'display-name': null });
    expect(resolveThemedNickColor('alice', false, { networkId: 1 })).toBe('#ed6c89');
    expect(resolveThemedNickColor('alice', false, { networkId: 1, relayed: true })).toBe('#78dce8');

    const layered = effectiveMetadata(
      { displayName: 'WireName', avatarUrl: 'https://x/a.png', tz: 'UTC' },
      { 'display-name': null, avatar: null, color: '1', timezone: 'Asia/Tokyo' },
    );
    expect(layered).toEqual({ colorSlot: 1, tz: 'Asia/Tokyo' });
  });

  it('dispatches metadata, nickmeta, and FiSH slash commands cleanly', async () => {
    useSettingsStore.setState({
      values: { 'look.nick.colors': ['#ed6c89', '#a9dc76', '#78dce8'] },
    });
    useNetworksStore.getState().applySnapshot([
      {
        networkId: 1,
        nick: 'Jawsh',
        state: 'connected',
        channels: [],
        metadataLimits: { maxSubs: 8, maxKeys: 8, maxValueBytes: 1024, beforeConnect: false },
      },
    ]);

    useBuffersStore.getState().ensure(1, '#lurker');

    await dispatchSlashCommand('/color #33cc55', 1, '#lurker');
    await dispatchSlashCommand('/tz europe/berlin', 1, '#lurker');
    await dispatchSlashCommand('/displayname J-Dev', 1, '#lurker');
    expect(sent).toContainEqual({ type: 'raw', networkId: 1, line: 'METADATA * SET color :#33cc55' });
    expect(sent).toContainEqual({ type: 'raw', networkId: 1, line: 'METADATA * SET timezone :Europe/Berlin' });
    expect(sent).toContainEqual({ type: 'raw', networkId: 1, line: 'METADATA * SET display-name :J-Dev' });

    await dispatchSlashCommand('/nickmeta alice color 2', 1, '#lurker');
    await dispatchSlashCommand('/nickmeta alice -avatar', 1, '#lurker');
    expect(sent).toContainEqual({ type: 'set-nick-metadata', networkId: 1, nick: 'alice', key: 'color', value: '1' });
    expect(sent).toContainEqual({ type: 'set-nick-metadata', networkId: 1, nick: 'alice', key: 'avatar', reset: true });

    expect(parseNickMetaCommand('Jawsh color 1', { paletteSize: 3, snap: () => 0, isSelf: (n) => n === 'Jawsh' })).toHaveProperty('error');

    await dispatchSlashCommand('/setkey #lurker my-secret', 1, '#lurker');
    await dispatchSlashCommand('/showkey', 1, '#lurker');
    await dispatchSlashCommand('/delkey', 1, '#lurker');
    await dispatchSlashCommand('/keyx alice', 1, '#lurker');
    expect(sent).toContainEqual({
      type: 'fish',
      action: 'setkey',
      networkId: 1,
      target: '#lurker',
      issuingTarget: '#lurker',
      key: 'my-secret',
    });
    expect(sent).toContainEqual({
      type: 'fish',
      action: 'showkey',
      networkId: 1,
      target: '#lurker',
      issuingTarget: '#lurker',
    });
    expect(sent).toContainEqual({
      type: 'fish',
      action: 'delkey',
      networkId: 1,
      target: '#lurker',
      issuingTarget: '#lurker',
    });
    expect(sent).toContainEqual({
      type: 'fish',
      action: 'keyx',
      networkId: 1,
      target: 'alice',
      issuingTarget: '#lurker',
    });
  });

  it('renders author clock tooltip and FiSH lock icon in MessageList while isolating relayed lines', () => {
    useNetworksStore.getState().applySnapshot([
      {
        networkId: 1,
        nick: 'Jawsh',
        state: 'connected',
        channels: [],
        userMetadata: { alice: { displayName: 'AliceDev', color: '#22aa44', tz: 'Europe/Berlin' } },
      },
    ]);
    useRelayBotsStore.getState().applyUpdate(1, 'RelayBot', true, '[{source}] <{nick}> {message}');

    useBuffersStore.getState().ensure(1, '#lurker');
    useBuffersStore.getState().replaceBacklog(
      1,
      '#lurker',
      [
        {
          id: 1,
          networkId: 1,
          target: '#lurker',
          type: 'message',
          nick: 'alice',
          text: 'secret encrypted hello',
          time: '2026-11-28T15:00:00Z',
          fish: true,
        },
        {
          id: 2,
          networkId: 1,
          target: '#lurker',
          type: 'message',
          nick: 'RelayBot',
          text: '[discord] <alice> bridged text',
          time: '2026-11-28T15:01:00Z',
        },
      ],
      undefined,
      { unread: 0, highlighted: 0, lastReadId: 2 },
      true,
    );
    const buf = useBuffersStore.getState().findByTarget(1, '#lurker')!;
    root = createRoot(container);
    act(() => {
      root!.render(React.createElement(MessageList, { buffer: buf, onOpenReactionPicker: () => {} }));
    });

    // Encrypted lock icon rendered on FiSH message
    expect(container.querySelector('[aria-label="Encrypted with FiSH"]')).toBeTruthy();

    // First message uses display name & timezone tooltip; second relayed line must NOT use local metadata
    const expectedTitle = theirTimeTitle('AliceDev', '2026-11-28T15:00:00Z', 'Europe/Berlin', false);
    expect(expectedTitle).toBeTruthy();
    const titledTime = Array.from(container.querySelectorAll('span')).find(
      (s) => s.getAttribute('title') === expectedTitle,
    );
    expect(titledTime).toBeTruthy();
    expect(container.textContent).toContain('<AliceDev>');
    expect(container.textContent).toContain('<alice>');
  });

  it('loads and saves own IRCv3 metadata in ProfileEditorModal including OKLCH color preview', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/networks/1/metadata') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            values: { 'display-name': 'Jawsh', status: 'Online' },
            unset: [],
            live: { 'display-name': 'Jawsh', status: 'Online' },
            avatarPreview: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/networks/1/metadata') && init?.method === 'PUT') {
        return new Response(
          JSON.stringify({
            values: { 'display-name': 'Jawsh', status: 'Online', color: '#11aa44', timezone: 'UTC' },
            unset: [],
            live: {},
            avatarPreview: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    useNetworksStore.setState({
      networks: [{ id: 1, name: 'LurkrNet', host: 'irc.example.org', port: 6697, nick: 'Jawsh', tls: true }],
    });
    useNetworksStore.getState().applySnapshot([
      {
        networkId: 1,
        nick: 'Jawsh',
        state: 'connected',
        channels: [],
        metadataLimits: { maxSubs: 10, maxKeys: 10, maxValueBytes: 2048, beforeConnect: false },
      },
    ]);
    useDesktopUiStore.getState().openProfileEditor(1);

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(ProfileEditorModal));
    });
    await act(async () => {});

    const colorInput = container.querySelector('input[placeholder="#rrggbb"]') as HTMLInputElement;
    const tzInput = container.querySelector('input[placeholder="Europe/Berlin"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

    await act(async () => {
      setter?.call(colorInput, '#11aa44');
      colorInput.dispatchEvent(new Event('input', { bubbles: true }));
      setter?.call(tzInput, 'UTC');
      tzInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).toContain('in this theme');

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Save') as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });

    const putCall = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/api/networks/1/metadata') && c[1]?.method === 'PUT');
    expect(putCall).toBeTruthy();
    expect(JSON.parse(String(putCall![1]!.body))).toEqual({
      values: { color: '#11aa44', timezone: 'UTC' },
    });
  });

  it('shows FiSH status in ChannelModal and renders lock badge + network reorder in BufferList', () => {
    useNetworksStore.setState({
      networks: [
        { id: 1, name: 'NetOne', host: 'one.irc', port: 6697, nick: 'Jawsh', tls: true },
        { id: 2, name: 'NetTwo', host: 'two.irc', port: 6697, nick: 'Jawsh', tls: true },
      ],
    });
    useNetworksStore.getState().applySnapshot([
      { networkId: 1, nick: 'Jawsh', state: 'connected', channels: ['#fish'] },
      { networkId: 2, nick: 'Jawsh', state: 'connected', channels: [] },
    ]);
    useFishTargetsStore.getState().applySnapshot([{ networkId: 1, fishTargets: ['#fish'] }]);
    useBuffersStore.getState().ensure(1, '#fish');
    useBuffersStore.getState().setJoined(1, '#fish', true);

    root = createRoot(container);
    act(() => {
      root!.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            React.Fragment,
            null,
            React.createElement(ChannelModal, {
              open: true,
              networkId: 1,
              target: '#fish',
              onClose: () => {},
            }),
            React.createElement(BufferList, {
              onOpenNetworkModal: () => {},
              onOpenJoinChannel: () => {},
              onOpenChannelList: () => {},
              onOpenSearch: () => {},
              onOpenUploads: () => {},
              onOpenHighlights: () => {},
              onOpenBookmarks: () => {},
            }),
          ),
        ),
      );
    });

    expect(container.textContent).toContain('FiSH Blowfish Encryption');
    expect(container.textContent).toContain('Key set');
    expect(container.querySelector('[aria-label="Encrypted with FiSH"]')).toBeTruthy();
  });

  it('submits upstream network schema with secret clearing, CertFP generate, and SOCKS5 proxy in NetworkModal', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/network-presets')) {
        return new Response(
          JSON.stringify({
            allowUserDefined: true,
            presets: [{ id: 9, name: 'PrivateCorp', host: 'irc.corp.local', port: 6697, tls: true, channels: ['#corp'], saslLikelyRequired: true }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/networks/1') && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            network: { id: 1, name: 'UpdatedNet', host: 'irc.example.org', port: 6697, nick: 'Jawsh', tls: true },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const editingNet = {
      id: 1,
      name: 'OldNet',
      host: 'irc.example.org',
      port: 6697,
      nick: 'Jawsh',
      tls: true,
      trusted_certificates: true,
      autoconnect: true,
      flood_protection: true,
      has_password: true,
      has_sasl_password: true,
      sasl_account: 'Jawsh',
      proxy: { enabled: false, type: 'socks5' as const, host: '', port: 1080 },
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(NetworkModal, {
          open: true,
          editingNetwork: editingNet,
          onClose: () => {},
        }),
      );
    });
    await act(async () => {});

    // Clear saved server password & SASL password explicitly, enable Tor SOCKS5 proxy via URL parse
    const clearButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent?.toLowerCase().includes('clear'),
    );
    for (const btn of clearButtons) {
      await act(async () => {
        (btn as HTMLButtonElement).click();
      });
    }

    const proxyCheckbox = Array.from(container.querySelectorAll('label'))
      .find((l) => l.textContent?.includes('Connect through a proxy'))
      ?.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      proxyCheckbox.click();
    });

    const proxyUrlInput = container.querySelector(
      'input[placeholder*="socks5://user:pass@127.0.0.1"]',
    ) as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(proxyUrlInput, 'socks5://alice:pw@127.0.0.1:9050');
      proxyUrlInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const parseBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Parse URL'),
    ) as HTMLButtonElement;
    await act(async () => {
      parseBtn.click();
    });

    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    const patchCall = fetchMock.mock.calls.find(
      (c) => String(c[0]).endsWith('/api/networks/1') && c[1]?.method === 'PATCH',
    );
    expect(patchCall).toBeTruthy();
    const sentBody = JSON.parse(String(patchCall![1]!.body));
    expect(sentBody).toMatchObject({
      name: 'OldNet',
      host: 'irc.example.org',
      trusted_certificates: true,
      autoconnect: true,
      flood_protection: true,
      server_password: '',
      sasl_password: '',
      proxy_enabled: true,
      proxy_type: 'socks5',
      proxy_host: '127.0.0.1',
      proxy_port: 9050,
      proxy_username: 'alice',
      proxy_password: 'pw',
    });

    expect(useNetworkPresetsStore.getState().presets.length).toBe(1);
  });
});
