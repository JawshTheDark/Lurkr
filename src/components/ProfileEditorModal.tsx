// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Globe, ImageUp, Loader2, Trash2, UserPen } from 'lucide-react';
import { AppModal } from './AppModal';
import {
  METADATA_COLOR_KEY,
  METADATA_SUB_KEYS,
  METADATA_TZ_KEY,
  METADATA_VALUE_MAX_CHARS,
  METADATA_EXTRA_VALUE_MAX_CHARS,
  normalizeMetadataColor,
} from '../shared/metadataKeys';
import { ownMetadataRefusal } from '../lib/commands/metadata';
import { adaptNickColor } from '../lib/nickTheme';
import { resolveExternalHref } from '../lib/externalUrl';
import {
  clearOwnMetadata,
  fetchOwnMetadata,
  saveOwnMetadata,
  type OwnMetadata,
} from '../utils/ownMetadata';
import {
  deviceTimeZone,
  is12Hour,
  knownTimeZones,
  timeInTypedZone,
  zonesBut,
} from '../utils/timeZone';
import { useAuthStore } from '../stores/auth';
import { useConfigStore } from '../stores/config';
import { useDesktopUiStore } from '../stores/desktopUi';
import { useNetworksStore } from '../stores/networks';
import { useSettingsStore } from '../stores/settings';
import { useUploadsStore } from '../stores/uploads';

type Field = (typeof METADATA_SUB_KEYS)[number];
const FIELDS: readonly Field[] = METADATA_SUB_KEYS;

function blankForm(): Record<string, string> {
  return Object.fromEntries(FIELDS.map((f) => [f, '']));
}

function shownFromServer(data: OwnMetadata): Record<string, string> {
  const next = blankForm();
  for (const f of FIELDS) {
    next[f] = data.unset?.includes(f)
      ? ''
      : (data.values?.[f] ?? data.live?.[f] ?? '');
  }
  return next;
}

export const ProfileEditorModal: React.FC = () => {
  const networkId = useDesktopUiStore((s) => s.profileEditorNetworkId);
  const close = useDesktopUiStore((s) => s.closeProfileEditor);

  const networks = useNetworksStore((s) => s.networks);
  const netState = useNetworksStore((s) => (networkId != null ? s.states[networkId] : undefined));
  const configChecked = useConfigStore((s) => s.checked);
  const linkPreviews = useConfigStore((s) => s.features.linkPreviews);
  const canUpload = useAuthStore((s) => s.canUpload());
  const timeFormat = useSettingsStore((s) => s.effective('look.buffer.time_format')) as string;

  const [form, setForm] = useState<Record<string, string>>(blankForm);
  const [initial, setInitial] = useState<Record<string, string>>(blankForm);
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());
  const [savedAvatar, setSavedAvatar] = useState('');
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<{ url: string; thumb: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const zonesListId = useId();

  const network = useMemo(
    () => networks.find((n) => n.id === networkId) ?? null,
    [networks, networkId],
  );
  const otherNetworks = useMemo(
    () => networks.filter((n) => n.id !== networkId),
    [networks, networkId],
  );
  const refusal = useMemo(() => ownMetadataRefusal(netState), [netState]);
  const locked = Boolean(refusal) || loading;
  const allZones = useMemo(() => knownTimeZones(), []);
  const zoneOptions = useMemo(
    () => zonesBut(allZones, form[METADATA_TZ_KEY]),
    [allZones, form],
  );
  const deviceZone = useMemo(() => deviceTimeZone(), []);

  useEffect(() => {
    if (networkId == null) return;
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [networkId]);

  const applyServerData = (data: OwnMetadata) => {
    const next = shownFromServer(data);
    setSavedKeys(new Set([...Object.keys(data.values || {}), ...(data.unset || [])]));
    setInitial(next);
    setForm(next);
    setSavedAvatar(data.values?.avatar ?? '');
    setAvatarPreview(data.avatarPreview ?? null);
  };

  useEffect(() => {
    if (networkId == null) return;
    let active = true;
    setLoading(true);
    setError('');
    setUploaded(null);
    setForm(blankForm());
    setInitial(blankForm());
    fetchOwnMetadata(networkId)
      .then((data) => {
        if (active) applyServerData(data);
      })
      .catch((err) => {
        if (active) setError(`Couldn’t load your profile: ${(err as Error).message}`);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [networkId]);

  if (networkId == null) return null;

  const pickedColor = normalizeMetadataColor(form[METADATA_COLOR_KEY]);
  const adaptedColor = pickedColor ? adaptNickColor(pickedColor) : null;
  const zoneTime = timeInTypedZone(nowMs, form[METADATA_TZ_KEY], is12Hour(timeFormat));

  const touched = (f: string) => (form[f] || '').trim() !== (initial[f] || '');
  const invalid =
    (touched(METADATA_COLOR_KEY) && Boolean((form[METADATA_COLOR_KEY] || '').trim()) && !pickedColor) ||
    (touched(METADATA_TZ_KEY) && Boolean((form[METADATA_TZ_KEY] || '').trim()) && !zoneTime);

  const dirty = FIELDS.some((f) => (form[f] || '').trim() !== (initial[f] || ''));

  const previewUrl = (() => {
    const url = (form.avatar || '').trim();
    if (uploaded && url === uploaded.url) return resolveExternalHref(uploaded.thumb);
    if (url && url === savedAvatar && avatarPreview) return resolveExternalHref(avatarPreview);
    return null;
  })();

  const limitsText = (() => {
    const limits = netState?.metadataLimits;
    if (!limits || refusal) return '';
    const parts: string[] = [];
    if (limits.maxKeys) parts.push(`${limits.maxKeys} keys`);
    if (limits.maxValueBytes) parts.push(`${limits.maxValueBytes} bytes max value`);
    return parts.length ? `Server limits: ${parts.join(', ')}.` : '';
  })();

  const handleUploadAvatar = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    setError('');
    try {
      const result = await useUploadsStore.getState().upload(file, file.name, { avatar: true });
      if (!result) {
        setError('Another upload is currently running; wait until it finishes.');
        return;
      }
      setUploaded({
        url: result.url,
        thumb: result.thumbnail_url || `/api/uploads/${result.id}/thumb`,
      });
      setForm((prev) => ({ ...prev, avatar: result.url }));
    } catch (err) {
      setError(`Avatar upload failed: ${(err as Error).message}`);
    } finally {
      setUploading(false);
    }
  };

  const handleCopyFrom = async (otherIdStr: string) => {
    const otherId = Number(otherIdStr);
    if (!Number.isFinite(otherId) || otherId <= 0) return;
    setError('');
    try {
      const data = await fetchOwnMetadata(otherId);
      setForm((prev) => ({ ...prev, ...shownFromServer(data) }));
    } catch (err) {
      setError(`Couldn’t read that network’s profile: ${(err as Error).message}`);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dirty || invalid || refusal) return;
    const values: Record<string, string | null> = {};
    for (const f of FIELDS) {
      const typed = (form[f] || '').trim();
      const normalized =
        f === METADATA_COLOR_KEY && typed !== initial[f] && normalizeMetadataColor(typed)
          ? normalizeMetadataColor(typed)!
          : typed;
      if (normalized !== initial[f] || (normalized && !savedKeys.has(f))) {
        values[f] = normalized || null;
      }
    }
    setSaving(true);
    setError('');
    try {
      const updated = await saveOwnMetadata(networkId, values);
      applyServerData(updated);
      close();
    } catch (err) {
      setError((err as Error).message || 'Failed to save profile metadata.');
    } finally {
      setSaving(false);
    }
  };

  const handleClearAll = async () => {
    if (refusal || saving || loading) return;
    setSaving(true);
    setError('');
    try {
      await clearOwnMetadata(networkId);
      close();
    } catch (err) {
      setError((err as Error).message || 'Failed to clear profile metadata.');
    } finally {
      setSaving(false);
    }
  };

  const maxCharsFor = (f: string) => METADATA_VALUE_MAX_CHARS[f] ?? METADATA_EXTRA_VALUE_MAX_CHARS;

  return (
    <AppModal
      open={networkId !== null}
      onClose={close}
      title={
        <div className="flex items-center gap-2">
          <UserPen className="w-4 h-4 text-[var(--accent)]" />
          <span>IRCv3 Profile — {network?.name || `Network #${networkId}`}</span>
        </div>
      }
      maxWidth="max-w-lg"
    >
      <form onSubmit={(e) => void handleSave(e)} className="space-y-3 text-xs">
        {loading && (
          <div className="flex items-center gap-2 text-[var(--text-muted)] py-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Loading saved metadata…</span>
          </div>
        )}

        {refusal && (
          <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-3 py-2 text-[var(--warn)]">
            Profile editing unavailable: {refusal}.
          </div>
        )}

        <div>
          <label className="block font-medium text-[var(--text-secondary)] mb-1">Display name</label>
          <input
            type="text"
            disabled={locked}
            maxLength={maxCharsFor('display-name')}
            value={form['display-name'] || ''}
            onChange={(e) => setForm((p) => ({ ...p, 'display-name': e.target.value }))}
            placeholder="Optional formatted display name"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5"
          />
        </div>

        <div>
          <label className="block font-medium text-[var(--text-secondary)] mb-1">Avatar URL</label>
          <div className="flex items-center gap-2">
            {previewUrl && (
              <img
                src={previewUrl}
                alt=""
                className="w-8 h-8 rounded object-cover border border-[var(--border)] shrink-0"
              />
            )}
            <input
              type="url"
              disabled={locked}
              maxLength={maxCharsFor('avatar')}
              value={form.avatar || ''}
              onChange={(e) => setForm((p) => ({ ...p, avatar: e.target.value }))}
              placeholder="https://…/avatar.png"
              className="flex-1 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5"
            />
            <button
              type="button"
              disabled={locked || uploading || !canUpload}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50 shrink-0"
            >
              <ImageUp className="w-3.5 h-3.5" />
              <span>{uploading ? 'Uploading…' : 'Upload…'}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => void handleUploadAvatar(e)}
            />
          </div>
          {configChecked && !linkPreviews && (
            <p className="text-[11px] text-[var(--text-muted)] mt-1">
              To render external avatar images, your Lurker server needs <code>lurker-previews</code>.
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block font-medium text-[var(--text-secondary)] mb-1">Pronouns</label>
            <input
              type="text"
              disabled={locked}
              maxLength={maxCharsFor('pronouns')}
              value={form.pronouns || ''}
              onChange={(e) => setForm((p) => ({ ...p, pronouns: e.target.value }))}
              placeholder="e.g. they/them"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5"
            />
          </div>
          <div>
            <label className="block font-medium text-[var(--text-secondary)] mb-1">Homepage</label>
            <input
              type="url"
              disabled={locked}
              maxLength={maxCharsFor('homepage')}
              value={form.homepage || ''}
              onChange={(e) => setForm((p) => ({ ...p, homepage: e.target.value }))}
              placeholder="https://…"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5"
            />
          </div>
        </div>

        <div>
          <label className="block font-medium text-[var(--text-secondary)] mb-1">Status</label>
          <input
            type="text"
            disabled={locked}
            maxLength={maxCharsFor('status')}
            value={form.status || ''}
            onChange={(e) => setForm((p) => ({ ...p, status: e.target.value }))}
            placeholder="Short status line"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5"
          />
        </div>

        <div>
          <label className="block font-medium text-[var(--text-secondary)] mb-1">Nick color</label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              disabled={locked}
              value={pickedColor ?? '#78dce8'}
              onChange={(e) => setForm((p) => ({ ...p, [METADATA_COLOR_KEY]: e.target.value }))}
              aria-label="Pick nick color"
              className="h-8 w-10 cursor-pointer rounded border border-[var(--border)] bg-[var(--bg-primary)] p-0.5"
            />
            <input
              type="text"
              disabled={locked}
              maxLength={7}
              value={form[METADATA_COLOR_KEY] || ''}
              onChange={(e) => setForm((p) => ({ ...p, [METADATA_COLOR_KEY]: e.target.value }))}
              placeholder="#rrggbb"
              className="w-32 rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5 font-mono"
            />
            {pickedColor && adaptedColor && (
              <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                Shows as{' '}
                <span
                  className="inline-block w-3.5 h-3.5 rounded border border-[var(--border)]"
                  style={{ background: adaptedColor }}
                />{' '}
                <span className="font-semibold" style={{ color: adaptedColor }}>
                  {netState?.nick || network?.nick || 'preview'}
                </span>{' '}
                in this theme
              </span>
            )}
          </div>
          {(form[METADATA_COLOR_KEY] || '').trim() && !pickedColor && (
            <p className="text-[11px] text-[var(--bad)] mt-1">Not a color: use #rrggbb.</p>
          )}
        </div>

        <div>
          <label className="block font-medium text-[var(--text-secondary)] mb-1">Time zone</label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              disabled={locked}
              list={zonesListId}
              maxLength={maxCharsFor(METADATA_TZ_KEY)}
              value={form[METADATA_TZ_KEY] || ''}
              onChange={(e) => setForm((p) => ({ ...p, [METADATA_TZ_KEY]: e.target.value }))}
              placeholder="Europe/Berlin"
              className="flex-1 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5"
            />
            <button
              type="button"
              disabled={locked || !deviceZone}
              onClick={() =>
                deviceZone && setForm((p) => ({ ...p, [METADATA_TZ_KEY]: deviceZone }))
              }
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50 shrink-0"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>Use this device’s</span>
            </button>
          </div>
          <datalist id={zonesListId}>
            {zoneOptions.slice(0, 250).map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
          {zoneTime ? (
            <p className="text-[11px] text-[var(--text-muted)] mt-1">{zoneTime} there now.</p>
          ) : (form[METADATA_TZ_KEY] || '').trim() ? (
            <p className="text-[11px] text-[var(--bad)] mt-1">
              Not an IANA time zone this runtime recognizes.
            </p>
          ) : null}
        </div>

        {otherNetworks.length > 0 && (
          <div>
            <label className="block font-medium text-[var(--text-secondary)] mb-1">Copy from</label>
            <select
              disabled={locked}
              value=""
              onChange={(e) => void handleCopyFrom(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5"
            >
              <option value="" disabled>
                another network…
              </option>
              {otherNetworks.map((net) => (
                <option key={net.id} value={String(net.id)}>
                  {net.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {limitsText && <p className="text-[11px] text-[var(--text-muted)]">{limitsText}</p>}
        {error && <p className="text-[11px] text-[var(--bad)]">{error}</p>}

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
          <button
            type="button"
            disabled={Boolean(refusal) || saving || loading}
            onClick={() => void handleClearAll()}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--bad)]/40 px-2.5 py-1.5 text-[var(--bad)] hover:bg-red-500/10 disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear All</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={close}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 hover:bg-[var(--bg-hover)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!dirty || invalid || Boolean(refusal) || saving || uploading}
              className="rounded-lg bg-[var(--accent)] px-3 py-1.5 font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </form>
    </AppModal>
  );
};
