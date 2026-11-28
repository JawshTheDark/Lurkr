// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useMemo, useState } from 'react';
import { Monitor, SpellCheck2 } from 'lucide-react';
import type { DesktopConfig, DesktopSpellcheckState } from '../api';
import { useToastsStore } from '../stores/toasts';

export const DesktopIntegrationPanel: React.FC = () => {
  const desktop = typeof window !== 'undefined' ? window.lurkerDesktop : undefined;
  const [trayEnabled, setTrayEnabled] = useState(true);
  const [closeToTray, setCloseToTray] = useState(false);
  const [spellState, setSpellState] = useState<DesktopSpellcheckState>({
    enabled: true,
    languages: [],
    availableLanguages: [],
    platformSupported: false,
  });
  const [langFilter, setLangFilter] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    desktop.getConfig?.().then((cfg: DesktopConfig) => {
      setTrayEnabled(cfg.trayEnabled !== false);
      setCloseToTray(Boolean(cfg.closeToTray));
    }).catch(() => {});
    desktop.getSpellcheckState?.().then((st) => {
      if (st) setSpellState(st);
    }).catch(() => {});
    const unsub = desktop.onConfigUpdated?.((cfg: DesktopConfig) => {
      setTrayEnabled(cfg.trayEnabled !== false);
      setCloseToTray(Boolean(cfg.closeToTray));
    });
    return () => {
      unsub?.();
    };
  }, [desktop]);

  const filteredLanguages = useMemo(() => {
    const q = langFilter.trim().toLowerCase();
    const list = spellState.availableLanguages || [];
    const activeSet = new Set(spellState.languages || []);
    const matched = q ? list.filter((code) => code.toLowerCase().includes(q)) : list;
    return [...matched].sort((a, b) => {
      const aActive = activeSet.has(a) ? 0 : 1;
      const bActive = activeSet.has(b) ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return a.localeCompare(b);
    });
  }, [spellState.availableLanguages, spellState.languages, langFilter]);

  if (!desktop) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-4 text-xs text-[var(--text-muted)]">
        System tray integration and Chromium spellchecker configuration are available in the Lurkr desktop app.
      </div>
    );
  }

  const updateTrayConfig = async (patch: Partial<DesktopConfig>) => {
    setSaving(true);
    try {
      const next = await desktop.setConfig(patch);
      setTrayEnabled(next.trayEnabled !== false);
      setCloseToTray(Boolean(next.closeToTray));
    } catch {
      useToastsStore.getState().push('Failed to update desktop tray preference', 'error');
    } finally {
      setSaving(false);
    }
  };

  const updateSpellcheck = async (next: { enabled?: boolean; languages?: string[] }) => {
    if (!desktop.setSpellcheck) return;
    setSaving(true);
    try {
      const updated = await desktop.setSpellcheck(next);
      setSpellState(updated);
    } catch {
      useToastsStore.getState().push('Failed to update spellchecker settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const isMac = desktop.platform === 'darwin';

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-4 space-y-3 max-w-xl">
        <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
          <Monitor className="w-4 h-4 text-[var(--accent)]" />
          System Tray & Window Behavior
        </div>
        <label className="flex items-start gap-2.5 text-xs text-[var(--text-secondary)] cursor-pointer">
          <input
            type="checkbox"
            disabled={saving}
            checked={trayEnabled}
            onChange={(e) => {
              const enabled = e.target.checked;
              void updateTrayConfig({
                trayEnabled: enabled,
                closeToTray: enabled ? closeToTray : false,
              });
            }}
            className="mt-0.5 accent-[var(--accent)]"
          />
          <span>
            <strong className="text-[var(--text-primary)] font-medium block">
              Show System Tray Icon
            </strong>
            Keep Lurkr accessible in the system tray / menu bar with unread & highlight status and quick controls.
          </span>
        </label>

        <label
          className={`flex items-start gap-2.5 text-xs ${
            trayEnabled ? 'text-[var(--text-secondary)] cursor-pointer' : 'text-[var(--text-muted)] opacity-60'
          }`}
        >
          <input
            type="checkbox"
            disabled={saving || !trayEnabled}
            checked={trayEnabled && closeToTray}
            onChange={(e) => void updateTrayConfig({ closeToTray: e.target.checked })}
            className="mt-0.5 accent-[var(--accent)]"
          />
          <span>
            <strong className="text-[var(--text-primary)] font-medium block">
              Close Button Minimizes to Tray
            </strong>
            Hide Lurkr into the system tray when closing the window instead of quitting. Use Quit from the tray or app menu to exit completely.
          </span>
        </label>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-4 space-y-3 max-w-xl">
        <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
          <SpellCheck2 className="w-4 h-4 text-[var(--accent)]" />
          Native Spellchecker
        </div>

        <label className="flex items-start gap-2.5 text-xs text-[var(--text-secondary)] cursor-pointer">
          <input
            type="checkbox"
            disabled={saving}
            checked={spellState.enabled}
            onChange={(e) => void updateSpellcheck({ enabled: e.target.checked })}
            className="mt-0.5 accent-[var(--accent)]"
          />
          <span>
            <strong className="text-[var(--text-primary)] font-medium block">
              Check Spelling While Typing
            </strong>
            Underline misspelled words in compose boxes and offer corrections and “Add to Dictionary” on right-click.
          </span>
        </label>

        {isMac ? (
          <p className="text-[11px] text-[var(--text-muted)]">
            macOS uses the system-wide NSSpellChecker language settings automatically.
          </p>
        ) : spellState.availableLanguages.length > 0 ? (
          <div className="space-y-2 pt-1 border-t border-[var(--border)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-secondary)]">
                Dictionaries ({spellState.languages.length || 'System default'} active)
              </span>
              <input
                type="search"
                value={langFilter}
                onChange={(e) => setLangFilter(e.target.value)}
                placeholder="Filter languages (e.g. en, de, fr)"
                className="w-48 rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-2.5 py-1 text-xs"
              />
            </div>
            <div className="max-h-40 overflow-y-auto grid grid-cols-3 sm:grid-cols-4 gap-1.5 pr-1">
              {filteredLanguages.map((code) => {
                const active = spellState.languages.includes(code);
                return (
                  <label
                    key={code}
                    className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] cursor-pointer ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--text-primary)]'
                        : 'border-[var(--border)] bg-[var(--bg-primary)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={saving || !spellState.enabled}
                      checked={active}
                      onChange={() => {
                        const next = active
                          ? spellState.languages.filter((x) => x !== code)
                          : [...spellState.languages, code];
                        void updateSpellcheck({ languages: next });
                      }}
                      className="accent-[var(--accent)]"
                    />
                    <span className="font-mono truncate">{code}</span>
                  </label>
                );
              })}
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-[var(--text-muted)]">
            Chromium dictionary list is currently empty in this runtime environment.
          </p>
        )}
      </div>
    </div>
  );
};
