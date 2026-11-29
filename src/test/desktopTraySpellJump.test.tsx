// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  filterSpellcheckLanguages,
  formatTrayTooltip,
  nextStateOnSessionEnd,
  shouldHideToTrayOnClose,
} from '../../electron/desktopHelpers';
import {
  buildNotificationPath,
  cancelPendingNotificationJump,
  executeNotificationJump,
  parseNotificationRoute,
} from '../lib/notificationRoute';
import { notifyForEvent } from '../services/notifier';
import { DesktopIntegrationPanel } from '../components/DesktopIntegrationPanel';
import { registerAllSessionResets } from '../stores/registerResets';
import { resetSession } from '../stores/sessionReset';
import { useBuffersStore } from '../stores/buffers';
import { useDesktopUiStore } from '../stores/desktopUi';
import { useNetworksStore } from '../stores/networks';
import { useSettingsStore } from '../stores/settings';
import { registerSocketSenders } from '../services/socketBus';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
registerAllSessionResets();

describe('Desktop tray helpers, spellcheck filtering & notification click-to-jump', () => {
  const origDesktop = window.lurkerDesktop;
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    resetSession();
    container = document.createElement('div');
    document.body.appendChild(container);
    registerSocketSenders(
      () => true,
      async () => ({ ok: true }),
    );
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    container.remove();
    window.lurkerDesktop = origDesktop;
    cancelPendingNotificationJump();
    resetSession();
    vi.restoreAllMocks();
  });

  it('determines close-to-tray behavior safely across quit and headless conditions', () => {
    expect(
      shouldHideToTrayOnClose({
        closeToTray: true,
        hasTray: true,
        isQuitting: false,
        isShuttingDown: false,
      }),
    ).toBe(true);
    expect(
      shouldHideToTrayOnClose({
        closeToTray: true,
        hasTray: false,
        isQuitting: false,
        isShuttingDown: false,
      }),
    ).toBe(false);
    expect(
      shouldHideToTrayOnClose({
        closeToTray: true,
        hasTray: true,
        isQuitting: true,
        isShuttingDown: false,
      }),
    ).toBe(false);
    expect(
      shouldHideToTrayOnClose({
        closeToTray: true,
        hasTray: true,
        isQuitting: false,
        isShuttingDown: true,
      }),
    ).toBe(false);
    expect(
      shouldHideToTrayOnClose({
        closeToTray: false,
        hasTray: true,
        isQuitting: false,
        isShuttingDown: false,
      }),
    ).toBe(false);

    const sessionEnded = nextStateOnSessionEnd({ isQuitting: false, isShuttingDown: false });
    expect(sessionEnded).toEqual({ isQuitting: true, isShuttingDown: true });
    expect(
      shouldHideToTrayOnClose({
        closeToTray: true,
        hasTray: true,
        ...sessionEnded,
      }),
    ).toBe(false);
    expect(nextStateOnSessionEnd(sessionEnded)).toBe(sessionEnded);
  });

  it('formats tray tooltip strings and filters spellcheck languages safely', () => {
    expect(formatTrayTooltip({ highlights: 0, unread: 0 })).toBe('Lurkr');
    expect(formatTrayTooltip({ highlights: 1, unread: 3 })).toBe('Lurkr — 1 highlight');
    expect(formatTrayTooltip({ highlights: 2, unread: 5 })).toBe('Lurkr — 2 highlights');
    expect(formatTrayTooltip({ highlights: 0, unread: 7 })).toBe('Lurkr — 7 unread');

    expect(
      filterSpellcheckLanguages(['en', 'de-DE', 'xx-NONE', 'DE-de'], ['en-US', 'en-GB', 'de-DE', 'fr']),
    ).toEqual(['en-US', 'de-DE']);
  });

  it('builds and parses /chat/:networkId/:target?msg= routes cleanly', () => {
    const path = buildNotificationPath(3, '#lurker', 9042);
    expect(path).toBe('/chat/3/%23lurker?msg=9042');
    expect(parseNotificationRoute('3', '%23lurker', '?msg=9042')).toEqual({
      networkId: 3,
      target: '#lurker',
      messageId: 9042,
    });
    expect(parseNotificationRoute('system', '%3Asystem%3A', '')).toEqual({
      networkId: null,
      target: ':system:',
      messageId: null,
    });
  });

  it('emits bufferPath with ?msg=<id> in notifyForEvent and jumps cleanly once hydrated', () => {
    const notifyMock = vi.fn(async () => {});
    window.lurkerDesktop = {
      isElectron: true,
      platform: 'linux',
      getConfig: vi.fn(async () => ({ serverUrl: 'http://localhost:3000', allowSelfSigned: false })),
      setConfig: vi.fn(async () => ({ serverUrl: 'http://localhost:3000', allowSelfSigned: false })),
      setBadge: vi.fn(async () => {}),
      notify: notifyMock,
      openExternal: vi.fn(async () => {}),
      onNavigate: vi.fn(() => () => {}),
    };
    useSettingsStore.setState({ values: { 'notifications.desktop.enabled': true, 'notifications.sound.enabled': false } });
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);

    notifyForEvent({
      id: 421,
      networkId: 2,
      target: '#dev',
      nick: 'alice',
      text: 'hey Jawsh look here',
      matched: true,
      type: 'message',
      self: false,
    });

    expect(notifyMock).toHaveBeenCalledWith({
      title: 'alice in #dev',
      body: 'hey Jawsh look here',
      bufferPath: '/chat/2/%23dev?msg=421',
    });

    // Defer notification jump until snapshot populates the buffer.
    executeNotificationJump({ networkId: 2, target: '#dev', messageId: 421 });
    expect(useNetworksStore.getState().activeKey).toBeNull();

    useBuffersStore.getState().ensure(2, '#dev');
    useBuffersStore.getState().replaceBacklog(
      2,
      '#dev',
      [
        {
          id: 421,
          networkId: 2,
          type: 'message',
          target: '#dev',
          nick: 'alice',
          text: 'hey Jawsh look here',
          time: new Date().toISOString(),
        },
      ],
      undefined,
      { unread: 1, highlighted: 1, lastReadId: 420 },
      true,
    );

    expect(useNetworksStore.getState().activeKey).toBe('2::#dev');
    expect(useDesktopUiStore.getState().pendingMessageJump).toMatchObject({
      networkId: 2,
      target: '#dev',
      messageId: 421,
    });
  });

  it('renders DesktopIntegrationPanel toggles and updates tray + spellchecker configs', async () => {
    const setConfig = vi.fn(async (next) => ({
      serverUrl: 'http://localhost:3000',
      allowSelfSigned: false,
      trayEnabled: next.trayEnabled ?? true,
      closeToTray: next.closeToTray ?? false,
    }));
    const setSpellcheck = vi.fn(async (next) => ({
      enabled: next.enabled ?? true,
      languages: next.languages ?? ['en-US'],
      availableLanguages: ['en-US', 'de-DE', 'fr'],
      platformSupported: true,
    }));

    window.lurkerDesktop = {
      isElectron: true,
      platform: 'linux',
      getConfig: vi.fn(async () => ({
        serverUrl: 'http://localhost:3000',
        allowSelfSigned: false,
        trayEnabled: true,
        closeToTray: false,
      })),
      setConfig,
      getSpellcheckState: vi.fn(async () => ({
        enabled: true,
        languages: ['en-US'],
        availableLanguages: ['en-US', 'de-DE', 'fr'],
        platformSupported: true,
      })),
      setSpellcheck,
      setBadge: vi.fn(async () => {}),
      notify: vi.fn(async () => {}),
      openExternal: vi.fn(async () => {}),
      onNavigate: vi.fn(() => () => {}),
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DesktopIntegrationPanel));
    });

    const checkboxes = Array.from(container.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    // 0: trayEnabled, 1: closeToTray, 2: spellcheckEnabled, 3..5: language checkboxes (en-US, de-DE, fr)
    expect(checkboxes.length).toBeGreaterThanOrEqual(5);

    await act(async () => {
      checkboxes[1].click();
    });
    expect(setConfig).toHaveBeenCalledWith({ closeToTray: true });

    const deCheckbox = checkboxes.find((cb) => cb.parentElement?.textContent?.includes('de-DE'));
    expect(deCheckbox).toBeTruthy();
    await act(async () => {
      deCheckbox!.click();
    });
    expect(setSpellcheck).toHaveBeenCalledWith({ languages: ['en-US', 'de-DE'] });
  });
});
