// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Check,
  CheckSquare,
  Copy,
  Eye,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileText,
  FileVideo,
  Loader2,
  Plus,
  Search,
  Square,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AppModal } from './AppModal';
import {
  useUploadsStore,
  getCanInsert,
  subscribeCanInsert,
  type UploadItem,
  type UploadKind,
} from '../stores/uploads';
import { useAuthStore } from '../stores/auth';
import { useMediaViewerStore } from '../hooks/useMediaViewer';
import { resolveServerUrl } from '../api';
import { ACCEPTED_FILE_TYPES } from '../utils/uploaders';

interface UploadsModalProps {
  open: boolean;
  onClose: () => void;
}

const KIND_TABS: Array<{ id: UploadKind | null; label: string }> = [
  { id: null, label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Video' },
  { id: 'audio', label: 'Audio' },
  { id: 'text', label: 'Text' },
];

function KindIcon({ mime }: { mime: string | null }) {
  if (!mime) return <FileIcon size={28} />;
  if (mime.startsWith('video/')) return <FileVideo size={28} />;
  if (mime.startsWith('audio/')) return <FileAudio size={28} />;
  if (mime.startsWith('text/') || mime === 'application/json') return <FileText size={28} />;
  if (mime.includes('zip') || mime.includes('tar') || mime.includes('gzip') || mime.includes('7z')) {
    return <FileArchive size={28} />;
  }
  return <FileIcon size={28} />;
}

export const UploadsModal: React.FC<UploadsModalProps> = ({ open, onClose }) => {
  const recent = useUploadsStore((s) => s.recent);
  const loading = useUploadsStore((s) => s.loading);
  const hasMore = useUploadsStore((s) => s.hasMore);
  const listError = useUploadsStore((s) => s.listError);
  const query = useUploadsStore((s) => s.query);
  const kind = useUploadsStore((s) => s.kind);
  const favoritesOnly = useUploadsStore((s) => s.favoritesOnly);
  const current = useUploadsStore((s) => s.current);
  const failedMessage = useUploadsStore((s) => s.failedMessage);
  const canUpload = useAuthStore((s) => s.canUpload());
  const canInsert = useSyncExternalStore(subscribeCanInsert, getCanInsert, () => false);

  const [searchInput, setSearchInput] = useState(query);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [deleteFailedIds, setDeleteFailedIds] = useState<Record<number, boolean>>({});
  const [dragOver, setDragOver] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const anchorIdRef = useRef<number | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number; doing: string } | null>(null);
  const [bulkError, setBulkError] = useState('');
  const [failedBulk, setFailedBulk] = useState<number[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setSelecting(false);
      setSelectedIds(new Set());
      anchorIdRef.current = null;
      setBulkError('');
      setFailedBulk([]);
      return;
    }
    void useUploadsStore.getState().loadRecent();
  }, [open]);

  useEffect(() => {
    if (selectedIds.size === 0) return;
    const shown = new Set(recent.map((u) => u.id));
    let changed = false;
    const next = new Set<number>();
    for (const id of selectedIds) {
      if (shown.has(id)) next.add(id);
      else changed = true;
    }
    if (changed) setSelectedIds(next);
  }, [recent, selectedIds]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      if (searchInput !== useUploadsStore.getState().query) {
        void useUploadsStore.getState().setFilters({ query: searchInput });
      }
    }, 220);
    return () => clearTimeout(t);
  }, [searchInput, open]);

  const handleFiles = async (files: FileList | null) => {
    if (!files || !files.length) return;
    const file = files[0];
    try {
      await useUploadsStore.getState().upload(file, file.name, { insert: false });
    } catch {
      // handled by store failedMessage
    }
  };

  const handleCopy = async (item: UploadItem) => {
    try {
      await navigator.clipboard.writeText(item.url);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId((cur) => (cur === item.id ? null : cur)), 1500);
    } catch {
      /* ignore */
    }
  };

  const handleDelete = async (item: UploadItem) => {
    const canDelete = item.can_delete && !item.removed && !deleteFailedIds[item.id];
    if (canDelete) {
      try {
        await useUploadsStore.getState().remove(item.id);
      } catch {
        setDeleteFailedIds((m) => ({ ...m, [item.id]: true }));
      }
    } else {
      await useUploadsStore.getState().forget(item.id);
    }
  };

  const destroys = (u: UploadItem) => Boolean(u.can_delete && !u.removed && !deleteFailedIds[u.id]);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  const clearSelection = () => {
    setSelectedIds(new Set());
    anchorIdRef.current = null;
    setFailedBulk([]);
    setBulkError('');
  };

  const leaveSelecting = () => {
    setSelecting(false);
    clearSelection();
  };

  const handleToggleSelecting = () => {
    if (bulk) return;
    if (selecting) leaveSelecting();
    else {
      setSelecting(true);
      clearSelection();
    }
  };

  const handlePick = (e: React.MouseEvent, item: UploadItem) => {
    if (bulk) return;
    const next = new Set(selectedIds);
    const from = anchorIdRef.current == null ? -1 : recent.findIndex((r) => r.id === anchorIdRef.current);
    const to = recent.findIndex((r) => r.id === item.id);
    if (e.shiftKey && from >= 0 && to >= 0) {
      const on = !next.has(item.id);
      for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
        if (on) next.add(recent[i]!.id);
        else next.delete(recent[i]!.id);
      }
    } else if (!next.delete(item.id)) {
      next.add(item.id);
    }
    anchorIdRef.current = item.id;
    setSelectedIds(next);
  };

  const runBulk = async (
    rows: UploadItem[],
    act: (u: UploadItem) => Promise<unknown>,
    words: { doing: string; done: string },
  ) => {
    setBulk({ done: 0, total: rows.length, doing: words.doing });
    setBulkError('');
    setFailedBulk([]);
    const curSelected = new Set(selectedIds);
    const failed: UploadItem[] = [];
    const offerable: number[] = [];
    const reasons: string[] = [];
    let stopped = '';
    let left = 0;
    for (let i = 0; i < rows.length; i++) {
      const u = rows[i]!;
      try {
        await act(u);
        curSelected.delete(u.id);
        setSelectedIds(new Set(curSelected));
      } catch (err: any) {
        const reason = err?.message || 'failed';
        if (err?.status === 429) {
          stopped = reason;
          left = rows.length - i;
          break;
        }
        failed.push(u);
        if (!reasons.includes(reason)) reasons.push(reason);
        if (destroys(u) && err?.status !== 503) offerable.push(u.id);
      }
      setBulk({ done: i + 1, total: rows.length, doing: words.doing });
    }
    setBulk(null);
    const said: string[] = [];
    if (failed.length) {
      said.push(
        `${plural(failed.length, 'share', 'shares')} could not be ${words.done}: ${reasons.join('; ')}.`,
      );
    }
    if (left) {
      said.push(`Stopped with ${plural(left, 'share', 'shares')} not ${words.done}: ${stopped}.`);
    }
    const errText = said.join(' ');
    setBulkError(errText);
    setFailedBulk(offerable);
    if (curSelected.size === 0) {
      leaveSelecting();
      setBulkError(errText);
    }
  };

  const handleBulkDelete = async () => {
    if (bulk) return;
    const rows = recent.filter((u) => selectedIds.has(u.id));
    if (rows.length === 0) return;
    const files = rows.filter(destroys).length;
    const records = rows.length - files;
    const ask =
      files && records
        ? `Delete ${plural(files, 'file', 'files')} and remove ${plural(records, 'other', 'others')} from your uploads list? Deleted files are removed from storage.`
        : files
          ? `Delete ${plural(files, 'file', 'files')}? ${files === 1 ? 'It is' : 'They are'} removed from storage.`
          : `Remove ${plural(records, 'share', 'shares')} from your uploads list? The files stay where they are.`;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(ask)) {
      return;
    }
    await runBulk(
      rows,
      (u) => (destroys(u) ? useUploadsStore.getState().remove(u.id) : useUploadsStore.getState().forget(u.id)),
      files ? { doing: 'Deleting', done: 'deleted' } : { doing: 'Removing', done: 'removed' },
    );
  };

  const handleForgetFailed = async () => {
    if (bulk) return;
    const failedSet = new Set(failedBulk.filter((id) => selectedIds.has(id)));
    const rows = recent.filter((u) => failedSet.has(u.id));
    if (rows.length === 0) return;
    const ask = `Remove ${plural(rows.length, 'share', 'shares')} from your uploads list? The files stay where they are.`;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(ask)) {
      return;
    }
    await runBulk(
      rows,
      (u) => useUploadsStore.getState().forget(u.id),
      { doing: 'Removing', done: 'removed' },
    );
  };

  const failedTickedCount = failedBulk.filter((id) => selectedIds.has(id)).length;
  const allSelected = recent.length > 0 && recent.every((u) => selectedIds.has(u.id));
  const favoritesTruncated = useUploadsStore.getState().favoritesTruncated();

  return (
    <AppModal
      open={open}
      onClose={() => {
        if (!bulk) onClose();
      }}
      width="760px"
      title={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <span>Uploads</span>
          {canUpload && (
            <button
              type="button"
              disabled={!!current}
              onClick={() => fileInputRef.current?.click()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '5px 10px',
                borderRadius: '5px',
                border: '1px solid var(--border)',
                background: 'var(--accent)',
                color: '#000',
                fontWeight: 600,
                fontSize: '0.82em',
                cursor: current ? 'wait' : 'pointer',
              }}
            >
              <Upload size={14} />
              {current
                ? current.phase === 'processing'
                  ? current.destination === 'MP4' || current.destination === 'M4A'
                    ? `Converting to ${current.destination}...`
                    : 'Processing...'
                  : `Uploading ${current.progress}%`
                : 'Upload file'}
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPTED_FILE_TYPES}
            hidden
            onChange={(e) => {
              void handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      }
    >
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (canUpload) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (canUpload) void handleFiles(e.dataTransfer.files);
        }}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          minHeight: '360px',
          outline: dragOver ? '2px dashed var(--accent)' : 'none',
          borderRadius: '6px',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          <div
            style={{
              flex: '1 1 200px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              borderRadius: '5px',
              padding: '4px 8px',
            }}
          >
            <Search size={14} style={{ color: 'var(--fg-muted)' }} />
            <input
              type="text"
              value={searchInput}
              disabled={bulk !== null}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search filename..."
              style={{
                flex: 1,
                background: 'transparent',
                border: 'none',
                color: 'var(--fg)',
                outline: 'none',
                fontSize: '0.9em',
              }}
            />
            {searchInput && !bulk && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--fg-muted)',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                <X size={14} />
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={bulk !== null}
            onClick={() => void useUploadsStore.getState().setFilters({ favoritesOnly: !favoritesOnly })}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '5px 10px',
              borderRadius: '5px',
              border: '1px solid var(--border)',
              background: favoritesOnly ? 'var(--accent)' : 'var(--bg)',
              color: favoritesOnly ? '#000' : 'var(--fg)',
              cursor: bulk ? 'not-allowed' : 'pointer',
              fontSize: '0.85em',
              fontWeight: favoritesOnly ? 600 : 400,
            }}
          >
            <Star size={14} fill={favoritesOnly ? 'currentColor' : 'none'} />
            Starred
          </button>

          <button
            type="button"
            disabled={bulk !== null}
            aria-pressed={selecting}
            onClick={handleToggleSelecting}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '5px 10px',
              borderRadius: '5px',
              border: '1px solid var(--border)',
              background: selecting ? 'var(--accent)' : 'var(--bg)',
              color: selecting ? '#000' : 'var(--fg)',
              cursor: bulk ? 'not-allowed' : 'pointer',
              fontSize: '0.85em',
              fontWeight: selecting ? 600 : 400,
            }}
          >
            <CheckSquare size={14} />
            Select
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
          {KIND_TABS.map((tab) => {
            const active = kind === tab.id;
            return (
              <button
                key={tab.label}
                type="button"
                disabled={bulk !== null}
                onClick={() => void useUploadsStore.getState().setFilters({ kind: tab.id })}
                style={{
                  padding: '4px 10px',
                  borderRadius: '4px',
                  border: '1px solid var(--border)',
                  background: active ? 'var(--alt-bg)' : 'transparent',
                  color: active ? 'var(--fg)' : 'var(--fg-muted)',
                  fontWeight: active ? 600 : 400,
                  cursor: 'pointer',
                  fontSize: '0.82em',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {favoritesTruncated && (
          <div style={{ fontSize: '0.82em', color: 'var(--warn)' }}>
            Showing the 200 most recently starred uploads.
          </div>
        )}

        {failedMessage && (
          <div style={{ color: 'var(--bad)', fontSize: '0.9em' }}>{failedMessage}</div>
        )}
        {listError && <div style={{ color: 'var(--bad)', fontSize: '0.9em' }}>{listError}</div>}
        {bulkError && (
          <div style={{ color: 'var(--bad)', fontSize: '0.9em' }}>
            {bulkError}{' '}
            {failedTickedCount > 0 && (
              <button
                type="button"
                disabled={bulk !== null}
                onClick={() => void handleForgetFailed()}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--link)',
                  textDecoration: 'underline',
                  cursor: 'pointer',
                  padding: 0,
                  font: 'inherit',
                }}
              >
                Remove {failedTickedCount === 1 ? 'it' : 'them'} from the list instead
              </button>
            )}
          </div>
        )}

        {selecting && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '8px',
              padding: '6px 10px',
              borderRadius: '6px',
              border: '1px solid var(--border)',
              background: 'var(--bg)',
            }}
          >
            <span aria-live="polite" style={{ fontSize: '0.85em', color: 'var(--fg-muted)' }}>
              {selectedIds.size} selected
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <button
                type="button"
                disabled={bulk !== null || allSelected}
                onClick={() => setSelectedIds(new Set(recent.map((u) => u.id)))}
                style={{
                  padding: '4px 9px',
                  borderRadius: '4px',
                  border: '1px solid var(--border)',
                  background: 'var(--bg-soft)',
                  color: 'var(--fg)',
                  fontSize: '0.82em',
                  cursor: 'pointer',
                }}
              >
                Select all
              </button>
              <button
                type="button"
                disabled={bulk !== null || selectedIds.size === 0}
                onClick={() => void handleBulkDelete()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '4px 9px',
                  borderRadius: '4px',
                  border: '1px solid var(--bad)',
                  background: 'transparent',
                  color: 'var(--bad)',
                  fontSize: '0.82em',
                  fontWeight: 600,
                  cursor: bulk !== null || selectedIds.size === 0 ? 'not-allowed' : 'pointer',
                  opacity: selectedIds.size === 0 ? 0.5 : 1,
                }}
              >
                {bulk ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                <span>
                  {bulk
                    ? `${bulk.doing} ${Math.min(bulk.done + 1, bulk.total)} of ${bulk.total}`
                    : 'Delete'}
                </span>
              </button>
              <button
                type="button"
                disabled={bulk !== null}
                onClick={handleToggleSelecting}
                style={{
                  padding: '4px 9px',
                  borderRadius: '4px',
                  border: '1px solid var(--border)',
                  background: 'transparent',
                  color: 'var(--fg-muted)',
                  fontSize: '0.82em',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {!loading && recent.length === 0 && (
          <div style={{ padding: '40px 16px', textAlign: 'center', color: 'var(--fg-muted)' }}>
            No uploads found. {canUpload ? 'Drop a file here or click Upload file.' : ''}
          </div>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(152px, 1fr))',
            gap: '10px',
          }}
        >
          {recent.map((item) => {
            const thumb = item.thumbnail_url ? resolveServerUrl(item.thumbnail_url) : null;
            const isImage = item.mime?.startsWith('image/');
            const isVideo = item.mime?.startsWith('video/');
            const isAudio = item.mime?.startsWith('audio/');
            const canPreview = !item.removed && (isImage || isVideo || isAudio);
            const isDel = item.can_delete && !item.removed && !deleteFailedIds[item.id];
            const isPicked = selecting && selectedIds.has(item.id);
            return (
              <div
                key={item.id}
                onClick={(e) => {
                  if (selecting) handlePick(e, item);
                }}
                style={{
                  border: isPicked ? '1px solid var(--accent)' : '1px solid var(--border)',
                  outline: isPicked ? '1px solid var(--accent)' : 'none',
                  borderRadius: '6px',
                  background: 'var(--bg)',
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                  opacity: item.removed ? 0.55 : 1,
                  cursor: selecting ? 'pointer' : undefined,
                  userSelect: selecting ? 'none' : undefined,
                }}
              >
                <div
                  style={{
                    height: '104px',
                    background: 'var(--alt-bg)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    position: 'relative',
                    overflow: 'hidden',
                  }}
                >
                  {selecting && (
                    <div
                      style={{
                        position: 'absolute',
                        top: '5px',
                        left: '5px',
                        zIndex: 2,
                        color: isPicked ? 'var(--accent)' : '#fff',
                        background: 'rgba(0,0,0,0.55)',
                        borderRadius: '4px',
                        padding: '3px',
                        display: 'flex',
                      }}
                    >
                      {isPicked ? <CheckSquare size={14} /> : <Square size={14} />}
                    </div>
                  )}
                  {thumb && !item.removed ? (
                    <img
                      src={thumb}
                      alt={item.filename || ''}
                      loading="lazy"
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : (
                    <div style={{ color: 'var(--fg-muted)' }}>
                      <KindIcon mime={item.mime} />
                    </div>
                  )}
                  {!item.removed && !selecting && (
                    <button
                      type="button"
                      title={item.favorite ? 'Unstar' : 'Star'}
                      onClick={() => void useUploadsStore.getState().setFavorite(item.id, !item.favorite)}
                      style={{
                        position: 'absolute',
                        top: '5px',
                        right: '5px',
                        background: 'rgba(0,0,0,0.55)',
                        border: 'none',
                        borderRadius: '4px',
                        padding: '4px',
                        color: item.favorite ? 'var(--warn)' : '#fff',
                        cursor: 'pointer',
                        display: 'flex',
                      }}
                    >
                      <Star size={13} fill={item.favorite ? 'currentColor' : 'none'} />
                    </button>
                  )}
                </div>

                <div style={{ padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div
                    title={item.filename || item.url}
                    style={{
                      fontSize: '0.8em',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {item.removed ? '(removed)' : item.filename || 'upload'}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      gap: '4px',
                      justifyContent: 'space-between',
                      ...(selecting ? { pointerEvents: 'none', opacity: 0.45 } : {}),
                    }}
                  >
                    <div style={{ display: 'flex', gap: '4px' }}>
                      {canInsert && !item.removed && (
                        <button
                          type="button"
                          title="Insert URL into message"
                          onClick={() => {
                            useUploadsStore.getState().requestInsert(item.url);
                            onClose();
                          }}
                          style={{
                            padding: '3px 6px',
                            borderRadius: '4px',
                            border: '1px solid var(--border)',
                            background: 'var(--accent)',
                            color: '#000',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '3px',
                            fontSize: '0.75em',
                            fontWeight: 600,
                          }}
                        >
                          <Plus size={12} /> Insert
                        </button>
                      )}
                      {!item.removed && (
                        <button
                          type="button"
                          title="Copy URL"
                          onClick={() => void handleCopy(item)}
                          style={{
                            padding: '3px 6px',
                            borderRadius: '4px',
                            border: '1px solid var(--border)',
                            background: 'var(--bg-soft)',
                            color: 'var(--fg)',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                          }}
                        >
                          {copiedId === item.id ? <Check size={12} /> : <Copy size={12} />}
                        </button>
                      )}
                      {canPreview && (
                        <button
                          type="button"
                          title="Preview"
                          onClick={() =>
                            useMediaViewerStore.getState().open({
                              url: item.url,
                              kind: isImage ? 'image' : isVideo ? 'video' : 'audio',
                              filename: item.filename || undefined,
                              mime: item.mime || undefined,
                            })
                          }
                          style={{
                            padding: '3px 6px',
                            borderRadius: '4px',
                            border: '1px solid var(--border)',
                            background: 'var(--bg-soft)',
                            color: 'var(--fg)',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                          }}
                        >
                          <Eye size={12} />
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      title={isDel ? 'Delete file' : 'Remove from list'}
                      onClick={() => void handleDelete(item)}
                      style={{
                        padding: '3px 6px',
                        borderRadius: '4px',
                        border: '1px solid var(--border)',
                        background: 'transparent',
                        color: 'var(--bad)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {hasMore && (
          <div style={{ textAlign: 'center', paddingTop: '6px' }}>
            <button
              type="button"
              disabled={loading}
              onClick={() => void useUploadsStore.getState().loadMore()}
              style={{
                padding: '6px 14px',
                borderRadius: '5px',
                border: '1px solid var(--border)',
                background: 'var(--bg)',
                color: 'var(--fg)',
                cursor: 'pointer',
              }}
            >
              {loading ? 'Loading...' : 'Load more'}
            </button>
          </div>
        )}
      </div>
    </AppModal>
  );
};
