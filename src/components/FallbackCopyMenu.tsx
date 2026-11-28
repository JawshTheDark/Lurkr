// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useState } from 'react';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { copyTextToClipboard } from '../utils/clipboard';
import { openExternalUrl } from '../lib/externalUrl';

/**
 * Provides right-click Copy / Open Link behavior in non-editable views (threads,
 * modals, topics) when no specific component context menu already handled the event.
 */
export const FallbackCopyMenu: React.FC = () => {
  const [menu, setMenu] = useState<{
    open: boolean;
    x: number;
    y: number;
    selectedText: string;
    linkUrl: string | null;
  }>({ open: false, x: 0, y: 0, selectedText: '', linkUrl: null });

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;

      const selectedText = window.getSelection?.()?.toString() || '';
      const linkEl = target.closest('a[href]') as HTMLAnchorElement | null;
      const rawHref = linkEl?.getAttribute('href') || '';
      const linkUrl = /^https?:\/\//i.test(rawHref) ? rawHref : null;

      if (!selectedText.trim() && !linkUrl) return;

      e.preventDefault();
      setMenu({
        open: true,
        x: e.clientX,
        y: e.clientY,
        selectedText,
        linkUrl,
      });
    };

    window.addEventListener('contextmenu', onContextMenu);
    return () => window.removeEventListener('contextmenu', onContextMenu);
  }, []);

  if (!menu.open) return null;

  const items: ContextMenuItem[] = [];
  if (menu.selectedText.trim()) {
    items.push({
      label: 'Copy Selected Text',
      onClick: () => void copyTextToClipboard(menu.selectedText),
    });
  }
  if (menu.linkUrl) {
    items.push(
      { label: 'Open Link', onClick: () => openExternalUrl(menu.linkUrl!) },
      { label: 'Copy Link', onClick: () => void copyTextToClipboard(menu.linkUrl!) },
    );
  }

  return (
    <ContextMenu
      open={menu.open}
      x={menu.x}
      y={menu.y}
      items={items}
      onClose={() => setMenu((prev) => ({ ...prev, open: false }))}
    />
  );
};
