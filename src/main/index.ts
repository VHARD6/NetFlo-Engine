// Scale libuv threadpool to 64 threads to eliminate DNS lookup bottlenecks
process.env.UV_THREADPOOL_SIZE = '64';

import { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, shell, screen } from 'electron';
import path from 'path';
import fs from 'fs';
import { NetFloEngine } from './engine';
import { setupIpcHandlers } from './ipc/handlers';
import { disableSystemProxy } from './network/systemProxy';
import type { AdapterStats, DispatchMode, NetFloState } from '../shared/types';

// ─── Globals ────────────────────────────────────────────────
let mainWindow: BrowserWindow | null = null;
let miniPillWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let engine: NetFloEngine | null = null;
let isQuitting = false;
let isStoppingEngine = false;
let lastPillUpdate = 0;

const isDev = !app.isPackaged;

// ─── Emergency Cleanup Hooks ─────────────────────────────────
function emergencyCleanup(): void {
  try {
    disableSystemProxy();
  } catch {}
}
process.on('exit', emergencyCleanup);
process.on('SIGINT', () => { emergencyCleanup(); process.exit(0); });
process.on('SIGTERM', () => { emergencyCleanup(); process.exit(0); });
process.on('uncaughtException', (err) => {
  console.error('[NetFlo] Uncaught exception:', err);
  emergencyCleanup();
  process.exit(1);
});

// ─── Single instance lock ────────────────────────────────────
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

// ─── App lifecycle ───────────────────────────────────────────
app.whenReady().then(async () => {
  // Always ensure clean proxy state on launch
  disableSystemProxy();

  createWindow();
  createTray();

  engine = new NetFloEngine();
  setupIpcHandlers(ipcMain, engine, mainWindow!);

  engine.on('state-changed', (state: NetFloState) => {
    updateTrayMenu(state);
    syncMiniPill(Boolean(state.miniPillEnabled));
  });
  engine.on('stats-changed', (stats: AdapterStats[]) => {
    updatePillAndTooltip(stats);
  });

  // Apply system fixes immediately (requires elevation — app is launched as admin)
  await engine.applySystemFixes().catch((err) => {
    console.error('[NetFlo] Failed to apply system fixes:', err);
  });
  engine.startTelemetry();
  updateTrayMenu(engine.getState());
  syncMiniPill(Boolean(engine.getState().miniPillEnabled));

  app.on('activate', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  closeMiniPill();
  engine?.stopTelemetry();
  disableSystemProxy();
  app.quit();
});

app.on('before-quit', (e) => {
  closeMiniPill();
  engine?.stopTelemetry();
  if (isQuitting) return;
  if (engine && engine.getState().status !== 'stopped' && !isStoppingEngine) {
    e.preventDefault();
    isStoppingEngine = true;
    engine.stop().finally(() => {
      disableSystemProxy();
      isQuitting = true;
      app.quit();
    });
    return;
  }
  disableSystemProxy();
  isQuitting = true;
});

function resolveIconPath(): string | undefined {
  const candidates = [
    path.join(__dirname, '../../resources/icon.ico'),
    path.join(__dirname, '../../resources/icon.png'),
    path.join(process.resourcesPath, 'icon.ico'),
    path.join(process.resourcesPath, 'icon.png'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

// ─── Window creation ─────────────────────────────────────────
function createWindow(): void {
  const iconPath = resolveIconPath();
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 800,
    minHeight: 560,
    title: 'NetFlo',
    icon: iconPath,
    backgroundColor: '#0f172a', // slate-900 dark background
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0f172a',
      symbolColor: '#94a3b8',
      height: 32,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (engine) {
    engine.setWindow(mainWindow);
  }

  const htmlPath = path.join(__dirname, '../renderer/index.html');
  mainWindow.webContents.on('did-finish-load', () => {
    console.log('[Window] WebContents loaded successfully');
  });
  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error('[Window] Failed to load:', code, desc);
  });
  mainWindow.webContents.on('console-message', (_e, _level, message) => {
    console.log('[Renderer Console]', message);
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else if (fs.existsSync(htmlPath)) {
    mainWindow.loadFile(htmlPath);
  } else if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(htmlPath);
  }

  // Prevent external navigation
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const isDevUrl = process.env.VITE_DEV_SERVER_URL && url.startsWith(process.env.VITE_DEV_SERVER_URL);
    const isLocalhost = isDev && (url.startsWith('http://localhost:5173') || url.startsWith('http://127.0.0.1:5173'));
    const isLocalFile = url.startsWith('file://');
    if (!isDevUrl && !isLocalhost && !isLocalFile) {
      event.preventDefault();
      if (/^https?:/i.test(url)) {
        void shell.openExternal(url);
      }
    }
  });

  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  // Stop bonding, revert system proxy, and quit when window is closed
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      isQuitting = true;
      e.preventDefault();
      const finalizeQuit = () => {
        disableSystemProxy();
        app.quit();
      };
      if (engine && engine.getState().status !== 'stopped') {
        engine.stop().finally(finalizeQuit);
      } else {
        finalizeQuit();
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ─── Tray & Floating Mini Speed Pill ─────────────────────────
function formatMbpsShort(bps: number): string {
  const mbps = (bps * 8) / 1_000_000;
  if (mbps >= 10) return `${mbps.toFixed(0)} Mbps`;
  if (mbps >= 0.1) return `${mbps.toFixed(1)} Mbps`;
  return '0.0 Mbps';
}

function showMainWindow(): void {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  } else {
    createWindow();
  }
}

function updateTrayMenu(state?: NetFloState): void {
  if (!tray || !state) return;
  const isRunning = state.status === 'running';
  const modeOptions: { id: DispatchMode; label: string }[] = [
    { id: 'weighted', label: 'Combine Speed (Smart)' },
    { id: 'round-robin', label: 'Equal Split' },
    { id: 'gaming', label: 'Low Ping (Gaming)' },
    { id: 'failover', label: 'Backup Only' },
  ];

  const contextMenu = Menu.buildFromTemplate([
    { label: `NetFlo — ${isRunning ? 'Active' : 'Idle'}`, enabled: false },
    { type: 'separator' },
    { label: 'Open NetFlo', click: showMainWindow },
    {
      label: isRunning ? 'Stop Combining' : 'Combine My Internet',
      click: () => {
        if (isRunning) engine?.stop();
        else engine?.start();
      },
    },
    {
      label: 'Mode',
      submenu: modeOptions.map(m => ({
        label: m.label,
        type: 'radio' as const,
        checked: state.mode === m.id,
        click: () => engine?.setMode(m.id),
      })),
    },
    {
      label: 'System Proxy (Browsers / Steam)',
      type: 'checkbox',
      checked: state.systemProxyActive,
      enabled: isRunning,
      click: () => engine?.setSystemProxy(!state.systemProxyActive),
    },
    {
      label: 'Floating Speed Pill',
      type: 'checkbox',
      checked: state.miniPillEnabled,
      click: () => engine?.setMiniPill(!state.miniPillEnabled),
    },
    { type: 'separator' },
    {
      label: 'Restore Network Defaults',
      click: () => {
        engine?.restoreNetworkDefaults();
      },
    },
    { type: 'separator' },
    {
      label: 'Quit NetFlo',
      click: () => {
        isQuitting = true;
        closeMiniPill();
        const finalizeQuit = () => {
          disableSystemProxy();
          app.quit();
        };
        if (engine && engine.getState().status !== 'stopped') {
          engine.stop().finally(finalizeQuit);
        } else {
          finalizeQuit();
        }
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

function createTray(): void {
  try {
    const iconPath = resolveIconPath();
    const icon = iconPath
      ? nativeImage.createFromPath(iconPath)
      : nativeImage.createEmpty();
    if (icon.isEmpty()) {
      console.warn('[Tray] Icon not found, skipping tray creation');
      return;
    }
    tray = new Tray(icon);
    tray.setToolTip('NetFlo — Local Network Bonding');
    tray.on('click', showMainWindow);
    tray.on('double-click', showMainWindow);
  } catch (err) {
    console.warn('[Tray] Failed to initialize tray:', err);
  }
}

function syncMiniPill(enabled: boolean): void {
  if (!enabled) {
    closeMiniPill();
    return;
  }
  if (miniPillWindow && !miniPillWindow.isDestroyed()) return;

  try {
    const area = screen.getPrimaryDisplay().workAreaSize;
    miniPillWindow = new BrowserWindow({
      width: 268,
      height: 44,
      x: Math.max(0, area.width - 284),
      y: Math.max(0, area.height - 60),
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      resizable: false,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      *{margin:0;padding:0;box-sizing:border-box}
      body{background:transparent;overflow:hidden;font-family:-apple-system,Segoe UI,sans-serif;user-select:none}
      .pill{height:40px;margin:2px;padding:0 12px;border-radius:999px;background:rgba(12,13,18,0.92);
        border:1px solid rgba(255,255,255,0.12);display:flex;align-items:center;justify-content:space-between;
        color:#f4f4f5;font-size:11px;-webkit-app-region:drag;box-shadow:0 8px 24px rgba(0,0,0,0.5)}
      .left{display:flex;align-items:center;gap:7px;font-weight:600;font-variant-numeric:tabular-nums}
      .dot{width:7px;height:7px;border-radius:50%;background:#10b981}
      .sub{color:#a1a1aa;font-size:10px;font-family:Consolas,monospace;max-width:145px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    </style></head><body><div class="pill"><div class="left"><span class="dot" id="dot"></span><span id="spd">0.0 Mbps</span></div><div class="sub" id="sub">NetFlo</div></div></body></html>`;

    miniPillWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    miniPillWindow.on('closed', () => {
      miniPillWindow = null;
    });
  } catch (err) {
    console.warn('[MiniPill] Failed to create floating speed pill:', err);
  }
}

function closeMiniPill(): void {
  if (miniPillWindow && !miniPillWindow.isDestroyed()) {
    try {
      miniPillWindow.close();
    } catch {}
  }
  miniPillWindow = null;
}

function updatePillAndTooltip(stats: AdapterStats[]): void {
  const now = Date.now();
  if (now - lastPillUpdate < 450) return;
  lastPillUpdate = now;

  let totalRxBps = 0;
  const parts: string[] = [];
  for (const s of stats) {
    const rate = s.osRxBps ?? s.rxBps;
    totalRxBps += rate;
    if (rate > 12_500 || stats.length <= 2) {
      parts.push(`${s.name} ${(rate * 8 / 1_000_000).toFixed(0)}`);
    }
  }
  const totalText = formatMbpsShort(totalRxBps);
  const subText = parts.length > 0 ? parts.join(' + ') : 'Idle';

  if (tray) {
    try {
      tray.setToolTip(`NetFlo: ${totalText} (${subText})`);
    } catch {}
  }

  if (miniPillWindow && !miniPillWindow.isDestroyed() && !miniPillWindow.webContents.isDestroyed()) {
    const isRunning = engine?.getState().status === 'running';
    const js = `(() => {
      const s = document.getElementById('spd');
      const u = document.getElementById('sub');
      const d = document.getElementById('dot');
      if (s) s.textContent = ${JSON.stringify(totalText)};
      if (u) u.textContent = ${JSON.stringify(subText)};
      if (d) d.style.background = ${JSON.stringify(isRunning ? '#10b981' : '#71717a')};
    })();`;
    miniPillWindow.webContents.executeJavaScript(js).catch(() => {});
  }
}

// ─── Re-export for use in ipc handlers ───────────────────────
export { mainWindow };
