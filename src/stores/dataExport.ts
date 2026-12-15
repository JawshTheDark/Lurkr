// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { api } from '../api';
import { uploadInChunks } from '../lib/chunkedUpload';

export interface ClientExportJob {
  id: number | string;
  status: 'pending' | 'running' | 'done' | 'error' | 'failed';
  kind?: 'account' | 'logs';
  scope?: 'buffer' | 'network' | 'all' | null;
  scopeLabel?: string | null;
  includeMessages?: boolean;
  total?: number;
  processed?: number;
  filename?: string | null;
  byteSize?: number | null;
  progress?: number;
  downloadUrl?: string;
  error?: string | null;
  createdAt?: string | null;
  expiresAt?: string | null;
  downloadable?: boolean;
}

export type ExportJob = ClientExportJob;

const inFlight = (job: ClientExportJob | null): boolean =>
  job?.status === 'pending' || job?.status === 'running';

function supersedes(next: ClientExportJob | null, held: ClientExportJob | null): boolean {
  if (!next || !held) return true;
  if (next.id !== held.id) {
    if (typeof next.id === 'number' && typeof held.id === 'number') {
      return next.id > held.id;
    }
    return true;
  }
  if (!inFlight(held)) return !inFlight(next);
  if (typeof next.processed === 'number' && typeof held.processed === 'number') {
    return !inFlight(next) || next.processed >= held.processed;
  }
  return true;
}

interface DataExportState {
  job: ClientExportJob | null;
  logJob: ClientExportJob | null;
  importing: boolean;
  importProgress: number;
  importError: string;
  importResult: unknown | null;
  startExport: () => Promise<ClientExportJob>;
  apply: (job: ClientExportJob | null) => void;
  applyFrame: (frame: ClientExportJob) => void;
  applyLogs: (job: ClientExportJob | null) => void;
  resync: () => Promise<void>;
  importArchive: (file: File) => Promise<unknown>;
  clear: () => void;
  reset: () => void;
}

export const useDataExportStore = create<DataExportState>((set, get) => ({
  job: null,
  logJob: null,
  importing: false,
  importProgress: 0,
  importError: '',
  importResult: null,
  startExport: async () => {
    const { job } = await api<{ job: ClientExportJob }>('/api/exports', { method: 'POST' });
    get().apply(job);
    return job;
  },
  apply: (job) =>
    set((s) => (supersedes(job, s.job) ? { job } : s)),
  applyFrame: (frame) => get().apply(frame),
  applyLogs: (job) =>
    set((s) => (supersedes(job, s.logJob) ? { logJob: job } : s)),
  resync: async () => {
    const slots: Array<{
      held: ClientExportJob | null;
      url: string;
      apply: (job: ClientExportJob | null) => void;
    }> = [
      { held: get().job, url: '/api/exports/latest', apply: (j) => get().apply(j) },
      { held: get().logJob, url: '/api/exports/logs/latest', apply: (j) => get().applyLogs(j) },
    ];
    for (const { held, url, apply } of slots) {
      if (!inFlight(held)) continue;
      try {
        const res = await api<{ job: ClientExportJob | null }>(url);
        if (res.job) apply(res.job);
      } catch {
        /* ignore; next snapshot asks again */
      }
    }
  },
  importArchive: async (file) => {
    set({ importing: true, importProgress: 0, importError: '', importResult: null });
    try {
      const result = await uploadInChunks(file, {
        purpose: 'import',
        filename: file.name,
        onProgress: (pct) => set({ importProgress: pct }),
      });
      set({ importResult: result });
      return result;
    } catch (err: any) {
      set({ importError: err?.message || 'import failed' });
      throw err;
    } finally {
      set({ importing: false });
    }
  },
  clear: () => set({ job: null, logJob: null }),
  reset: () =>
    set({
      job: null,
      logJob: null,
      importing: false,
      importProgress: 0,
      importError: '',
      importResult: null,
    }),
}));
