// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

export interface CloseToTrayContext {
  closeToTray: boolean;
  hasTray: boolean;
  isQuitting: boolean;
  isShuttingDown: boolean;
}

export interface SessionLifecycleState {
  isQuitting: boolean;
  isShuttingDown: boolean;
}

/**
 * Determine whether clicking the window close button should hide the main window
 * to the system tray instead of terminating / closing the window.
 * Explicit quit, OS shutdown/session-end, or missing tray must NEVER be blocked.
 */
export function shouldHideToTrayOnClose({
  closeToTray,
  hasTray,
  isQuitting,
  isShuttingDown,
}: CloseToTrayContext): boolean {
  return Boolean(closeToTray && hasTray && !isQuitting && !isShuttingDown);
}

/**
 * Compute updated lifecycle flags on OS `session-end` (`WM_ENDSESSION`).
 * Synchronous cleanup (saving window state, removing tray icon, wiping ephemeral cache)
 * should run without calling `win.destroy()`, `app.quit()`, or CRT `app.exit(0)` inline
 * inside the Win32 WndProc so Electron 43+'s native session-end termination completes
 * without hitting a 0x80000003 STATUS_BREAKPOINT teardown race.
 */
export function nextStateOnSessionEnd(state: SessionLifecycleState): SessionLifecycleState {
  if (state.isQuitting && state.isShuttingDown) return state;
  return { isQuitting: true, isShuttingDown: true };
}

/**
 * Format the tray tooltip reflecting current highlight and unread counts.
 */
export function formatTrayTooltip(counts: { highlights: number; unread: number }): string {
  const highlights = Math.max(0, Math.floor(counts.highlights || 0));
  const unread = Math.max(0, Math.floor(counts.unread || 0));
  if (highlights > 0) {
    return `Lurkr — ${highlights} highlight${highlights === 1 ? '' : 's'}`;
  }
  if (unread > 0) {
    return `Lurkr — ${unread} unread`;
  }
  return 'Lurkr';
}

/**
 * Filter requested Chromium spellcheck languages against the runtime's
 * available Hunspell dictionaries so invalid or missing codes never throw.
 */
export function filterSpellcheckLanguages(
  requested: string[] | undefined,
  available: readonly string[],
): string[] {
  if (!Array.isArray(requested) || requested.length === 0 || available.length === 0) {
    return [];
  }
  const byLower = new Map<string, string>();
  for (const code of available) {
    if (typeof code === 'string' && code.trim()) {
      byLower.set(code.toLowerCase(), code);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of requested) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) continue;
    const exact = byLower.get(trimmed);
    const matched =
      exact ??
      Array.from(byLower.entries()).find(([lower]) => lower.startsWith(`${trimmed}-`))?.[1];
    if (matched && !seen.has(matched)) {
      seen.add(matched);
      out.push(matched);
    }
  }
  return out;
}
