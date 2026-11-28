// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Globe,
  KeyRound,
  RefreshCw,
  Search,
  Server,
  Shield,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { AppModal } from './AppModal';
import { api } from '../api';
import { partsFromPem } from '../shared/clientCertPem';
import { isProxyProblem, parseProxyUrl, validateProxy } from '../shared/proxy';
import { useConfigStore } from '../stores/config';
import {
  useNetworksStore,
  type ClientCertDigest,
  type ClientCertInfo,
  type Network,
} from '../stores/networks';
import { useNetworkPresetsStore } from '../stores/recentBuffers';
import { useToastsStore } from '../stores/toasts';
import {
  builtinNetworks as BUILTIN_NETWORKS,
  builtinNetworkTags as BUILTIN_TAGS,
  FALLBACK_CHANNEL,
  LURKER_CHANNEL,
  suggestedChannels,
  type NetworkPreset,
} from '../utils/builtinNetworks';
import { copyTextToClipboard } from '../utils/clipboard';
import { downloadTextFile } from '../utils/download';

interface NetworkModalProps {
  open: boolean;
  editingNetwork?: Network | null;
  onClose: () => void;
}

function readBoolField(obj: Record<string, unknown>, snake: string, camel: string, def: boolean): boolean {
  if (typeof obj[snake] === 'boolean') return obj[snake] as boolean;
  if (typeof obj[camel] === 'boolean') return obj[camel] as boolean;
  return def;
}

export const NetworkModal: React.FC<NetworkModalProps> = ({
  open,
  editingNetwork,
  onClose,
}) => {
  const isEdit = !!editingNetwork;
  const instancePresets = useNetworkPresetsStore((s) => s.presets);
  const allowUserDefined = useNetworkPresetsStore((s) => s.allowUserDefined);
  const isHostedEdition = useConfigStore((s) => s.edition === 'node');

  const [showPresets, setShowPresets] = useState(!isEdit);
  const [presetQuery, setPresetQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState<string>('all');
  const [pickedPreset, setPickedPreset] = useState<NetworkPreset | null>(null);

  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(6697);
  const [tls, setTls] = useState(true);
  const [trustedCertificates, setTrustedCertificates] = useState(true);
  const [nick, setNick] = useState('');
  const [username, setUsername] = useState('');
  const [realname, setRealname] = useState('');
  const [saslAccount, setSaslAccount] = useState('');
  const [saslPassword, setSaslPassword] = useState('');
  const [clearSaslPassword, setClearSaslPassword] = useState(false);
  const [serverPassword, setServerPassword] = useState('');
  const [clearServerPassword, setClearServerPassword] = useState(false);
  const [defaultChannel, setDefaultChannel] = useState('');
  const [autoconnect, setAutoconnect] = useState(true);
  const [floodProtection, setFloodProtection] = useState(true);
  const [connectCommands, setConnectCommands] = useState('');

  // Client certificate (CertFP)
  const [cert, setCert] = useState<ClientCertInfo | null>(null);
  const [generateClientCert, setGenerateClientCert] = useState(false);
  const [clientCertPem, setClientCertPem] = useState('');
  const [clientKeyPem, setClientKeyPem] = useState('');
  const [certBusy, setCertBusy] = useState(false);
  const [certError, setCertError] = useState('');
  const certFileRef = useRef<HTMLInputElement | null>(null);

  // Proxy settings
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [proxyType, setProxyType] = useState<'socks5' | 'http'>('socks5');
  const [proxyHost, setProxyHost] = useState('');
  const [proxyPort, setProxyPort] = useState<string>('');
  const [proxyUsername, setProxyUsername] = useState('');
  const [proxyPassword, setProxyPassword] = useState('');
  const [clearProxyPassword, setClearProxyPassword] = useState(false);
  const [proxyUrlPaste, setProxyUrlPaste] = useState('');

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setCertError('');
    setProxyUrlPaste('');
    void useNetworkPresetsStore.getState().fetchAll();

    if (editingNetwork) {
      const raw = editingNetwork as Record<string, unknown>;
      setShowPresets(false);
      setPickedPreset(null);
      setName(String(editingNetwork.name || ''));
      setHost(String(editingNetwork.host || ''));
      setPort(Number(editingNetwork.port || 6697));
      setTls(Boolean(editingNetwork.tls ?? true));
      setTrustedCertificates(
        readBoolField(raw, 'trusted_certificates', 'rejectUnauthorized', true),
      );
      setNick(String(editingNetwork.nick || ''));
      setUsername(String(editingNetwork.username || ''));
      setRealname(String(editingNetwork.realname || ''));
      setSaslAccount(String(editingNetwork.sasl_account ?? raw.saslUsername ?? ''));
      setSaslPassword('');
      setClearSaslPassword(false);
      setServerPassword('');
      setClearServerPassword(false);
      setDefaultChannel(String(editingNetwork.default_channel || ''));
      setAutoconnect(readBoolField(raw, 'autoconnect', 'autoConnect', true));
      setFloodProtection(readBoolField(raw, 'flood_protection', 'floodProtection', true));
      setConnectCommands(String(editingNetwork.connect_commands || ''));

      const existingCert = (editingNetwork.client_cert ?? null) as ClientCertInfo | null;
      setCert(existingCert);
      setGenerateClientCert(false);
      setClientCertPem('');
      setClientKeyPem('');

      const p = editingNetwork.proxy;
      setProxyEnabled(Boolean(p?.enabled));
      setProxyType(p?.type === 'http' ? 'http' : 'socks5');
      setProxyHost(p?.host ?? '');
      setProxyPort(p?.port ? String(p.port) : '');
      setProxyUsername(p?.username ?? '');
      setProxyPassword('');
      setClearProxyPassword(false);

      const hasAdvanced = Boolean(
        editingNetwork.has_password ||
          editingNetwork.connect_commands ||
          existingCert ||
          p?.enabled ||
          raw.trusted_certificates === false ||
          raw.flood_protection === false,
      );
      setShowAdvanced(hasAdvanced);
    } else {
      setShowPresets(true);
      setPresetQuery('');
      setSelectedTag('all');
      setPickedPreset(null);
      setName('');
      setHost('');
      setPort(6697);
      setTls(true);
      setTrustedCertificates(true);
      setNick('');
      setUsername('');
      setRealname('');
      setSaslAccount('');
      setSaslPassword('');
      setClearSaslPassword(false);
      setServerPassword('');
      setClearServerPassword(false);
      setDefaultChannel(LURKER_CHANNEL);
      setAutoconnect(true);
      setFloodProtection(true);
      setConnectCommands('');
      setCert(null);
      setGenerateClientCert(false);
      setClientCertPem('');
      setClientKeyPem('');
      setProxyEnabled(false);
      setProxyType('socks5');
      setProxyHost('');
      setProxyPort('');
      setProxyUsername('');
      setProxyPassword('');
      setClearProxyPassword(false);
      setShowAdvanced(false);
    }
  }, [open, editingNetwork]);

  const allPresets = useMemo<NetworkPreset[]>(() => {
    const merged: NetworkPreset[] = [...instancePresets];
    for (const b of BUILTIN_NETWORKS) {
      merged.push(b);
    }
    return merged;
  }, [instancePresets]);

  const availableTags = useMemo(() => {
    const extra = new Set<string>(BUILTIN_TAGS);
    for (const p of instancePresets) {
      for (const t of p.tags || []) extra.add(t);
    }
    return Array.from(extra).sort();
  }, [instancePresets]);

  const filteredBuiltins = useMemo(() => {
    const q = presetQuery.trim().toLowerCase();
    return allPresets.filter((b) => {
      if (selectedTag !== 'all' && !(b.tags || []).includes(selectedTag)) return false;
      if (!q) return true;
      return (
        b.name.toLowerCase().includes(q) ||
        b.host.toLowerCase().includes(q) ||
        (b.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [allPresets, presetQuery, selectedTag]);

  const applyPreset = (b: NetworkPreset) => {
    setPickedPreset(b);
    setName(b.name);
    setHost(b.host);
    setPort(b.port);
    setTls(b.tls);
    const suggested = suggestedChannels(b);
    setDefaultChannel(suggested.length ? suggested.join(', ') : FALLBACK_CHANNEL);
    setShowPresets(false);
  };

  const proxyPortValue = (): number => {
    const parsed = Number(proxyPort);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) return parsed;
    return proxyType === 'http' ? 3128 : 1080;
  };

  const buildProxyPatch = (): Record<string, unknown> => {
    const before = editingNetwork?.proxy;
    const patch: Record<string, unknown> = {};
    if (proxyEnabled !== Boolean(before?.enabled)) patch.proxy_enabled = proxyEnabled;
    if ((proxyEnabled && !before?.enabled) || proxyType !== (before?.type ?? 'socks5')) {
      patch.proxy_type = proxyType;
    }
    if (proxyHost.trim() !== (before?.host ?? '')) patch.proxy_host = proxyHost.trim();
    if ((before || proxyEnabled) && proxyPortValue() !== before?.port) {
      patch.proxy_port = proxyPortValue();
    }
    if (proxyUsername.trim() !== (before?.username ?? '')) {
      patch.proxy_username = proxyUsername.trim();
    }
    if (proxyPassword) patch.proxy_password = proxyPassword;
    else if (clearProxyPassword) patch.proxy_password = '';
    return patch;
  };

  const handleParseProxyUrl = () => {
    const res = parseProxyUrl(proxyUrlPaste);
    if (isProxyProblem(res)) {
      setError(res.error);
      return;
    }
    setError('');
    setProxyEnabled(true);
    setProxyType(res.type);
    setProxyHost(res.host);
    setProxyPort(String(res.port));
    setProxyUsername(res.username ?? '');
    if (res.password) {
      setProxyPassword(res.password);
      setClearProxyPassword(false);
    }
    setProxyUrlPaste('');
  };

  const runCertAction = async (fn: () => Promise<void>) => {
    setCertBusy(true);
    setCertError('');
    try {
      await fn();
    } catch (err: any) {
      setCertError(err?.data?.error || err?.message || 'Certificate update failed');
    } finally {
      setCertBusy(false);
    }
  };

  const handleGenerateCert = async () => {
    if (!isEdit) {
      setGenerateClientCert(true);
      setClientCertPem('');
      setClientKeyPem('');
      setCertError('');
      return;
    }
    await runCertAction(async () => {
      const digest = await useNetworksStore
        .getState()
        .attachCertificate(editingNetwork!.id, { mode: 'generate' });
      setCert(digest);
    });
  };

  const handleImportCertFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;
    setCertError('');
    const text = (await Promise.all(files.map((f) => f.text()))).join('\n');
    const parts = partsFromPem(text);
    if (!parts.cert && !parts.key) {
      setCertError("That file doesn't contain a certificate or private key.");
      return;
    }
    if (!parts.cert || !parts.key) {
      setCertError(
        parts.cert
          ? 'Missing private key — pick a combined .pem or select both .crt and .key files.'
          : 'Missing certificate — pick a combined .pem or select both .crt and .key files.',
      );
      return;
    }
    if (!isEdit) {
      setClientCertPem(parts.cert);
      setClientKeyPem(parts.key);
      setGenerateClientCert(false);
      return;
    }
    await runCertAction(async () => {
      const digest = await useNetworksStore.getState().attachCertificate(editingNetwork!.id, {
        mode: 'import',
        cert: parts.cert,
        key: parts.key,
      });
      setCert(digest);
    });
  };

  const handleRemoveCert = async () => {
    if (!isEdit) {
      setGenerateClientCert(false);
      setClientCertPem('');
      setClientKeyPem('');
      setCertError('');
      return;
    }
    await runCertAction(async () => {
      await useNetworksStore.getState().removeCertificate(editingNetwork!.id);
      setCert(null);
    });
  };

  const handleDownloadCert = async () => {
    if (!editingNetwork) return;
    await runCertAction(async () => {
      const pem = await api<string>(`/api/networks/${editingNetwork.id}/certificate/export`);
      if (typeof pem !== 'string' || !pem.trim()) {
        throw new Error('Empty certificate response from server');
      }
      downloadTextFile(
        `lurker-${editingNetwork.id}-client.pem`,
        pem,
        'application/x-pem-file',
      );
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (proxyEnabled) {
      const check = validateProxy({
        type: proxyType,
        host: proxyHost,
        port: proxyPortValue(),
        username: proxyUsername,
        password: proxyPassword || (editingNetwork?.proxy?.has_password && !clearProxyPassword ? 'kept' : ''),
      });
      if (isProxyProblem(check)) {
        setError(check.error);
        setShowAdvanced(true);
        return;
      }
    }

    setSaving(true);
    setError('');
    try {
      if (isEdit && editingNetwork) {
        const patch: Record<string, unknown> = {
          name: name.trim(),
          host: host.trim(),
          port: Number(port) || (tls ? 6697 : 6667),
          tls,
          trusted_certificates: trustedCertificates,
          nick: nick.trim(),
          username: username.trim(),
          realname: realname.trim(),
          sasl_account: saslAccount.trim(),
          autoconnect,
          flood_protection: floodProtection,
          connect_commands: connectCommands,
        };
        if (defaultChannel.trim() || editingNetwork.default_channel) {
          patch.default_channel = defaultChannel.trim();
        }
        if (serverPassword) patch.server_password = serverPassword;
        else if (clearServerPassword) patch.server_password = '';
        if (saslPassword) patch.sasl_password = saslPassword;
        else if (clearSaslPassword) patch.sasl_password = '';
        Object.assign(patch, buildProxyPatch());

        await useNetworksStore.getState().update(editingNetwork.id, patch);
        useToastsStore.getState().push(`Updated ${name.trim()}`, 'success');
      } else {
        const createPayload: Record<string, unknown> = {
          name: name.trim(),
          host: host.trim(),
          port: Number(port) || (tls ? 6697 : 6667),
          tls,
          trusted_certificates: trustedCertificates,
          nick: nick.trim(),
          username: username.trim() || undefined,
          realname: realname.trim() || undefined,
          sasl_account: saslAccount.trim() || undefined,
          sasl_password: saslPassword || undefined,
          server_password: serverPassword || undefined,
          default_channel: defaultChannel.trim() || undefined,
          autoconnect,
          flood_protection: floodProtection,
          connect_commands: connectCommands.trim() || undefined,
          ...(generateClientCert ? { generate_client_cert: true } : {}),
          ...(clientCertPem && clientKeyPem
            ? { client_cert: clientCertPem, client_key: clientKeyPem }
            : {}),
          ...(proxyEnabled
            ? {
                proxy_enabled: true,
                proxy_type: proxyType,
                proxy_host: proxyHost.trim(),
                proxy_port: proxyPortValue(),
                proxy_username: proxyUsername.trim() || undefined,
                proxy_password: proxyPassword || undefined,
              }
            : {}),
        };
        await useNetworksStore.getState().create(createPayload);
        useToastsStore.getState().push(`Added ${name.trim()}`, 'success');
      }
      onClose();
    } catch (err: any) {
      setError(err?.data?.error || err?.message || 'Failed to save network');
    } finally {
      setSaving(false);
    }
  };

  const handleReconnect = async () => {
    if (!editingNetwork) return;
    setSaving(true);
    setError('');
    try {
      await useNetworksStore.getState().reconnect(editingNetwork.id);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to reconnect');
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingNetwork) return;
    if (
      !window.confirm(
        `Delete network "${editingNetwork.name}"? This disconnects and removes its history.`,
      )
    ) {
      return;
    }
    setSaving(true);
    try {
      await useNetworksStore.getState().remove(editingNetwork.id);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to delete');
      setSaving(false);
    }
  };

  const certUnusable = Boolean(cert && 'unusable' in cert);
  const certDigest: ClientCertDigest | null =
    cert && !('unusable' in cert) ? (cert as ClientCertDigest) : null;
  const certAttachedOnEdit = Boolean(isEdit && cert);
  const showSaslHint = Boolean(
    pickedPreset?.saslLikelyRequired && (pickedPreset.isInstance || isHostedEdition),
  );

  return (
    <AppModal
      open={open}
      onClose={onClose}
      title={isEdit ? `Edit ${editingNetwork?.name}` : 'Add IRC Network'}
      maxWidth="max-w-xl"
    >
      {!isEdit && showPresets ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={presetQuery}
                onChange={(e) => setPresetQuery(e.target.value)}
                placeholder="Search networks..."
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] pl-8 pr-3 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            {allowUserDefined && (
              <button
                type="button"
                onClick={() => {
                  setPickedPreset(null);
                  setDefaultChannel(LURKER_CHANNEL);
                  setShowPresets(false);
                }}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                Enter Manually
              </button>
            )}
          </div>

          {!allowUserDefined && (
            <p className="text-[11px] text-[var(--text-muted)] m-0">
              This Lurker instance restricts new connections to administrator-approved presets.
            </p>
          )}

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedTag('all')}
              className={`rounded-full px-2.5 py-0.5 text-xs ${
                selectedTag === 'all'
                  ? 'bg-[var(--accent)] text-white'
                  : 'bg-[var(--bg-primary)] text-[var(--text-secondary)] border border-[var(--border)]'
              }`}
            >
              All
            </button>
            {availableTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setSelectedTag(tag)}
                className={`rounded-full px-2.5 py-0.5 text-xs ${
                  selectedTag === tag
                    ? 'bg-[var(--accent)] text-white'
                    : 'bg-[var(--bg-primary)] text-[var(--text-secondary)] border border-[var(--border)]'
                }`}
              >
                {tag}
              </button>
            ))}
          </div>

          <div className="max-h-72 overflow-y-auto space-y-1.5 pr-1">
            {filteredBuiltins.map((b, i) => (
              <button
                key={b.instanceId ? `inst-${b.instanceId}` : `${b.host}-${b.port}-${i}`}
                type="button"
                onClick={() => applyPreset(b)}
                className="w-full flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-2 text-left hover:border-[var(--accent)]"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-medium text-sm text-[var(--text-primary)]">
                    <Server className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="truncate">{b.name}</span>
                    {b.isInstance && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-400">
                        Recommended
                      </span>
                    )}
                    {b.saslLikelyRequired && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-400">
                        SASL
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[var(--text-muted)] truncate">
                    {b.host}:{b.port} {b.tls ? '(TLS)' : ''}
                  </div>
                </div>
                {b.users != null && (
                  <span className="text-xs text-[var(--text-muted)] shrink-0">
                    ~{b.users.toLocaleString()} users
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3 text-xs">
          {error && (
            <div className="rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-400">
              {error}
            </div>
          )}

          {Boolean(editingNetwork?.blocked) && (
            <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs text-amber-300 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>
                This network is currently blocked by instance host or proxy policy and cannot connect.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">
                Network Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Libera.Chat"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5 text-sm text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">
                Nickname
              </label>
              <input
                type="text"
                required
                value={nick}
                onChange={(e) => setNick(e.target.value)}
                placeholder="yournick"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5 text-sm text-[var(--text-primary)]"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="block font-medium text-[var(--text-secondary)] mb-1">
                Server Host
              </label>
              <input
                type="text"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="irc.libera.chat"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5 text-sm text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">
                Port
              </label>
              <input
                type="number"
                required
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5 text-sm text-[var(--text-primary)]"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-4 text-xs text-[var(--text-secondary)]">
            <label
              className={`flex items-center gap-1.5 ${certAttachedOnEdit ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'}`}
              title={
                certAttachedOnEdit
                  ? 'Remove attached client certificate before disabling TLS'
                  : undefined
              }
            >
              <input
                type="checkbox"
                checked={tls}
                disabled={certAttachedOnEdit}
                onChange={(e) => {
                  const nextTls = e.target.checked;
                  setTls(nextTls);
                  if (port === 6667 && nextTls) setPort(6697);
                  if (port === 6697 && !nextTls) setPort(6667);
                }}
              />
              <Shield className="w-3.5 h-3.5 text-[var(--accent)]" /> Use TLS / SSL
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={autoconnect}
                onChange={(e) => setAutoconnect(e.target.checked)}
              />
              Reconnect automatically
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">
                Username / Ident
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Optional (defaults to nick)"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">
                Real Name (GECOS)
              </label>
              <input
                type="text"
                value={realname}
                onChange={(e) => setRealname(e.target.value)}
                placeholder="Optional"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium text-[var(--text-secondary)] mb-1">
              Default Channel(s)
            </label>
            <input
              type="text"
              value={defaultChannel}
              onChange={(e) => setDefaultChannel(e.target.value)}
              placeholder="#lurker, #chat"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-1.5"
            />
          </div>

          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                <KeyRound className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>SASL Authentication {showSaslHint ? '(recommended here)' : '(optional)'}</span>
              </div>
              {isEdit && editingNetwork?.has_sasl_password && (
                <button
                  type="button"
                  onClick={() => {
                    const next = !clearSaslPassword;
                    setClearSaslPassword(next);
                    if (next) setSaslPassword('');
                  }}
                  className="text-[11px] text-[var(--accent)] hover:underline"
                >
                  {clearSaslPassword ? 'Keep saved password' : 'Clear saved password'}
                </button>
              )}
            </div>
            {showSaslHint && (
              <p className="text-[11px] text-amber-300 m-0">
                This network often requires SASL from shared or cloud IPs.
              </p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={saslAccount}
                onChange={(e) => setSaslAccount(e.target.value)}
                placeholder="SASL account name"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-1.5"
              />
              <input
                type="password"
                disabled={clearSaslPassword}
                value={saslPassword}
                onChange={(e) => setSaslPassword(e.target.value)}
                placeholder={
                  clearSaslPassword
                    ? '(will be cleared)'
                    : isEdit && editingNetwork?.has_sasl_password
                      ? '(saved — type to replace)'
                      : 'SASL password'
                }
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-1.5"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
          >
            {showAdvanced ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <span>Advanced Options (Server Password, Connect Commands, CertFP, Proxy, Flood)</span>
          </button>

          {showAdvanced && (
            <div className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] p-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-medium text-[var(--text-secondary)]">
                    Server Password (optional)
                  </label>
                  {isEdit && editingNetwork?.has_password && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = !clearServerPassword;
                        setClearServerPassword(next);
                        if (next) setServerPassword('');
                      }}
                      className="text-[11px] text-[var(--accent)] hover:underline"
                    >
                      {clearServerPassword ? 'Keep saved' : 'Clear saved'}
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  disabled={clearServerPassword}
                  value={serverPassword}
                  onChange={(e) => setServerPassword(e.target.value)}
                  placeholder={
                    clearServerPassword
                      ? '(will be cleared)'
                      : isEdit && editingNetwork?.has_password
                        ? '(saved — type to replace)'
                        : 'Optional PASS value'
                  }
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-1.5"
                />
              </div>

              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">
                  Commands to run on connect
                </label>
                <textarea
                  rows={3}
                  value={connectCommands}
                  onChange={(e) => setConnectCommands(e.target.value)}
                  placeholder={'PRIVMSG NickServ :IDENTIFY secret\nWAIT 5\nOPER admin secret'}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-1.5 font-mono"
                />
                <p className="text-[11px] text-[var(--text-muted)] mt-1 m-0">
                  Raw IRC protocol lines sent after connecting. Use <code>WAIT &lt;seconds&gt;</code>{' '}
                  between commands to pause.
                </p>
              </div>

              <div className="space-y-2 border-t border-[var(--border)] pt-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--text-secondary)]">
                    Client Certificate (CertFP)
                  </span>
                  {(cert || generateClientCert || clientCertPem) && (
                    <button
                      type="button"
                      disabled={certBusy}
                      onClick={() => void handleRemoveCert()}
                      className="text-[11px] text-[var(--bad)] hover:underline"
                    >
                      {isEdit ? 'Remove Certificate' : 'Undo'}
                    </button>
                  )}
                </div>

                {!isEdit && generateClientCert && (
                  <p className="text-[11px] text-emerald-400 m-0">
                    A client certificate will be generated when creating this network.
                  </p>
                )}
                {!isEdit && clientCertPem && (
                  <p className="text-[11px] text-emerald-400 m-0">
                    Imported PEM certificate will be attached when creating this network.
                  </p>
                )}

                {isEdit && certUnusable && (
                  <p className="text-[11px] text-[var(--bad)] m-0">
                    This certificate cannot be read, preventing connection. Remove it and generate or
                    import a valid pair.
                  </p>
                )}

                {isEdit && certDigest && (
                  <div className="space-y-1.5 rounded border border-[var(--border)] bg-[var(--bg-secondary)] p-2.5 text-[11px]">
                    <div className="text-[var(--text-primary)] truncate">
                      <strong>Subject:</strong> {certDigest.subject}
                    </div>
                    <div className="text-[var(--text-muted)]">
                      Expires {new Date(certDigest.validTo).toLocaleDateString()}
                    </div>
                    <div className="flex items-center gap-1.5 font-mono">
                      <span className="truncate flex-1">SHA-256: {certDigest.sha256}</span>
                      <button
                        type="button"
                        onClick={() => {
                          void copyTextToClipboard(certDigest.sha256);
                          useToastsStore.getState().push('Copied SHA-256 fingerprint', 'success');
                        }}
                        className="p-1 rounded hover:bg-[var(--bg-hover)]"
                        title="Copy SHA-256"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono">
                      <span className="truncate flex-1">SHA-512: {certDigest.sha512}</span>
                      <button
                        type="button"
                        onClick={() => {
                          void copyTextToClipboard(certDigest.sha512);
                          useToastsStore.getState().push('Copied SHA-512 fingerprint', 'success');
                        }}
                        className="p-1 rounded hover:bg-[var(--bg-hover)]"
                        title="Copy SHA-512"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </div>
                    <div className="pt-1">
                      <button
                        type="button"
                        disabled={certBusy}
                        onClick={() => void handleDownloadCert()}
                        className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2.5 py-1 hover:bg-[var(--bg-hover)]"
                      >
                        <Download className="w-3 h-3" />
                        <span>Download .pem</span>
                      </button>
                    </div>
                  </div>
                )}

                {!cert && !generateClientCert && !clientCertPem && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={certBusy || !tls}
                      onClick={() => void handleGenerateCert()}
                      className="rounded border border-[var(--border)] px-2.5 py-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    >
                      {certBusy ? 'Working…' : 'Generate Certificate'}
                    </button>
                    <button
                      type="button"
                      disabled={certBusy || !tls}
                      onClick={() => certFileRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-2.5 py-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    >
                      <Upload className="w-3 h-3" />
                      <span>Import .pem</span>
                    </button>
                    {!tls && <span className="text-[11px] text-[var(--text-muted)]">Requires TLS</span>}
                    <input
                      ref={certFileRef}
                      type="file"
                      accept=".pem,.crt,.cer,.key,.txt,application/x-pem-file,text/plain"
                      multiple
                      className="hidden"
                      onChange={(e) => void handleImportCertFiles(e)}
                    />
                  </div>
                )}
                {certError && <p className="text-[11px] text-[var(--bad)] m-0">{certError}</p>}
              </div>

              <div className="space-y-2 border-t border-[var(--border)] pt-2">
                <label className="flex items-center gap-1.5 cursor-pointer text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={proxyEnabled}
                    onChange={(e) => setProxyEnabled(e.target.checked)}
                  />
                  <Globe className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Connect through a proxy (SOCKS5 / HTTP)</span>
                </label>

                {proxyEnabled && (
                  <div className="space-y-2 pl-1">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={proxyUrlPaste}
                        onChange={(e) => setProxyUrlPaste(e.target.value)}
                        placeholder="Quick fill URL: socks5://user:pass@127.0.0.1:9050"
                        className="flex-1 rounded border border-[var(--border)] bg-[var(--bg-secondary)] px-2.5 py-1 font-mono"
                      />
                      <button
                        type="button"
                        onClick={handleParseProxyUrl}
                        className="rounded border border-[var(--border)] px-2.5 py-1 hover:bg-[var(--bg-hover)]"
                      >
                        Parse URL
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <select
                        value={proxyType}
                        onChange={(e) => setProxyType(e.target.value as 'socks5' | 'http')}
                        className="rounded border border-[var(--border)] bg-[var(--bg-secondary)] px-2.5 py-1.5"
                      >
                        <option value="socks5">SOCKS5</option>
                        <option value="http">HTTP CONNECT</option>
                      </select>
                      <input
                        type="text"
                        value={proxyHost}
                        onChange={(e) => setProxyHost(e.target.value)}
                        placeholder="127.0.0.1"
                        className="rounded border border-[var(--border)] bg-[var(--bg-secondary)] px-2.5 py-1.5"
                      />
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={proxyPort}
                        onChange={(e) => setProxyPort(e.target.value)}
                        placeholder={proxyType === 'http' ? '3128' : '1080'}
                        className="rounded border border-[var(--border)] bg-[var(--bg-secondary)] px-2.5 py-1.5"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={proxyUsername}
                        onChange={(e) => setProxyUsername(e.target.value)}
                        placeholder="Proxy username (optional)"
                        className="rounded border border-[var(--border)] bg-[var(--bg-secondary)] px-2.5 py-1.5"
                      />
                      <div className="flex items-center gap-1.5">
                        <input
                          type="password"
                          disabled={clearProxyPassword}
                          value={proxyPassword}
                          onChange={(e) => setProxyPassword(e.target.value)}
                          placeholder={
                            clearProxyPassword
                              ? '(will be cleared)'
                              : editingNetwork?.proxy?.has_password
                                ? '(saved — leave blank to keep)'
                                : 'Proxy password (optional)'
                          }
                          className="flex-1 rounded border border-[var(--border)] bg-[var(--bg-secondary)] px-2.5 py-1.5"
                        />
                        {isEdit && editingNetwork?.proxy?.has_password && (
                          <button
                            type="button"
                            onClick={() => {
                              const next = !clearProxyPassword;
                              setClearProxyPassword(next);
                              if (next) setProxyPassword('');
                            }}
                            className="text-[11px] text-[var(--accent)] hover:underline shrink-0"
                          >
                            {clearProxyPassword ? 'Keep' : 'Clear'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-1.5 border-t border-[var(--border)] pt-2 text-[var(--text-secondary)]">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={trustedCertificates}
                    onChange={(e) => setTrustedCertificates(e.target.checked)}
                  />
                  <span>Only allow trusted TLS certificates</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={floodProtection}
                    onChange={(e) => setFloodProtection(e.target.checked)}
                  />
                  <span>Flood protection (pace outgoing lines)</span>
                </label>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
            <div className="flex items-center gap-2">
              {!isEdit ? (
                <button
                  type="button"
                  onClick={() => setShowPresets(true)}
                  className="text-xs text-[var(--accent)] hover:underline"
                >
                  ← Browse Network Presets
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDelete()}
                    className="flex items-center gap-1 rounded-lg border border-red-500/40 px-3 py-1.5 text-xs font-medium text-red-400 hover:bg-red-500/10"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleReconnect()}
                    className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Reconnect
                  </button>
                </>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Add Network'}
              </button>
            </div>
          </div>
        </form>
      )}
    </AppModal>
  );
};
