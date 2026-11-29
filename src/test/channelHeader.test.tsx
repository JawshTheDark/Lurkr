// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ChatView } from '../views/ChatView';
import { ChannelListModal } from '../components/ChannelListModal';
import { ScrollingTopic } from '../components/ScrollingTopic';
import { useAuthStore } from '../stores/auth';
import { useNetworksStore } from '../stores/networks';
import { useBuffersStore } from '../stores/buffers';
import { useChanlistStore } from '../stores/chanlist';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Channel header & hover-scrolling topic', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    useAuthStore.setState({ user: { id: 1, username: 'jawsh', role: 'admin' }, checked: true });
    useNetworksStore.getState().reset();
    useBuffersStore.getState().reset();
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    container.remove();
    useChanlistStore.getState().reset();
  });

  it('keeps the full channel name non-shrinking ahead of a long topic', () => {
    useNetworksStore.setState({
      networks: [
        { id: 1, name: 'LurkerNet', host: 'irc.example.org', port: 6697, tls: true, nick: 'Jawsh' },
      ],
      states: {
        1: { networkId: 1, state: 'connected', nick: 'Jawsh', channels: ['#lobby'], userModes: 'iw' },
      },
    });
    const buf = useBuffersStore.getState().ensure(1, '#lobby', 10);
    useBuffersStore.getState().setTopic(
      1,
      '#lobby',
      'Lurker.Chat Lobby | Anything goes in lobby, #lurker for lurker, #bots for LLM bots, #amiantos for updates',
    );
    void buf;
    useBuffersStore.getState().activate(1, '#lobby');

    root = createRoot(container);
    act(() => {
      root!.render(
        React.createElement(MemoryRouter, null, React.createElement(ChatView)),
      );
    });

    const chanName = container.querySelector('[data-testid="header-channel-name"]') as HTMLElement;
    const topicEl = container.querySelector('[data-testid="channel-topic"]') as HTMLElement;
    expect(chanName).toBeTruthy();
    expect(chanName.textContent).toBe('#lobby');
    expect(chanName.className).toContain('shrink-0');
    expect(chanName.className).toContain('whitespace-nowrap');
    expect(topicEl).toBeTruthy();
    expect(topicEl.className).toContain('flex-1');
    expect(topicEl.className).toContain('min-w-0');
  });

  it('activates marquee scrolling when hovering an overflowing topic and supports wheel scrub', () => {
    const longTopic =
      'Lurker.Chat Lobby | Anything goes in lobby, #lurker for lurker, #bots for LLM bots';

    root = createRoot(container);
    act(() => {
      root!.render(
        React.createElement(ScrollingTopic, { topic: longTopic, networkId: 1 }),
      );
    });

    const viewport = container.querySelector('[data-testid="channel-topic"]') as HTMLDivElement;
    const track = viewport.querySelector('span.topic-scroll-track') as HTMLSpanElement;

    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 180 });
    Object.defineProperty(track, 'scrollWidth', { configurable: true, value: 520 });

    expect(track.className).toContain('topic-scroll-track-idle');
    expect(track.className).not.toContain('topic-scroll-track-active');

    act(() => {
      viewport.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });

    expect(track.className).toContain('topic-scroll-track-active');
    expect(track.style.getPropertyValue('--topic-scroll-dist')).toBe('-352px');
    expect(Number.parseFloat(track.style.getPropertyValue('--topic-scroll-duration'))).toBeGreaterThan(3.5);

    act(() => {
      viewport.dispatchEvent(
        new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }),
      );
    });
    expect(viewport.scrollLeft).toBe(120);

    act(() => {
      viewport.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    });
    expect(track.className).toContain('topic-scroll-track-idle');
    expect(viewport.scrollLeft).toBe(0);
  });

  it('does not animate a short topic that fits cleanly in the viewport', () => {
    root = createRoot(container);
    act(() => {
      root!.render(React.createElement(ScrollingTopic, { topic: 'Short topic', networkId: 1 }));
    });

    const viewport = container.querySelector('[data-testid="channel-topic"]') as HTMLDivElement;
    const track = viewport.querySelector('span.topic-scroll-track') as HTMLSpanElement;

    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 400 });
    Object.defineProperty(track, 'scrollWidth', { configurable: true, value: 90 });

    act(() => {
      viewport.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(track.className).not.toContain('topic-scroll-track-active');
  });

  it('processes mIRC 0-98, 99 reset, and \\x04 hex color codes in channel topics and strips control chars from tooltip', () => {
    const richTopic =
      '\x0304Red\x03 ' +
      '\x0354ExtendedYellow\x0f ' +
      '\x0369ExtendedMint\x0f ' +
      '\x04ff6600,112233HexBanner\x04 ' +
      '\x0399,02DefaultOnNavy\x03 ' +
      '\x0399,99123Plain\x0f ' +
      '\x02\x0308Visit #bots & https://lurker.chat\x0f';

    root = createRoot(container);
    act(() => {
      root!.render(React.createElement(ScrollingTopic, { topic: richTopic, networkId: 1 }));
    });

    const viewport = container.querySelector('[data-testid="channel-topic"]') as HTMLDivElement;
    expect(viewport.getAttribute('title')).toBe(
      'Red ExtendedYellow ExtendedMint HexBanner DefaultOnNavy 123Plain Visit #bots & https://lurker.chat',
    );
    expect(viewport.textContent).not.toContain('ff6600');
    expect(viewport.textContent).not.toContain('\x03');
    expect(viewport.textContent).not.toContain('\x04');

    const spans = Array.from(viewport.querySelectorAll('span'));
    const findSpan = (txt: string) => spans.find((s) => s.textContent === txt);

    expect(findSpan('ExtendedYellow')?.style.color).toBe('rgb(255, 255, 0)');
    expect(findSpan('ExtendedMint')?.style.color).toBe('rgb(101, 255, 201)');
    expect(findSpan('HexBanner')?.style.color).toBe('rgb(255, 102, 0)');
    expect(findSpan('HexBanner')?.style.backgroundColor).toBe('rgb(17, 34, 51)');
    expect(findSpan('DefaultOnNavy')?.style.color).toBe('');
    expect(findSpan('DefaultOnNavy')?.style.backgroundColor).toBe('rgb(103, 153, 243)');
    expect(findSpan('123Plain')?.getAttribute('title')).toBeNull();

    const chLink = viewport.querySelector('a[data-channel="#bots"]');
    const urlLink = viewport.querySelector('a[href="https://lurker.chat"]');
    expect(chLink).toBeTruthy();
    expect(urlLink).toBeTruthy();
  });

  it('renders formatted IRC topics cleanly inside ChannelListModal without nested anchors and searches stripped text', () => {
    useChanlistStore.setState({
      byNetwork: {
        1: {
          status: 'ready',
          total: 2,
          channels: [
            { channel: '#art', users: 12, topic: '\x04aa44ffPixel\x04 \x0354Art #gallery' },
            { channel: '#dev', users: 8, topic: '\x0303TypeScript & Rust' },
          ],
        },
      },
    });

    root = createRoot(container);
    act(() => {
      root!.render(
        React.createElement(ChannelListModal, { open: true, networkId: 1, onClose: () => {} }),
      );
    });

    expect(container.querySelector('button a')).toBeNull();
    const artSpan = Array.from(container.querySelectorAll('span')).find(
      (s) => s.textContent === 'Pixel',
    );
    expect(artSpan?.style.color).toBe('rgb(170, 68, 255)');
    expect(container.textContent).toContain('Pixel Art #gallery');

    const input = container.querySelector('input[placeholder="Filter channels or topics..."]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, 'pixel art');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(container.textContent).toContain('#art');
    expect(container.textContent).not.toContain('#dev');
  });
});
