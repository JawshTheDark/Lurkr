// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LinkedText } from '../components/LinkedText';
import { MessageList } from '../components/MessageList';
import { registerAllSessionResets } from '../stores/registerResets';
import { resetSession } from '../stores/sessionReset';
import { useBuffersStore } from '../stores/buffers';
import { useNetworksStore } from '../stores/networks';
import { useDesktopUiStore } from '../stores/desktopUi';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
registerAllSessionResets();

describe('Channel right-click context menu & clickable #channel mentions', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let clipboardText = '';

  beforeEach(() => {
    resetSession();
    clipboardText = '';
    container = document.createElement('div');
    document.body.appendChild(container);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (txt: string) => {
          clipboardText = txt;
        }),
      },
    });
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    container.remove();
    resetSession();
  });

  it('linkifies #channels before URLs, with punctuation stripped, double-hash channels, and joins on click', () => {
    const joinSpy = vi.fn(() => true);
    useBuffersStore.setState({ joinOrToast: joinSpy });

    root = createRoot(container);
    act(() => {
      root!.render(
        <LinkedText
          text="See #lurker, (##linux), and #bots. Also https://lurker.chat and ignore C# or foo#bar."
          networkId={1}
        />,
      );
    });

    const channelLinks = Array.from(container.querySelectorAll('[data-channel]')) as HTMLElement[];
    expect(channelLinks.map((el) => el.getAttribute('data-channel'))).toEqual([
      '#lurker',
      '##linux',
      '#bots',
    ]);

    act(() => {
      channelLinks[0].click();
      channelLinks[1].click();
      channelLinks[2].click();
    });
    expect(joinSpy).toHaveBeenNthCalledWith(1, 1, '#lurker');
    expect(joinSpy).toHaveBeenNthCalledWith(2, 1, '##linux');
    expect(joinSpy).toHaveBeenNthCalledWith(3, 1, '#bots');

    const urlLink = container.querySelector('a[href="https://lurker.chat"]');
    expect(urlLink).toBeTruthy();
  });

  it('opens channel message right-click menu with Copy Message, Copy Selected Text, Copy Link, Join #channel, and Reply', async () => {
    useNetworksStore.setState({
      networks: [{ id: 1, name: 'TestNet', host: 'irc.example.org', port: 6697, tls: true, nick: 'Jawsh' }],
      states: { 1: { networkId: 1, state: 'connected', nick: 'Jawsh', channels: ['#lurker'] } },
      activeKey: '1::#lurker',
    });
    const joinSpy = vi.fn(() => true);
    useBuffersStore.setState({ joinOrToast: joinSpy });
    const buf = useBuffersStore.getState().ensure(1, '#lurker', 10);
    buf.messages = [
      {
        id: 101,
        networkId: 1,
        target: '#lurker',
        type: 'message',
        nick: 'amiantos',
        text: 'Check #bots and https://lurker.chat today',
        time: '2026-11-28T12:00:00Z',
      },
    ];

    root = createRoot(container);
    act(() => {
      root!.render(<MessageList buffer={buf} onOpenReactionPicker={() => {}} />);
    });

    const channelEl = container.querySelector('[data-channel="#bots"]') as HTMLElement;
    expect(channelEl).toBeTruthy();

    // Simulate selected text + right-click directly over #bots channel link
    const origGetSel = window.getSelection;
    window.getSelection = (() => ({
      isCollapsed: false,
      toString: () => 'Check #bots',
    })) as unknown as typeof window.getSelection;

    act(() => {
      channelEl.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 80 }),
      );
    });
    window.getSelection = origGetSel;

    expect(document.body.textContent).toContain('Copy Selected Text');
    expect(document.body.textContent).toContain('Join #bots');
    expect(document.body.textContent).toContain('Copy #bots');
    expect(document.body.textContent).toContain('Copy Message');
    expect(document.body.textContent).toContain('Copy Line');
    expect(document.body.textContent).toContain('Select All');

    // Clicking "Copy Selected Text" copies the exact selection
    const copySelBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Copy Selected Text',
    ) as HTMLButtonElement;
    expect(copySelBtn).toBeTruthy();
    await act(async () => {
      copySelBtn.click();
      await Promise.resolve();
    });
    expect(clipboardText).toBe('Check #bots');

    // Right-click over the URL link offers Open Link & Copy Link
    const urlEl = container.querySelector('a[href="https://lurker.chat"]') as HTMLAnchorElement;
    act(() => {
      urlEl.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 90, clientY: 90 }),
      );
    });
    expect(document.body.textContent).toContain('Open Link');
    expect(document.body.textContent).toContain('Copy Link');

    const copyLinkBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Copy Link',
    ) as HTMLButtonElement;
    await act(async () => {
      copyLinkBtn.click();
      await Promise.resolve();
    });
    expect(clipboardText).toBe('https://lurker.chat');

    // Clicking Quote in Composer inserts formatted quote
    act(() => {
      container.querySelector('.msg-row')!.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 70, clientY: 70 }),
      );
    });
    const quoteBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Quote in Composer',
    ) as HTMLButtonElement;
    act(() => {
      quoteBtn.click();
    });
    expect(useDesktopUiStore.getState().pendingComposeInsert?.text).toContain('> <amiantos> Check #bots');
  });
});
