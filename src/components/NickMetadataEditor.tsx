// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useId, useMemo, useState } from 'react';
import { Pencil, Plus, RotateCcw, X } from 'lucide-react';
import {
  METADATA_COLOR_KEY,
  METADATA_TZ_KEY,
  METADATA_VALUE_MAX_CHARS,
} from '../shared/metadataKeys';
import {
  NICK_METADATA_KEYS,
  parseColorSlot,
  type NickMetadataKey,
} from '../shared/nickMetadata';
import { adaptNickColor, resolveNickPalette } from '../lib/nickTheme';
import { useNetworksStore } from '../stores/networks';
import { useNickMetadataStore } from '../stores/nickMetadata';
import { useSettingsStore } from '../stores/settings';
import {
  is12Hour,
  knownTimeZones,
  timeInTypedZone,
  timeInZone,
  zonesBut,
} from '../utils/timeZone';

const LABELS: Record<NickMetadataKey, string> = {
  'display-name': 'Display name',
  avatar: 'Avatar',
  [METADATA_COLOR_KEY]: 'Nick color',
  [METADATA_TZ_KEY]: 'Time zone',
};

const NAME_MAX = METADATA_VALUE_MAX_CHARS['display-name'];

interface NickMetadataEditorProps {
  networkId: number;
  nick: string;
}

export const NickMetadataEditor: React.FC<NickMetadataEditorProps> = ({ networkId, nick }) => {
  const storeByKey = useNickMetadataStore((s) => s.byKey);
  void storeByKey;
  const mine = useNickMetadataStore.getState().valuesFor(networkId, nick) ?? {};
  const wire = useNetworksStore((s) => s.wireMetadataFor(networkId, nick));
  const timeFormat = useSettingsStore((s) => s.effective('look.buffer.time_format')) as string;
  const hour12 = is12Hour(timeFormat);
  const palette = resolveNickPalette();

  const [editing, setEditing] = useState<NickMetadataKey | null>(null);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState('');
  const zonesId = useId();
  const allZones = useMemo(() => knownTimeZones(), []);
  const zoneOptions = useMemo(() => zonesBut(allZones, draft), [allZones, draft]);

  const currentSlot = useMemo(() => {
    const slot = parseColorSlot(mine[METADATA_COLOR_KEY]);
    return slot === null || !palette.length ? null : slot % palette.length;
  }, [mine, palette]);

  const hasTheirs = (key: NickMetadataKey): boolean => {
    if (!wire) return false;
    if (key === 'display-name') return Boolean(wire.displayName);
    if (key === 'avatar') return wire.avatarUrl !== undefined;
    if (key === METADATA_COLOR_KEY) return Boolean(wire.color);
    return Boolean(wire.tz);
  };

  const rows = NICK_METADATA_KEYS.filter((k) => Object.hasOwn(mine, k)).map((key) => {
    const value = mine[key];
    const color =
      key === METADATA_COLOR_KEY && currentSlot !== null ? palette[currentSlot] : null;
    const theirColor =
      key === METADATA_COLOR_KEY ? adaptNickColor(wire?.color, palette) : null;
    return {
      key,
      label: LABELS[key],
      value,
      color,
      theirs: hasTheirs(key),
      theirName: key === 'display-name' && wire?.displayName && wire.displayName !== value ? wire.displayName : null,
      theirColor: key === METADATA_COLOR_KEY && theirColor && theirColor !== color ? theirColor : null,
      theirZone: key === METADATA_TZ_KEY && wire?.tz && wire.tz !== value ? wire.tz : null,
    };
  });

  const addable = NICK_METADATA_KEYS.filter((k) => !Object.hasOwn(mine, k)).map((k) => ({
    key: k,
    label: LABELS[k],
  }));

  const startEdit = (key: NickMetadataKey) => {
    setPicking(false);
    setEditing(key);
    if (key === 'display-name') setDraft(mine['display-name'] ?? '');
    else if (key === METADATA_TZ_KEY) setDraft(mine[METADATA_TZ_KEY] ?? wire?.tz ?? '');
    else setDraft('');
  };

  const cancel = () => {
    setEditing(null);
    setDraft('');
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    if (editing === 'display-name') {
      const val = draft.trim();
      if (!val) return;
      useNickMetadataStore.getState().set(networkId, nick, 'display-name', val);
    } else if (editing === METADATA_TZ_KEY) {
      const tzNow = timeInTypedZone(Date.now(), draft, hour12);
      if (!tzNow) return;
      useNickMetadataStore.getState().set(networkId, nick, METADATA_TZ_KEY, draft.trim());
    }
    cancel();
  };

  const handleHide = (key: 'display-name' | 'avatar') => {
    useNickMetadataStore.getState().set(networkId, nick, key, null);
    cancel();
  };

  const handlePickSlot = (slotIdx: number) => {
    useNickMetadataStore.getState().set(networkId, nick, METADATA_COLOR_KEY, String(slotIdx));
    cancel();
  };

  const draftZoneTime =
    editing === METADATA_TZ_KEY ? timeInTypedZone(Date.now(), draft, hour12) : null;
  const localTimeHere =
    editing === METADATA_TZ_KEY
      ? timeInZone(Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone, hour12)
      : null;

  return (
    <div className="space-y-2.5 pt-2 border-t border-[var(--border)]">
      {rows.length > 0 && (
        <dl className="space-y-2 m-0">
          {rows.map((r) => (
            <div
              key={r.key}
              className="grid grid-cols-1 sm:grid-cols-[110px_1fr_auto] gap-2 items-baseline text-xs"
            >
              <dt className="text-[var(--fg-muted)] font-medium">{r.label}</dt>
              <dd className="m-0 min-w-0">
                <div className="flex items-center gap-1.5 text-[var(--fg)]">
                  {r.key === 'display-name' && r.value ? (
                    <span>{r.value}</span>
                  ) : r.key === METADATA_COLOR_KEY && r.color ? (
                    <>
                      <span
                        className="inline-block w-3 h-3 rounded border border-[var(--border)]"
                        style={{ background: r.color }}
                      />
                      <span style={{ color: r.color, fontWeight: 600 }}>{nick}</span>
                    </>
                  ) : r.key === METADATA_TZ_KEY && r.value ? (
                    <span>{r.value}</span>
                  ) : (
                    <span className="text-[var(--fg-muted)] italic">Hidden</span>
                  )}
                </div>
                {(r.theirName || r.theirColor || r.theirZone) && (
                  <div className="text-[11px] text-[var(--fg-muted)] flex items-center gap-1 mt-0.5">
                    <span>Theirs:</span>
                    {r.theirName && <span>{r.theirName}</span>}
                    {r.theirColor && (
                      <span
                        className="inline-block w-2.5 h-2.5 rounded border border-[var(--border)]"
                        style={{ background: r.theirColor }}
                      />
                    )}
                    {r.theirZone && <span>{r.theirZone}</span>}
                  </div>
                )}
              </dd>
              <dd className="m-0 flex items-center gap-1">
                {r.key !== 'avatar' && (
                  <button
                    type="button"
                    onClick={() => startEdit(r.key)}
                    className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-1.5 py-0.5 text-[11px] hover:bg-[var(--bg-hover)]"
                  >
                    <Pencil className="w-2.5 h-2.5" />
                    <span>Edit</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => useNickMetadataStore.getState().reset(networkId, nick, r.key)}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-1.5 py-0.5 text-[11px] hover:bg-[var(--bg-hover)]"
                >
                  <RotateCcw className="w-2.5 h-2.5" />
                  <span>{r.theirs ? 'Reset' : 'Remove'}</span>
                </button>
              </dd>
            </div>
          ))}
        </dl>
      )}

      {editing ? (
        <form onSubmit={handleSave} className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg-soft)] p-2.5 text-xs">
          {editing === 'display-name' && (
            <>
              <label className="block font-medium text-[var(--fg-muted)]">
                Private Display Name
              </label>
              <input
                type="text"
                autoFocus
                maxLength={NAME_MAX}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={`Custom name for ${nick}`}
                className="w-full rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--fg)]"
              />
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="submit"
                  disabled={!draft.trim()}
                  className="rounded bg-[var(--accent)] px-2.5 py-1 font-semibold text-white disabled:opacity-50"
                >
                  Save
                </button>
                {wire?.displayName && (
                  <button
                    type="button"
                    onClick={() => handleHide('display-name')}
                    className="rounded border border-[var(--border)] px-2.5 py-1 hover:bg-[var(--bg-hover)]"
                  >
                    Hide theirs
                  </button>
                )}
                <button
                  type="button"
                  onClick={cancel}
                  className="rounded border border-[var(--border)] px-2.5 py-1 hover:bg-[var(--bg-hover)]"
                >
                  Cancel
                </button>
              </div>
            </>
          )}

          {editing === 'avatar' && (
            <>
              <p className="text-[var(--fg-muted)] m-0">
                Hide {nick}’s avatar and show a generated tile instead.
              </p>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => handleHide('avatar')}
                  className="rounded bg-[var(--accent)] px-2.5 py-1 font-semibold text-white"
                >
                  Hide avatar
                </button>
                <button
                  type="button"
                  onClick={cancel}
                  className="rounded border border-[var(--border)] px-2.5 py-1 hover:bg-[var(--bg-hover)]"
                >
                  Cancel
                </button>
              </div>
            </>
          )}

          {editing === METADATA_COLOR_KEY && (
            <>
              <div className="font-medium text-[var(--fg-muted)]">Pick palette slot</div>
              <div className="flex flex-wrap gap-1.5" role="listbox" aria-label="Nick color">
                {palette.map((c, idx) => (
                  <button
                    key={`${idx}-${c}`}
                    type="button"
                    role="option"
                    aria-selected={idx === currentSlot}
                    title={`Color #${idx + 1} (${c})`}
                    onClick={() => handlePickSlot(idx)}
                    className={`w-6 h-6 rounded border ${
                      idx === currentSlot ? 'ring-2 ring-[var(--accent)] border-white' : 'border-[var(--border)]'
                    }`}
                    style={{ background: c }}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={cancel}
                className="rounded border border-[var(--border)] px-2.5 py-1 hover:bg-[var(--bg-hover)]"
              >
                Cancel
              </button>
            </>
          )}

          {editing === METADATA_TZ_KEY && (
            <>
              <label className="block font-medium text-[var(--fg-muted)]">Time zone</label>
              <input
                type="text"
                autoFocus
                list={zonesId}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Europe/Berlin"
                className="w-full rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--fg)]"
              />
              <datalist id={zonesId}>
                {zoneOptions.slice(0, 250).map((z) => (
                  <option key={z} value={z} />
                ))}
              </datalist>
              {draftZoneTime ? (
                <p className="text-[11px] text-[var(--fg-muted)] m-0">
                  {draftZoneTime} there{localTimeHere ? `, ${localTimeHere} here` : ''}
                </p>
              ) : draft.trim() ? (
                <p className="text-[11px] text-[var(--bad)] m-0">Unknown time zone.</p>
              ) : null}
              <div className="flex gap-1.5">
                <button
                  type="submit"
                  disabled={!draftZoneTime}
                  className="rounded bg-[var(--accent)] px-2.5 py-1 font-semibold text-white disabled:opacity-50"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={cancel}
                  className="rounded border border-[var(--border)] px-2.5 py-1 hover:bg-[var(--bg-hover)]"
                >
                  Cancel
                </button>
              </div>
            </>
          )}
        </form>
      ) : picking ? (
        <div className="flex items-center gap-2 text-xs">
          <select
            aria-label="Metadata field"
            defaultValue=""
            onChange={(e) => {
              const key = e.target.value as NickMetadataKey;
              if (key) startEdit(key);
            }}
            className="rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[var(--fg)]"
          >
            <option value="" disabled>
              Choose a field…
            </option>
            {addable.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setPicking(false)}
            className="inline-flex items-center rounded border border-[var(--border)] p-1 hover:bg-[var(--bg-hover)]"
            title="Cancel"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      ) : addable.length > 0 ? (
        <button
          type="button"
          data-add="metadata"
          onClick={() => setPicking(true)}
          className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2.5 py-1 text-[11px] hover:bg-[var(--bg-hover)]"
        >
          <Plus className="w-3 h-3" />
          <span>Override Metadata</span>
        </button>
      ) : null}
    </div>
  );
};
