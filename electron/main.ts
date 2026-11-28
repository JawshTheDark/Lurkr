// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildApplicationMenu,
  DEFAULT_MENU_STATE,
  type DesktopMenuState,
} from './menu.js';
import {
  resolveAppIconPath,
  resolveTrayIconPath,
  shouldSetMacDockIcon,
} from './appIcon.js';
import {
  filterSpellcheckLanguages,
  formatTrayTooltip,
  shouldHideToTrayOnClose,
} from './desktopHelpers.js';
import { transcodeWebmFile, type TranscodeWebmRequest } from './transcode.js';
import { EncryptedPreviewCache } from './previewCache.js';
import { DesktopUpdater } from './updater.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = process.env.LURKER_DEV === '1';

function sanitizedDesktopEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // Strip Electron/AppImage env overrides that can prevent system browsers/xdg-open from launching cleanly
  delete env.LD_LIBRARY_PATH;
  delete env.LD_PRELOAD;
  delete env.APPIMAGE;
  delete env.APPDIR;
  // Finder/Dock-launched macOS .app bundles inherit a minimal PATH without Homebrew/MacPorts binaries.
  if (process.platform === 'darwin') {
    const parts = (env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin').split(':').filter(Boolean);
    for (const extra of ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin']) {
      if (!parts.includes(extra)) parts.push(extra);
    }
    env.PATH = parts.join(':');
  }
  return env;
}

function spawnDetachedOpener(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, {
        detached: true,
        stdio: 'ignore',
        env: sanitizedDesktopEnv(),
      });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

async function openExternalSafe(rawUrl: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
  const normalized = parsed.toString();

  try {
    await shell.openExternal(normalized);
    return;
  } catch (err) {
    console.warn('[lurkr] shell.openExternal failed, trying desktop opener fallback:', err);
  }

  if (process.platform === 'linux') {
    const candidates: Array<[string, string[]]> = [
      ['xdg-open', [normalized]],
      ['gio', ['open', normalized]],
      ['kioclient', ['exec', normalized]],
      ['kioclient6', ['exec', normalized]],
    ];
    for (const [cmd, args] of candidates) {
      if (await spawnDetachedOpener(cmd, args)) return;
    }
  }
}

function isAppNavigationUrl(rawUrl: string): boolean {
  if (rawUrl.startsWith('file://')) return true;
  if (isDev && rawUrl.startsWith('http://localhost:5173')) return true;
  return false;
}

function resolveAppIcon(): string | undefined {
  return resolveAppIconPath({
    platform: process.platform,
    isPackaged: app.isPackaged,
    baseDir: __dirname,
    resourcesPath: process.resourcesPath,
    arch: process.arch,
  });
}

let cachedUnreadOverlay: Electron.NativeImage | null = null;
function getUnreadOverlayIcon(): Electron.NativeImage {
  if (cachedUnreadOverlay) return cachedUnreadOverlay;
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;
  const radius = 6.2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - center, y - center);
      if (dist <= radius + 0.5) {
        const offset = (y * size + x) * 4;
        const alpha = dist <= radius - 0.5 ? 255 : Math.max(0, Math.round((radius + 0.5 - dist) * 255));
        // BGRA little-endian for Electron createFromBitmap (#ed6c89)
        buf[offset] = 0x89;
        buf[offset + 1] = 0x6c;
        buf[offset + 2] = 0xed;
        buf[offset + 3] = alpha;
      }
    }
  }
  cachedUnreadOverlay = nativeImage.createFromBitmap(buf, { width: size, height: size });
  return cachedUnreadOverlay;
}

interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized?: boolean;
}

interface DesktopConfig {
  serverUrl: string;
  allowSelfSigned: boolean;
  autoCheckUpdates?: boolean;
  closeToTray?: boolean;
  trayEnabled?: boolean;
  spellcheckEnabled?: boolean;
  spellcheckLanguages?: string[];
}

interface DesktopSpellcheckState {
  enabled: boolean;
  languages: string[];
  availableLanguages: string[];
  platformSupported: boolean;
}

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'lurker-desktop.json');
}

function getWindowStatePath(): string {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function loadConfig(): DesktopConfig {
  const fallback: DesktopConfig = {
    serverUrl: process.env.LURKER_SERVER_URL || '',
    allowSelfSigned: false,
    autoCheckUpdates: true,
    closeToTray: false,
    trayEnabled: true,
    spellcheckEnabled: true,
    spellcheckLanguages: [],
  };
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<DesktopConfig>;
    return {
      serverUrl: typeof parsed.serverUrl === 'string' && parsed.serverUrl.trim()
        ? parsed.serverUrl.trim().replace(/\/+$/, '')
        : fallback.serverUrl,
      allowSelfSigned: Boolean(parsed.allowSelfSigned),
      autoCheckUpdates: parsed.autoCheckUpdates !== false,
      closeToTray: Boolean(parsed.closeToTray),
      trayEnabled: parsed.trayEnabled !== false,
      spellcheckEnabled: parsed.spellcheckEnabled !== false,
      spellcheckLanguages: sanitizeStringArray(parsed.spellcheckLanguages),
    };
  } catch {
    return fallback;
  }
}

function saveConfig(cfg: DesktopConfig): void {
  try {
    fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
    fs.writeFileSync(getConfigPath(), JSON.stringify(cfg, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

function isRectVisibleOnDisplays(x: number, y: number, width: number, height: number): boolean {
  try {
    const displays = screen.getAllDisplays();
    return displays.some((d) => {
      const area = d.workArea;
      const overlapX = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
      const overlapY = Math.min(y + height, area.y + area.height) - Math.max(y, area.y);
      return overlapX >= 80 && overlapY >= 60;
    });
  } catch {
    return true;
  }
}

function loadWindowState(): WindowState {
  const fallback: WindowState = { width: 1280, height: 840 };
  try {
    const raw = fs.readFileSync(getWindowStatePath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<WindowState>;
    const width = typeof parsed.width === 'number' && parsed.width >= 400 ? parsed.width : fallback.width;
    const height = typeof parsed.height === 'number' && parsed.height >= 300 ? parsed.height : fallback.height;
    const hasCoords = typeof parsed.x === 'number' && typeof parsed.y === 'number';
    const coordsVisible =
      hasCoords && isRectVisibleOnDisplays(parsed.x as number, parsed.y as number, width, height);
    return {
      width,
      height,
      x: coordsVisible ? parsed.x : undefined,
      y: coordsVisible ? parsed.y : undefined,
      isMaximized: Boolean(parsed.isMaximized),
    };
  } catch {
    return fallback;
  }
}

function saveWindowState(win: BrowserWindow): void {
  try {
    const bounds = win.getBounds();
    const state: WindowState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      isMaximized: win.isMaximized(),
    };
    fs.mkdirSync(path.dirname(getWindowStatePath()), { recursive: true });
    fs.writeFileSync(getWindowStatePath(), JSON.stringify(state, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

let mainWindow: BrowserWindow | null = null;
let desktopConfig: DesktopConfig = loadConfig();
let currentMenuState: DesktopMenuState = DEFAULT_MENU_STATE;
let pendingMenuAction: { action: string; arg?: string } | null = null;
let pendingNavigatePath: string | null = null;
let tray: Tray | null = null;
let lastBadgeCounts = { highlights: 0, unread: 0 };
let isQuitting = false;
let isShuttingDown = false;
let shutdownDispose: (() => void) | null = null;

function destroyTray(): void {
  if (!tray) return;
  try {
    tray.destroy();
  } catch {
    // ignore
  }
  tray = null;
}

function beginFastShutdown(exitNow: boolean): void {
  if (!isShuttingDown) {
    isShuttingDown = true;
    destroyTray();
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) saveWindowState(win);
    }
    try {
      shutdownDispose?.();
    } catch {
      // ignore cleanup errors during teardown
    }
  }
  if (exitNow) {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (!win.isDestroyed()) win.destroy();
      } catch {
        // ignore window destroy errors
      }
    }
    app.exit(0);
  }
}

function applySpellcheckConfig(ses: Electron.Session, cfg: DesktopConfig): void {
  try {
    const enabled = cfg.spellcheckEnabled !== false;
    ses.setSpellCheckerEnabled(enabled);
    if (!enabled || process.platform === 'darwin') return;
    const available = ses.availableSpellCheckerLanguages ?? [];
    if (available.length === 0) return;
    const requested = sanitizeStringArray(cfg.spellcheckLanguages);
    const filtered =
      requested.length > 0
        ? filterSpellcheckLanguages(requested, available)
        : filterSpellcheckLanguages([app.getLocale() || 'en-US'], available);
    if (filtered.length > 0) {
      ses.setSpellCheckerLanguages(filtered);
    }
  } catch (err) {
    console.warn('[lurkr] failed to apply spellcheck settings:', err);
  }
}

function getSpellcheckStateSnapshot(ses: Electron.Session, cfg: DesktopConfig): DesktopSpellcheckState {
  const availableLanguages = (() => {
    try {
      return [...(ses.availableSpellCheckerLanguages ?? [])];
    } catch {
      return [];
    }
  })();
  const languages = (() => {
    try {
      if (process.platform === 'darwin') return [];
      const active = ses.getSpellCheckerLanguages?.() ?? [];
      if (active.length > 0) return [...active];
      return filterSpellcheckLanguages(cfg.spellcheckLanguages, availableLanguages);
    } catch {
      return [];
    }
  })();
  return {
    enabled: cfg.spellcheckEnabled !== false,
    languages,
    availableLanguages,
    platformSupported: true,
  };
}

function resolveTrayNativeImage(): Electron.NativeImage {
  const iconPath = resolveTrayIconPath({
    platform: process.platform,
    baseDir: __dirname,
    resourcesPath: process.resourcesPath,
    arch: process.arch,
  });
  if (iconPath) {
    try {
      const img = nativeImage.createFromPath(iconPath);
      if (!img.isEmpty()) {
        if (process.platform === 'darwin') {
          return img.resize({ width: 18, height: 18, quality: 'best' });
        }
        if (process.platform === 'linux') {
          return img.resize({ width: 22, height: 22, quality: 'best' });
        }
        return img;
      }
    } catch {
      // fall through to bitmap fallback
    }
  }
  return getUnreadOverlayIcon();
}

function updateTrayMenu(): void {
  if (!tray) return;
  try {
    const tooltip = formatTrayTooltip(lastBadgeCounts);
    tray.setToolTip(tooltip);
    if (process.platform === 'darwin') {
      tray.setTitle(lastBadgeCounts.highlights > 0 ? ` ${lastBadgeCounts.highlights}` : '');
    }
    const winVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
    const menu = Menu.buildFromTemplate([
      { label: tooltip, enabled: false },
      { type: 'separator' },
      {
        label: winVisible ? 'Hide to Tray' : 'Show Lurkr',
        click: () => {
          if (winVisible && mainWindow && !mainWindow.isDestroyed()) {
            saveWindowState(mainWindow);
            mainWindow.hide();
            updateTrayMenu();
          } else {
            focusMainWindow();
          }
        },
      },
      {
        label: 'Quick Switcher…',
        enabled: currentMenuState.loggedIn,
        click: () => dispatchMenuAction('switcher:open'),
      },
      {
        label: 'Settings…',
        enabled: currentMenuState.loggedIn,
        click: () => dispatchMenuAction('nav:settings'),
      },
      { type: 'separator' },
      {
        label: 'Close to Tray',
        type: 'checkbox',
        checked: Boolean(desktopConfig.closeToTray),
        click: () => {
          updateDesktopConfig({ closeToTray: !desktopConfig.closeToTray });
        },
      },
      {
        label: 'Check for Updates…',
        click: () => dispatchMenuAction('help:check-updates'),
      },
      { type: 'separator' },
      {
        label: 'Quit Lurkr',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
  } catch {
    // ignore tray update errors on unsupported desktop environments
  }
}

function syncTray(): void {
  const shouldEnable = desktopConfig.trayEnabled !== false;
  if (!shouldEnable) {
    destroyTray();
    return;
  }
  if (!tray && app.isReady()) {
    try {
      tray = new Tray(resolveTrayNativeImage());
      tray.on('click', () => {
        if (!mainWindow || mainWindow.isDestroyed()) {
          createWindow();
          return;
        }
        if (!mainWindow.isVisible() || mainWindow.isMinimized()) {
          focusMainWindow();
        } else if (mainWindow.isFocused()) {
          saveWindowState(mainWindow);
          mainWindow.hide();
          updateTrayMenu();
        } else {
          focusMainWindow();
        }
      });
      tray.on('double-click', () => {
        focusMainWindow();
      });
    } catch (err) {
      console.warn('[lurkr] system tray unavailable in this desktop session:', err);
      tray = null;
      return;
    }
  }
  updateTrayMenu();
}

function updateDesktopConfig(next: Partial<DesktopConfig>): DesktopConfig {
  desktopConfig = {
    serverUrl:
      typeof next.serverUrl === 'string' && next.serverUrl.trim()
        ? next.serverUrl.trim().replace(/\/+$/, '')
        : desktopConfig.serverUrl,
    allowSelfSigned:
      typeof next.allowSelfSigned === 'boolean'
        ? next.allowSelfSigned
        : desktopConfig.allowSelfSigned,
    autoCheckUpdates:
      typeof next.autoCheckUpdates === 'boolean'
        ? next.autoCheckUpdates
        : desktopConfig.autoCheckUpdates,
    closeToTray:
      typeof next.closeToTray === 'boolean'
        ? next.closeToTray
        : desktopConfig.closeToTray,
    trayEnabled:
      typeof next.trayEnabled === 'boolean'
        ? next.trayEnabled
        : desktopConfig.trayEnabled,
    spellcheckEnabled:
      typeof next.spellcheckEnabled === 'boolean'
        ? next.spellcheckEnabled
        : desktopConfig.spellcheckEnabled,
    spellcheckLanguages:
      next.spellcheckLanguages !== undefined
        ? sanitizeStringArray(next.spellcheckLanguages)
        : desktopConfig.spellcheckLanguages,
  };
  saveConfig(desktopConfig);
  applySpellcheckConfig(session.defaultSession, desktopConfig);
  syncTray();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('lurker:config-updated', desktopConfig);
  }
  return desktopConfig;
}

function sendNavigateToWindow(targetPath: string): void {
  focusMainWindow();
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoadingMainFrame()) {
    pendingNavigatePath = targetPath;
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
    }
    return;
  }
  mainWindow.webContents.send('lurker:navigate', targetPath);
}

function dispatchMenuAction(action: string, arg?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingMenuAction = { action, arg };
    createWindow();
    return;
  }
  focusMainWindow();
  mainWindow.webContents.send('lurker:menu-action', { action, arg });
}

function rebuildApplicationMenu(): void {
  const menu = buildApplicationMenu({
    state: currentMenuState,
    window: mainWindow,
    onAction: dispatchMenuAction,
    onOpenUserData: () => {
      void shell.openPath(app.getPath('userData'));
    },
  });
  Menu.setApplicationMenu(menu);
}

function matchesConfiguredServer(urlStr: string): boolean {
  if (!desktopConfig.serverUrl) return false;
  try {
    const target = new URL(urlStr);
    const configured = new URL(desktopConfig.serverUrl);
    if (target.host !== configured.host) return false;
    if (target.protocol === configured.protocol) return true;
    return (
      (configured.protocol === 'https:' && target.protocol === 'wss:') ||
      (configured.protocol === 'http:' && target.protocol === 'ws:')
    );
  } catch {
    return false;
  }
}

function normalizeSetCookieForDesktop(cookie: string, isSecureOrigin: boolean): string {
  if (!isSecureOrigin) {
    return cookie.replace(/;\s*SameSite=(Strict|Lax|None)/gi, '');
  }
  let updated = /;\s*SameSite=/i.test(cookie)
    ? cookie.replace(/;\s*SameSite=(Strict|Lax|None)/gi, '; SameSite=None')
    : `${cookie}; SameSite=None`;
  if (!/;\s*Secure(?:\s*;|$)/i.test(updated)) {
    updated = `${updated}; Secure`;
  }
  return updated;
}

function matchesEmbedOrigin(urlStr: string): string | null {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const isYoutube =
      host === 'youtube-nocookie.com' ||
      host.endsWith('.youtube-nocookie.com') ||
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'ytimg.com' ||
      host.endsWith('.ytimg.com') ||
      host === 'googlevideo.com' ||
      host.endsWith('.googlevideo.com');
    if (isYoutube) {
      if (desktopConfig.serverUrl.startsWith('https://')) {
        try {
          return `${new URL(desktopConfig.serverUrl).origin}/`;
        } catch {
          // fall through
        }
      }
      return 'https://www.youtube.com/';
    }
    const isVimeo = host === 'player.vimeo.com' || host === 'vimeo.com' || host.endsWith('.vimeocdn.com');
    if (isVimeo) {
      if (desktopConfig.serverUrl.startsWith('https://')) {
        try {
          return `${new URL(desktopConfig.serverUrl).origin}/`;
        } catch {
          // fall through
        }
      }
      return 'https://player.vimeo.com/';
    }
    return null;
  } catch {
    return null;
  }
}

function setupNetworkBridge(): void {
  const ses = session.defaultSession;
  const originalOrigins = new Map<number, string>();

  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    if (isShuttingDown) {
      callback({ cancel: true });
      return;
    }
    void (async () => {
      const headers = { ...details.requestHeaders };
      const embedRef = matchesEmbedOrigin(details.url);
      if (embedRef) {
        const curRef = headers['Referer'] || headers['referer'];
        if (!curRef || /^file:/i.test(String(curRef))) {
          delete headers['referer'];
          headers['Referer'] = embedRef;
        }
        const curOrigin = headers['Origin'] || headers['origin'];
        if (curOrigin && (/^file:/i.test(String(curOrigin)) || curOrigin === 'null')) {
          delete headers['origin'];
          headers['Origin'] = new URL(embedRef).origin;
        }
      }
      if (!isShuttingDown && matchesConfiguredServer(details.url)) {
        const reqOrigin = headers['Origin'] || headers['origin'];
        if (reqOrigin) {
          originalOrigins.set(details.id, reqOrigin);
        }
        try {
          headers['Origin'] = new URL(desktopConfig.serverUrl).origin;
        } catch {
          // ignore
        }
        const hasCookieHeader = Object.keys(headers).some(
          (k) => k.toLowerCase() === 'cookie',
        );
        if (!hasCookieHeader) {
          try {
            const cookieUrl = details.url
              .replace(/^ws:/i, 'http:')
              .replace(/^wss:/i, 'https:');
            const cookies = await ses.cookies.get({ url: cookieUrl });
            if (cookies.length > 0) {
              headers['Cookie'] = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
            }
          } catch {
            // ignore cookie bridge lookup failures
          }
        }
      }
      if (isShuttingDown) {
        originalOrigins.delete(details.id);
        callback({ cancel: true });
        return;
      }
      callback({ requestHeaders: headers });
    })();
  });

  ses.webRequest.onHeadersReceived((details, callback) => {
    const reqOrigin = originalOrigins.get(details.id);
    originalOrigins.delete(details.id);

    if (isShuttingDown || !matchesConfiguredServer(details.url)) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    const headers = { ...(details.responseHeaders || {}) };
    const allowOrigin = reqOrigin || (isDev ? 'http://localhost:5173' : 'null');
    const isSecureOrigin =
      details.url.startsWith('https://') ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(details.url);
    const isHttp = /^https?:/i.test(details.url);

    // Remove conflicting CORS headers (case-insensitive)
    for (const key of Object.keys(headers)) {
      const lower = key.toLowerCase();
      if (
        isHttp &&
        (lower === 'access-control-allow-origin' ||
          lower === 'access-control-allow-credentials' ||
          lower === 'access-control-allow-headers' ||
          lower === 'access-control-allow-methods' ||
          lower === 'cross-origin-resource-policy')
      ) {
        delete headers[key];
      }
      // Allow cookies from self-hosted servers inside Electron file:// or localhost
      if (lower === 'set-cookie' && Array.isArray(headers[key])) {
        headers[key] = headers[key].map((cookie) =>
          normalizeSetCookieForDesktop(cookie, isSecureOrigin),
        );
      }
    }

    if (isHttp) {
      headers['Access-Control-Allow-Origin'] = [allowOrigin];
      headers['Access-Control-Allow-Credentials'] = ['true'];
      headers['Cross-Origin-Resource-Policy'] = ['cross-origin'];
      headers['Access-Control-Allow-Headers'] = [
        'Content-Type, Authorization, Upload-Offset, Accept, X-Requested-With',
      ];
      headers['Access-Control-Allow-Methods'] = ['GET, POST, PUT, PATCH, DELETE, OPTIONS'];
    }
    callback({ responseHeaders: headers });
  });

  ses.webRequest.onErrorOccurred((details) => {
    originalOrigins.delete(details.id);
  });
}

function createWindow(): void {
  const state = loadWindowState();
  const icon = resolveAppIcon();
  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 380,
    minHeight: 520,
    title: 'Lurker',
    icon,
    backgroundColor: '#121316',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (state.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.on('maximize', rebuildApplicationMenu);
  mainWindow.on('unmaximize', rebuildApplicationMenu);
  mainWindow.on('always-on-top-changed', rebuildApplicationMenu);
  mainWindow.on('show', updateTrayMenu);
  mainWindow.on('hide', updateTrayMenu);

  mainWindow.on('close', (event) => {
    if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow);
    if (
      shouldHideToTrayOnClose({
        closeToTray: Boolean(desktopConfig.closeToTray),
        hasTray: Boolean(tray),
        isQuitting,
        isShuttingDown,
      })
    ) {
      event.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.hide();
        updateTrayMenu();
      }
    }
  });

  // On Windows shutdown/restart/logoff, persist bounds at query-session-end and
  // exit immediately on session-end so Chromium child teardown doesn't block
  // restart or hit a 0x80000003 STATUS_BREAKPOINT dialog.
  mainWindow.on('query-session-end', () => {
    if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow);
  });

  mainWindow.on('session-end', () => {
    beginFastShutdown(true);
  });

  mainWindow.webContents.on('render-process-gone', () => {
    if (isShuttingDown) app.exit(0);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    rebuildApplicationMenu();
    updateTrayMenu();
  });

  mainWindow.webContents.once('did-finish-load', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (pendingMenuAction) {
      const queued = pendingMenuAction;
      pendingMenuAction = null;
      mainWindow.webContents.send('lurker:menu-action', queued);
    }
    if (pendingNavigatePath) {
      const targetPath = pendingNavigatePath;
      pendingNavigatePath = null;
      mainWindow.webContents.send('lurker:navigate', targetPath);
    }
  });

  if (isDev) {
    void mainWindow.loadURL('http://localhost:5173');
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }
  rebuildApplicationMenu();
}

app.on('certificate-error', (event, _webContents, url, _error, _certificate, callback) => {
  if (desktopConfig.allowSelfSigned && matchesConfiguredServer(url)) {
    event.preventDefault();
    callback(true);
    return;
  }
  callback(false);
});

app.setName('Lurker');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.lurker.desktop');
}
if (process.platform === 'linux') {
  (app as Electron.App & { setDesktopName?: (name: string) => void }).setDesktopName?.(
    'lurkr.desktop',
  );
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
  updateTrayMenu();
}

if (
  process.platform === 'linux' &&
  !app.commandLine.hasSwitch('ozone-platform-hint') &&
  !app.commandLine.hasSwitch('ozone-platform')
) {
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    focusMainWindow();
  });
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void openExternalSafe(url);
    }
    return { action: 'deny' };
  });

  contents.on('will-navigate', (navEvent, url) => {
    if (!isAppNavigationUrl(url) && /^https?:\/\//i.test(url)) {
      navEvent.preventDefault();
      void openExternalSafe(url);
    }
  });

  contents.on('context-menu', (_menuEvent, params) => {
    if (!params.isEditable) return;
    const menuItems: Electron.MenuItemConstructorOptions[] = [];
    const misspelled = params.misspelledWord?.trim();
    if (misspelled) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 6)) {
        menuItems.push({
          label: suggestion,
          click: () => contents.replaceMisspelling(suggestion),
        });
      }
      if (params.dictionarySuggestions.length > 0) {
        menuItems.push({ type: 'separator' });
      }
      menuItems.push({
        label: `Add “${misspelled}” to Dictionary`,
        click: () => {
          try {
            contents.session.addWordToSpellCheckerDictionary(misspelled);
          } catch {
            // ignore unsupported dictionary additions
          }
        },
      });
      menuItems.push({ type: 'separator' });
    }
    menuItems.push(
      { role: 'undo', enabled: params.editFlags.canUndo },
      { role: 'redo', enabled: params.editFlags.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: params.editFlags.canCut },
      { role: 'copy', enabled: params.editFlags.canCopy },
      { role: 'paste', enabled: params.editFlags.canPaste },
      { role: 'pasteAndMatchStyle', enabled: params.editFlags.canPaste },
      { type: 'separator' },
      { role: 'selectAll', enabled: params.editFlags.canSelectAll },
    );

    const spellState = getSpellcheckStateSnapshot(contents.session, desktopConfig);
    const spellLangChoices = Array.from(
      new Set([
        ...spellState.languages,
        ...spellState.availableLanguages.filter((l) =>
          /^(en|de|fr|es|pt|it|nl|pl|sv|nb|da|fi|ru|uk|ja|ko|zh)/i.test(l),
        ),
        ...spellState.availableLanguages.slice(0, 12),
      ]),
    ).slice(0, 18);
    menuItems.push(
      { type: 'separator' },
      {
        label: 'Spellcheck',
        submenu: [
          {
            label: 'Check Spelling While Typing',
            type: 'checkbox',
            checked: spellState.enabled,
            click: () => {
              updateDesktopConfig({ spellcheckEnabled: !spellState.enabled });
            },
          },
          ...(process.platform !== 'darwin' && spellLangChoices.length > 0
            ? [
                { type: 'separator' as const },
                ...spellLangChoices.map(
                  (lang): Electron.MenuItemConstructorOptions => ({
                    label: lang,
                    type: 'checkbox',
                    checked: spellState.languages.includes(lang),
                    click: () => {
                      const next = spellState.languages.includes(lang)
                        ? spellState.languages.filter((x) => x !== lang)
                        : [...spellState.languages, lang];
                      updateDesktopConfig({ spellcheckLanguages: next });
                    },
                  }),
                ),
              ]
            : []),
        ],
      },
    );

    Menu.buildFromTemplate(menuItems).popup({
      window: BrowserWindow.fromWebContents(contents) ?? undefined,
    });
  });
});

app.whenReady().then(() => {
  desktopConfig = loadConfig();
  applySpellcheckConfig(session.defaultSession, desktopConfig);
  setupNetworkBridge();
  syncTray();

  ipcMain.handle('lurker:get-config', () => desktopConfig);
  ipcMain.handle('lurker:set-config', (_event, next: Partial<DesktopConfig>) =>
    updateDesktopConfig(next || {}),
  );
  ipcMain.handle('lurker:get-spellcheck', () =>
    getSpellcheckStateSnapshot(session.defaultSession, desktopConfig),
  );
  ipcMain.handle(
    'lurker:set-spellcheck',
    (_event, next: { enabled?: boolean; languages?: string[] }) => {
      updateDesktopConfig({
        spellcheckEnabled: next?.enabled,
        spellcheckLanguages: next?.languages,
      });
      return getSpellcheckStateSnapshot(session.defaultSession, desktopConfig);
    },
  );
  ipcMain.handle('lurker:add-spellcheck-word', (_event, word: string) => {
    const clean = typeof word === 'string' ? word.trim() : '';
    if (!clean) return false;
    try {
      return Boolean(session.defaultSession.addWordToSpellCheckerDictionary(clean));
    } catch {
      return false;
    }
  });
  ipcMain.handle(
    'lurker:set-badge',
    (_event, payload: number | { highlights?: number; unread?: number }) => {
      const highlights =
        typeof payload === 'number'
          ? Math.max(0, Math.floor(payload || 0))
          : Math.max(0, Math.floor(payload?.highlights || 0));
      const unread =
        typeof payload === 'number'
          ? highlights
          : Math.max(0, Math.floor(payload?.unread || 0));
      const badgeNumber = highlights > 0 ? highlights : unread > 0 && process.platform === 'linux' ? unread : highlights;
      lastBadgeCounts = { highlights, unread };
      updateTrayMenu();
      try {
        if (process.platform === 'win32') {
          if (mainWindow && !mainWindow.isDestroyed()) {
            const hasAlert = highlights > 0 || unread > 0;
            mainWindow.setOverlayIcon(
              hasAlert ? getUnreadOverlayIcon() : null,
              highlights > 0
                ? `${highlights} highlight${highlights === 1 ? '' : 's'}`
                : unread > 0
                  ? `${unread} unread`
                  : '',
            );
          }
        } else {
          app.setBadgeCount(badgeNumber);
        }
      } catch {
        // ignore on unsupported platforms
      }
    },
  );
  ipcMain.handle(
    'lurker:notify',
    (_event, payload: { title: string; body: string; bufferPath?: string }) => {
      if (!Notification.isSupported()) return;
      const n = new Notification({
        title: payload.title || 'Lurker',
        body: payload.body || '',
        icon: resolveAppIcon(),
      });
      n.on('click', () => {
        if (payload.bufferPath) {
          sendNavigateToWindow(payload.bufferPath);
        } else {
          focusMainWindow();
        }
      });
      n.show();
    },
  );
  ipcMain.handle('lurker:open-external', async (_event, url: string) => {
    await openExternalSafe(url);
  });
  ipcMain.handle('lurker:read-clipboard-image', () => {
    const img = clipboard.readImage();
    if (img.isEmpty()) return null;
    const png = img.toPNG();
    return {
      data: new Uint8Array(png),
      mime: 'image/png',
      filename: 'screenshot.png',
    };
  });
  ipcMain.handle('lurker:transcode-webm', (_event, req: TranscodeWebmRequest) =>
    transcodeWebmFile(req, sanitizedDesktopEnv()),
  );
  ipcMain.handle('lurker:get-app-info', () => ({
    name: 'Lurkr',
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    userDataPath: app.getPath('userData'),
    configPath: getConfigPath(),
    sessionType: process.env.XDG_SESSION_TYPE || '',
  }));
  ipcMain.handle('lurker:set-menu-state', (_event, nextState: DesktopMenuState) => {
    currentMenuState = nextState || DEFAULT_MENU_STATE;
    rebuildApplicationMenu();
    updateTrayMenu();
  });

  const previewCache = new EncryptedPreviewCache({
    cacheDir: path.join(app.getPath('userData'), 'encrypted-preview-cache'),
    safeStorage,
    fetcher: async (url, { signal }) => {
      const MAX_FETCH_BYTES = 25 * 1024 * 1024;
      const resp = await session.defaultSession.fetch(url, {
        cache: 'no-store',
        credentials: 'include',
        signal,
      });
      const contentType = resp.headers.get('content-type') || '';
      const clHeader = Number(resp.headers.get('content-length') || 0);
      if (Number.isFinite(clHeader) && clHeader > MAX_FETCH_BYTES) {
        return { ok: false, status: 413, contentType, bytes: new Uint8Array(0) };
      }
      if (!resp.ok) {
        return { ok: false, status: resp.status, contentType, bytes: new Uint8Array(0) };
      }
      const reader = resp.body?.getReader();
      if (!reader) {
        const arr = new Uint8Array(await resp.arrayBuffer());
        return { ok: true, status: resp.status, contentType, bytes: arr };
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_FETCH_BYTES) {
            await reader.cancel().catch(() => {});
            return { ok: false, status: 413, contentType, bytes: new Uint8Array(0) };
          }
          chunks.push(value);
        }
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      return { ok: true, status: resp.status, contentType, bytes: merged };
    },
  });

  ipcMain.handle('lurker:preview-cache-get-image', (_event, url: string) =>
    previewCache.getOrFetchImage(url),
  );
  ipcMain.handle('lurker:preview-cache-get-meta-batch', (_event, urls: string[]) =>
    previewCache.getMetaBatch(Array.isArray(urls) ? urls : []),
  );
  ipcMain.handle(
    'lurker:preview-cache-put-meta',
    (_event, items: Array<Record<string, unknown>>) =>
      previewCache.putMeta(Array.isArray(items) ? items : []),
  );
  ipcMain.handle('lurker:preview-cache-stats', () => previewCache.stats());
  ipcMain.handle('lurker:preview-cache-clear', () => previewCache.clear());
  ipcMain.handle(
    'lurker:preview-cache-configure',
    (_event, opts: { enabled?: boolean; maxBytes?: number }) => previewCache.configure(opts || {}),
  );

  const updater = new DesktopUpdater({
    currentVersion: app.getVersion(),
    updatesDir: path.join(app.getPath('userData'), 'updates'),
    autoCheck: desktopConfig.autoCheckUpdates !== false,
    fetchImpl: (url, init) =>
      session.defaultSession.fetch(url, {
        cache: 'no-store',
        headers: init?.headers,
        signal: init?.signal,
      }),
    onStateChange: (snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('lurker:updater-state', snapshot);
      }
    },
    onPersistAutoCheck: (enabled) => {
      desktopConfig = { ...desktopConfig, autoCheckUpdates: enabled };
      saveConfig(desktopConfig);
    },
    relaunchAndQuit: (targetExecPath) => {
      isQuitting = true;
      if (targetExecPath) {
        app.relaunch({ execPath: targetExecPath });
      } else {
        app.relaunch();
      }
      app.exit(0);
    },
    quitApp: () => {
      isQuitting = true;
      app.exit(0);
    },
    openPath: (targetPath) => shell.openPath(targetPath),
    showItemInFolder: (targetPath) => shell.showItemInFolder(targetPath),
    openExternal: (url) => openExternalSafe(url),
  });

  ipcMain.handle('lurker:updater-state', () => updater.getState());
  ipcMain.handle('lurker:updater-check', () => updater.checkForUpdates());
  ipcMain.handle('lurker:updater-download', () => updater.downloadUpdate());
  ipcMain.handle('lurker:updater-install', () => updater.installUpdate());
  ipcMain.handle('lurker:updater-set-auto-check', (_event, enabled: boolean) =>
    updater.setAutoCheck(Boolean(enabled)),
  );
  ipcMain.handle('lurker:updater-open-release', () => updater.openReleasePage());

  shutdownDispose = () => {
    previewCache.disposeSync();
  };

  app.on('before-quit', () => {
    isQuitting = true;
    beginFastShutdown(false);
  });

  app.on('will-quit', () => {
    isQuitting = true;
    beginFastShutdown(false);
  });

  app.on('child-process-gone', () => {
    if (isShuttingDown) app.exit(0);
  });

  rebuildApplicationMenu();
  if (shouldSetMacDockIcon(process.platform, app.isPackaged)) {
    try {
      const dockIcon = resolveAppIcon();
      if (dockIcon) app.dock?.setIcon(dockIcon);
    } catch {
      // ignore dock icon failures
    }
  }
  createWindow();

  if (
    desktopConfig.autoCheckUpdates !== false &&
    !isDev &&
    process.env.LURKR_DISABLE_UPDATE_CHECK !== '1'
  ) {
    setTimeout(() => {
      void updater.checkForUpdates();
    }, 6_000).unref();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      focusMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && (!desktopConfig.closeToTray || !tray)) app.quit();
});
