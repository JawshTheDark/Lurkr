// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

export type FormatStyle = 'bold' | 'italic' | 'underline' | 'strike' | 'monospace' | 'reverse';

export interface ShortcutKey {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Resolve a composer formatting keyboard shortcut.
 * On macOS only Cmd counts (`Ctrl+B` / `Ctrl+E` belong to Cocoa cursor bindings).
 * Supports upstream Cmd/Ctrl+B/I/U/E and Cmd/Ctrl+Shift+X, plus legacy desktop
 * Ctrl/Cmd+Shift+S (strike) and Ctrl/Cmd+Shift+R (reverse).
 */
export function formatShortcut(e: ShortcutKey, isMac: boolean): FormatStyle | null {
  const mod = isMac ? e.metaKey : e.metaKey || e.ctrlKey;
  if (!mod || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (e.shiftKey) {
    if (key === 'x' || key === 's') return 'strike';
    if (key === 'r') return 'reverse';
    return null;
  }
  if (key === 'b') return 'bold';
  if (key === 'i') return 'italic';
  if (key === 'u') return 'underline';
  if (key === 'e') return 'monospace';
  return null;
}
