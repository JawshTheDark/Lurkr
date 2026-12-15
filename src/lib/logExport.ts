// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { api, type ApiError } from '../api';
import { useDataExportStore, type ClientExportJob } from '../stores/dataExport';

export type LogExportRequest =
  | { scope: 'buffer'; bufferId: number }
  | { scope: 'network'; networkId: number }
  | { scope: 'all' };

export type LogExportStart =
  | { job: ClientExportJob }
  | { busy: ClientExportJob }
  | { empty: true };

export async function startLogExport(request: LogExportRequest): Promise<LogExportStart> {
  const store = useDataExportStore.getState();
  try {
    const res = await api<{ job: ClientExportJob; alreadyRunning: boolean }>('/api/exports/logs', {
      method: 'POST',
      body: request,
    });
    store.applyLogs(res.job);
    return res.alreadyRunning ? { busy: res.job } : { job: res.job };
  } catch (err) {
    const status = (err as ApiError).status;
    if (status === 404 || status === 409) return { empty: true };
    throw err;
  }
}

export function logExportSettled(id: number | string): Promise<ClientExportJob> {
  return new Promise((resolve) => {
    const check = (job: ClientExportJob | null): boolean => {
      if (!job || Number(job.id) < Number(id)) return false;
      if (job.id === id && job.status !== 'done' && job.status !== 'error') return false;
      resolve(job);
      return true;
    };
    if (check(useDataExportStore.getState().logJob)) return;
    const unsub = useDataExportStore.subscribe((state) => {
      if (check(state.logJob)) unsub();
    });
  });
}

export function exportDownloadUrl(id: number | string): string {
  return `/api/exports/${id}/download`;
}

export function downloadExport(id: number | string): void {
  const a = document.createElement('a');
  a.href = exportDownloadUrl(id);
  a.download = '';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
