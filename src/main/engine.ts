/**
 * engine.ts
 * ─────────────────────────────────────────────────────────────
 * NetFlo Engine — the central orchestrator.
 *
 * Responsibilities:
 *   - Discover and monitor network adapters
 *   - Apply system fixes (WCM, USB metric) on startup
 *   - Manage the connection pool and SOCKS5 proxy server
 *   - Emit real-time state and stats to the renderer via IPC
 *   - Handle start/stop lifecycle
 */

import { EventEmitter } from 'events';
import os from 'os';
import { BrowserWindow, powerMonitor } from 'electron';
import { getAdapters, detectKillerServices } from './network/interfaces';
import { ConnectionPool } from './network/connectionPool';
import { Socks5Server } from './network/socks5Server';
import { HttpProxyServer } from './network/httpProxyServer';
import { BridgeServer } from './network/bridgeServer';
import { pingAllAdapters } from './network/pinger';
import { OsStatsMonitor } from './network/osStats';
import { runNetworkDiagnostics } from './network/diagnostics';
import { applyWcmFix } from './fixes/wcmFix';
import { revertUsbTetherMetrics } from './fixes/metricFix';
import { detectKillerSuite } from './fixes/killerDetect';
import { tetherAssistant } from './fixes/tetherAssistant';
import { resetRoundRobin } from './network/dispatcher';
import { enableSystemProxy, disableSystemProxy, isSystemProxyEnabled } from './network/systemProxy';
import { WintunAdapter } from './network/wintun';
import { QuotaManager } from './fixes/quotaManager';
import { SettingsManager } from './fixes/settingsManager';
import { appDetector } from './network/appDetector';
import type {
  NetFloState,
  NetworkAdapter,
  AdapterStats,
  DispatchMode,
  AdapterQuota,
  AppRule,
  PortRule,
  AutoTurboConfig,
  LanGatewayConfig,
  TetherAssistantState,
  DiagnosticReport,
  UiMode,
  ActiveFlowEntry,
  AppNotice,
} from '../shared/types';
import { IPC } from '../shared/types';

const SOCKS5_PORT = 1080;
const HTTP_PROXY_PORT = 8080;
const BRIDGE_PORT = 1088;
const ADAPTER_POLL_INTERVAL_NORMAL_MS = 3000;
const STATS_PUSH_INTERVAL_NORMAL_MS = 500;
const PING_INTERVAL_NORMAL_MS = 10_000;

const ADAPTER_POLL_INTERVAL_POWERSAVE_MS = 6000;
const STATS_PUSH_INTERVAL_POWERSAVE_MS = 1500;
const PING_INTERVAL_POWERSAVE_MS = 30_000;

function getPrimaryLocalIp(adapters: NetworkAdapter[]): string {
  for (const a of adapters) {
    if (a.status === 'connected' && a.ipv4 && !a.ipv4.startsWith('127.')) {
      return a.ipv4;
    }
  }
  try {
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      for (const info of ifaces[name] || []) {
        if (info.family === 'IPv4' && !info.internal) {
          return info.address;
        }
      }
    }
  } catch {
    // fallback
  }
  return '127.0.0.1';
}

export class NetFloEngine extends EventEmitter {
  private pool: ConnectionPool;
  private socksServer: Socks5Server;
  private httpProxyServer: HttpProxyServer;
  private bridgeServer: BridgeServer;
  private wintun: WintunAdapter | null = null;
  private mainWindow: BrowserWindow | null = null;
  private quotaManager: QuotaManager;
  private settingsManager: SettingsManager;
  private osStats: OsStatsMonitor;
  private pingCache = new Map<number, number>();
  private pingFailCounts = new Map<number, number>();
  private measuredCapacities = new Map<number, number>(); // ifIndex -> bytes/sec from direct diagnostics
  private flowTracker = new Map<string, ActiveFlowEntry>();
  private noticeSeq = 0;

  private state: NetFloState;
  private adapterPollTimer: NodeJS.Timeout | null = null;
  private statsPushTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private telemetryActive = false;

  constructor() {
    super();
    this.quotaManager = new QuotaManager();
    this.settingsManager = new SettingsManager();
    const saved = this.settingsManager.get();

    this.pool = new ConnectionPool();
    this.osStats = new OsStatsMonitor();
    this.socksServer = new Socks5Server(this.pool, saved.lanGateway.socksPort || SOCKS5_PORT, '127.0.0.1', saved.lanGateway.allowedSubnetsOnly);
    this.httpProxyServer = new HttpProxyServer(this.pool, saved.lanGateway.httpPort || HTTP_PROXY_PORT, '127.0.0.1', saved.lanGateway.allowedSubnetsOnly);
    this.bridgeServer = new BridgeServer(this, BRIDGE_PORT);

    this.state = {
      status: 'stopped',
      mode: saved.mode,
      adapters: [],
      stats: [],
      socksPort: saved.lanGateway.socksPort || SOCKS5_PORT,
      wcmFixApplied: false,
      killerWarning: false,
      killerServices: [],
      systemProxyActive: false, // NEVER auto-enable on launch
      wintunActive: false,      // NEVER auto-enable on launch
      quotas: this.quotaManager.getQuotas(),
      meetingShieldActive: saved.meetingShieldActive,
      protectedMeetingCount: 0,
      powerSaveMode: false,
      appRules: saved.appRules,
      portRules: saved.portRules,
      autoTurbo: { ...saved.autoTurbo, active: false },
      lanGateway: {
        enabled: saved.lanGateway.enabled,
        bindHost: saved.lanGateway.enabled ? '0.0.0.0' : '127.0.0.1',
        socksPort: saved.lanGateway.socksPort || SOCKS5_PORT,
        httpPort: saved.lanGateway.httpPort || HTTP_PROXY_PORT,
        allowedSubnetsOnly: saved.lanGateway.allowedSubnetsOnly,
        localIp: '127.0.0.1',
        activeClients: 0,
      },
      tetherAssistant: {
        detected: false,
        status: 'idle',
        wcmProtected: false,
      },
      bridge: {
        enabled: true,
        port: BRIDGE_PORT,
        connectedClients: 0,
      },
      uiMode: saved.uiMode,
      onboardingDismissed: saved.onboardingDismissed,
      miniPillEnabled: saved.miniPillEnabled,
      activeFlows: [],
      unhealthyAdapters: [],
    };

    this.socksServer.setMeetingShield(this.state.meetingShieldActive);
    this.httpProxyServer.setMeetingShield(this.state.meetingShieldActive);
    this.socksServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
    this.httpProxyServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);

    const recordFlow = (ev: { host: string; processName?: string; adapterName: string }) => {
      const label = ev.processName || ev.host;
      const key = `${label}|${ev.adapterName}`;
      const existing = this.flowTracker.get(key);
      if (existing) {
        existing.count++;
        existing.lastSeen = Date.now();
      } else {
        this.flowTracker.set(key, {
          key,
          host: ev.host,
          processName: ev.processName,
          adapterName: ev.adapterName,
          count: 1,
          lastSeen: Date.now(),
        });
        if (this.flowTracker.size > 24) {
          const oldest = this.flowTracker.keys().next().value;
          if (oldest !== undefined) this.flowTracker.delete(oldest);
        }
      }
    };

    this.socksServer.on('log', (msg: string) => this.log(msg));
    this.socksServer.on('flow-activity', recordFlow);
    this.socksServer.on('meeting-protected', () => {
      this.state.protectedMeetingCount++;
      this.pushState();
    });
    this.socksServer.on('client-connected', () => {
      this.state.lanGateway.activeClients = this.socksServer.getActiveClientCount() + this.httpProxyServer.getActiveClientCount();
      this.pushState();
    });
    this.socksServer.on('client-disconnected', () => {
      this.state.lanGateway.activeClients = this.socksServer.getActiveClientCount() + this.httpProxyServer.getActiveClientCount();
      this.pushState();
    });

    this.httpProxyServer.on('log', (msg: string) => this.log(msg));
    this.httpProxyServer.on('flow-activity', recordFlow);
    this.httpProxyServer.on('meeting-protected', () => {
      this.state.protectedMeetingCount++;
      this.pushState();
    });
    this.httpProxyServer.on('client-connected', () => {
      this.state.lanGateway.activeClients = this.socksServer.getActiveClientCount() + this.httpProxyServer.getActiveClientCount();
      this.pushState();
    });
    this.httpProxyServer.on('client-disconnected', () => {
      this.state.lanGateway.activeClients = this.socksServer.getActiveClientCount() + this.httpProxyServer.getActiveClientCount();
      this.pushState();
    });

    this.bridgeServer.on('log', (msg: string) => this.log(msg));

    tetherAssistant.on('log', (msg: string) => this.log(msg));
    tetherAssistant.on('tether-optimized', (adapter: NetworkAdapter) => {
      this.state.tetherAssistant = tetherAssistant.getState();
      this.pushState();
      this.log(`[Tether Assistant] Auto-optimized tether adapter "${adapter.name}" with metric 9999`);
    });

    // Wire quota tracking to connection pool byte counts
    this.pool.setOnBytesTransferred((ifIndex, adapterName, deltaBytes) => {
      const res = this.quotaManager.recordBytes(ifIndex, adapterName, deltaBytes);
      if (res.action === 'disconnect') {
        this.setAdapterIncluded(ifIndex, false);
        this.log(`[Quota Guard] Adapter "${adapterName}" reached daily quota cap! Automatically disconnected from bonding.`);
      } else if (res.warning) {
        this.log(`[Quota Guard] Adapter "${adapterName}" reached 80% of daily data quota limit.`);
      }
    });

    this.quotaManager.on('quota-updated', () => {
      this.state.quotas = this.quotaManager.getQuotas();
      this.pushState();
    });

    // Detect initial battery status and subscribe to power change events
    try {
      if (powerMonitor && typeof powerMonitor.isOnBatteryPower === 'function') {
        this.state.powerSaveMode = powerMonitor.isOnBatteryPower();
        powerMonitor.on('on-battery', () => this.handlePowerModeChange(true));
        powerMonitor.on('on-ac', () => this.handlePowerModeChange(false));
      }
    } catch {
      // powerMonitor may not be available in headless test environments
    }
  }

  setWindow(win: BrowserWindow): void {
    this.mainWindow = win;
  }

  getState(): NetFloState {
    return { ...this.state };
  }

  // ─── System Fixes ─────────────────────────────────────────

  async applySystemFixes(): Promise<void> {
    this.log('[Engine] Applying system fixes...');

    // 1. WCM fix — disable auto-disconnect of Wi-Fi when USB connects
    const wcmResult = applyWcmFix();
    this.state.wcmFixApplied = wcmResult.success;
    if (wcmResult.success) {
      this.log(wcmResult.alreadySet
        ? '[Engine] WCM fix already applied'
        : '[Engine] WCM fix applied — Wi-Fi will stay up with USB tethering');
    } else {
      this.log(`[Engine] WCM fix failed: ${wcmResult.error}`);
    }

    // 2. Detect Killer suite before refreshing adapter flags
    const killer = detectKillerSuite();
    this.state.killerWarning = killer.detected;
    this.state.killerServices = killer.services;

    // 3. Discover adapters (with real link speeds, MTU, and killerDetected flag)
    this.refreshAdapters();

    if (killer.detected) {
      this.log(`[Engine] Killer suite detected: ${killer.services.join(', ')}`);
      this.log(`[Engine] ${killer.recommendation}`);
    }

    this.pushStats();
    this.pushState();
  }

  /** Start lightweight OS NIC telemetry so graphs and speeds update even while idle */
  startTelemetry(): void {
    this.telemetryActive = true;
    if (!this.statsPushTimer) {
      this.statsPushTimer = setInterval(() => this.pushStats(), this.getStatsPushInterval());
    }
    if (!this.adapterPollTimer) {
      this.adapterPollTimer = setInterval(() => this.pollAdapters(), this.getAdapterPollInterval());
    }
    this.pushStats();
  }

  /** Stop background telemetry timers cleanly on app exit */
  stopTelemetry(): void {
    this.telemetryActive = false;
    if (this.adapterPollTimer) { clearInterval(this.adapterPollTimer); this.adapterPollTimer = null; }
    if (this.statsPushTimer)   { clearInterval(this.statsPushTimer);   this.statsPushTimer = null; }
    if (this.pingTimer)        { clearInterval(this.pingTimer);        this.pingTimer = null; }
  }

  // ─── Lifecycle ────────────────────────────────────────────

  async start(): Promise<void> {
    if (this.state.status === 'running') return;

    this.state.status = 'starting';
    this.pushState();
    this.log('[Engine] Starting NetFlo...');

    try {
      // Refresh adapters and update pool
      this.refreshAdapters();
      this.state.lanGateway.localIp = getPrimaryLocalIp(this.state.adapters);
      this.pool.updateAdapters(this.state.adapters);
      this.socksServer.updateAdapters(this.state.adapters, this.state.mode);
      this.httpProxyServer.updateAdapters(this.state.adapters, this.state.mode);

      // Start SOCKS5 proxy
      await this.socksServer.start(this.state.socksPort, this.state.lanGateway.bindHost);
      this.log(`[Engine] SOCKS5 proxy started on ${this.state.lanGateway.bindHost}:${this.state.socksPort}`);

      // Start HTTP CONNECT proxy for LAN & browser support
      await this.httpProxyServer.start(this.state.lanGateway.httpPort, this.state.lanGateway.bindHost);
      this.log(`[Engine] HTTP proxy started on ${this.state.lanGateway.bindHost}:${this.state.lanGateway.httpPort}`);

      // Start local IPC Bridge API for Download Manager integration
      await this.bridgeServer.start();
      this.log(`[Engine] Local Bridge API started on 127.0.0.1:${BRIDGE_PORT}`);

      // Evaluate tether assistant without overriding route metric to 9999.
      // IP_UNICAST_IF already bypasses route metrics for proxied sockets, and forcing
      // metric=9999 starves direct non-proxy apps (qBittorrent, QUIC, games) off 5G tethers.
      tetherAssistant.evaluateAdapters(this.state.adapters, { autoMetricFix: false });
      this.state.tetherAssistant = tetherAssistant.getState();

      // Start stats collection
      this.pool.startStatsCollection();

      // Ensure polling and stats timers are active
      if (!this.adapterPollTimer) {
        this.adapterPollTimer = setInterval(() => this.pollAdapters(), this.getAdapterPollInterval());
      }
      if (!this.statsPushTimer) {
        this.statsPushTimer = setInterval(() => this.pushStats(), this.getStatsPushInterval());
      }

      // Start ping measurements
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.measurePings(), this.getPingInterval());
      this.measurePings(); // immediate first measurement

      this.state.status = 'running';

      this.pushStats();
      this.pushState();
      this.log('[Engine] NetFlo running');

    } catch (e) {
      this.state.status = 'error';
      this.state.errorMessage = String(e);
      this.pushState();
      this.log(`[Engine] Start failed: ${e}`);
    }
  }

  async stop(): Promise<void> {
    if (this.state.status === 'stopped') return;

    this.state.status = 'stopping';
    this.pushState();
    this.log('[Engine] Stopping NetFlo...');

    // Always unconditionally revert and clear Windows system proxy whenever bonding stops
    disableSystemProxy();
    this.state.systemProxyActive = false;

    // Stop Wintun if running
    if (this.wintun) {
      this.wintun.stop();
      this.wintun = null;
      this.state.wintunActive = false;
    }

    // Clear ping timer; only clear poll/stats timers if always-on telemetry is inactive
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    if (!this.telemetryActive) {
      if (this.adapterPollTimer) { clearInterval(this.adapterPollTimer); this.adapterPollTimer = null; }
      if (this.statsPushTimer)   { clearInterval(this.statsPushTimer);   this.statsPushTimer = null; }
    }

    await this.socksServer.stop();
    await this.httpProxyServer.stop();
    await this.bridgeServer.stop();
    this.pool.stopStatsCollection();

    // Revert USB tethering metrics to automatic so network settings are clean
    revertUsbTetherMetrics(this.state.adapters);

    // Flush any pending debounced quota saves to disk
    this.quotaManager.saveToDisk();

    this.state.status = 'stopped';
    this.pushStats();
    this.pushState();
    this.log('[Engine] NetFlo stopped');
  }

  // ─── Mode & Adapter Control ───────────────────────────────

  setMode(mode: DispatchMode): void {
    this.state.mode = mode;
    this.settingsManager.update({ mode });
    resetRoundRobin();
    this.socksServer.updateAdapters(this.state.adapters, mode);
    this.httpProxyServer.updateAdapters(this.state.adapters, mode);
    this.pushState();
    this.log(`[Engine] Mode set to ${mode}`);
  }

  setAdapterIncluded(ifIndex: number, included: boolean): void {
    const adapter = this.state.adapters.find(a => a.ifIndex === ifIndex);
    if (!adapter) return;
    adapter.includedInBonding = included;
    const excluded = this.state.adapters
      .filter(a => a.status === 'connected' && !a.includedInBonding)
      .map(a => a.name);
    this.settingsManager.update({ excludedAdapterNames: excluded });
    this.pool.updateAdapters(this.state.adapters);
    this.socksServer.updateAdapters(this.state.adapters, this.state.mode);
    this.httpProxyServer.updateAdapters(this.state.adapters, this.state.mode);
    this.pushState();
    this.log(`[Engine] Adapter ${adapter.name} ${included ? 'included in' : 'excluded from'} bonding`);
  }

  setSystemProxy(enabled: boolean): void {
    this.state.systemProxyActive = enabled;
    if (this.state.status === 'running') {
      if (enabled) {
        enableSystemProxy(this.state.socksPort, this.state.lanGateway.httpPort);
        tetherAssistant.evaluateAdapters(this.state.adapters, { autoMetricFix: false });
        this.state.tetherAssistant = tetherAssistant.getState();
        this.log('[Engine] Windows system proxy enabled (HTTP/HTTPS and browser traffic routed to NetFlo)');
      } else {
        disableSystemProxy();
        revertUsbTetherMetrics(this.state.adapters);
        tetherAssistant.evaluateAdapters(this.state.adapters, { autoMetricFix: false });
        this.state.tetherAssistant = tetherAssistant.getState();
        this.log('[Engine] Windows system proxy disabled and USB tether metrics restored to automatic');
      }
      this.refreshAdapters();
    }
    this.pushState();
  }

  setWintun(enabled: boolean): void {
    if (enabled) {
      try {
        if (!this.wintun) {
          this.wintun = new WintunAdapter();
        }
        this.wintun.start();
        this.state.wintunActive = true;
        this.log('[Engine] Wintun virtual adapter "NetFlo" started');
      } catch (e) {
        this.log(`[Engine] Wintun start failed: ${e}`);
        this.state.wintunActive = false;
      }
    } else {
      if (this.wintun) {
        this.wintun.stop();
        this.wintun = null;
      }
      this.state.wintunActive = false;
      this.log('[Engine] Wintun virtual adapter stopped');
    }
    this.pushState();
  }

  // ─── Phase 1 Safeguards (Meeting Shield, Power Saver, Quotas) ──

  setMeetingShield(active: boolean): void {
    this.state.meetingShieldActive = active;
    this.settingsManager.update({ meetingShieldActive: active });
    this.socksServer.setMeetingShield(active);
    this.httpProxyServer.setMeetingShield(active);
    this.pushState();
    this.log(`[Meeting Shield] ${active ? 'Enabled — VoIP and conference calls prioritized' : 'Disabled'}`);
  }

  setPowerSave(enabled: boolean): void {
    this.state.powerSaveMode = enabled;
    this.restartTimers();
    this.pushState();
    this.log(`[Engine] Power-Saver mode manually ${enabled ? 'enabled' : 'disabled'}`);
  }

  private handlePowerModeChange(isBattery: boolean): void {
    if (this.state.powerSaveMode === isBattery) return;
    this.state.powerSaveMode = isBattery;
    this.restartTimers();
    this.pushState();
    this.log(isBattery
      ? '[Engine] On Battery Power — Power-Saver mode active (reduced polling frequency)'
      : '[Engine] On AC Power — High performance mode restored');
  }

  private getAdapterPollInterval(): number {
    return this.state.powerSaveMode
      ? ADAPTER_POLL_INTERVAL_POWERSAVE_MS
      : ADAPTER_POLL_INTERVAL_NORMAL_MS;
  }

  private getStatsPushInterval(): number {
    return this.state.powerSaveMode
      ? STATS_PUSH_INTERVAL_POWERSAVE_MS
      : STATS_PUSH_INTERVAL_NORMAL_MS;
  }

  private getPingInterval(): number {
    return this.state.powerSaveMode
      ? PING_INTERVAL_POWERSAVE_MS
      : PING_INTERVAL_NORMAL_MS;
  }

  private restartTimers(): void {
    if (this.adapterPollTimer) { clearInterval(this.adapterPollTimer); this.adapterPollTimer = null; }
    if (this.statsPushTimer)   { clearInterval(this.statsPushTimer);   this.statsPushTimer = null; }
    if (this.pingTimer)        { clearInterval(this.pingTimer);        this.pingTimer = null; }

    if (this.telemetryActive || this.state.status === 'running') {
      this.adapterPollTimer = setInterval(() => this.pollAdapters(), this.getAdapterPollInterval());
      this.statsPushTimer   = setInterval(() => this.pushStats(), this.getStatsPushInterval());
    }
    if (this.state.status === 'running') {
      this.pingTimer = setInterval(() => this.measurePings(), this.getPingInterval());
    }
  }

  setQuota(
    ifIndex: number,
    adapterName: string,
    dailyCapBytes: number | null,
    actionOnExceed: 'disconnect' | 'notify-only' = 'disconnect',
    warningThresholdPercent = 80,
    planPeriod: 'daily' | 'monthly' = 'daily'
  ): AdapterQuota {
    const quota = this.quotaManager.setQuota(
      ifIndex,
      adapterName,
      dailyCapBytes,
      actionOnExceed,
      warningThresholdPercent,
      planPeriod
    );
    this.state.quotas = this.quotaManager.getQuotas();
    this.pushState();
    const capStr = dailyCapBytes !== null ? `${Math.round(dailyCapBytes / (1024 * 1024))} MB` : 'Unlimited';
    this.log(`[Quota Guard] Set ${planPeriod} quota for ${adapterName}: ${capStr} (Action: ${actionOnExceed})`);
    return quota;
  }

  resetQuota(ifIndex: number): void {
    this.quotaManager.resetQuota(ifIndex);
    this.state.quotas = this.quotaManager.getQuotas();
    this.pushState();
    this.log(`[Quota Guard] Reset usage counter for adapter ${ifIndex}`);
  }

  // ─── Phase 2: Per-App Routing & Auto-Turbo ────────────────

  setAppRules(rules: AppRule[]): void {
    this.state.appRules = rules;
    this.settingsManager.update({ appRules: rules });
    this.socksServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
    this.httpProxyServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
    this.pushState();
    this.log(`[Engine] Configured ${rules.length} per-application split-tunneling rules`);
  }

  setPortRules(rules: PortRule[]): void {
    this.state.portRules = rules;
    this.settingsManager.update({ portRules: rules });
    this.socksServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
    this.httpProxyServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
    this.pushState();
    this.log(`[Engine] Configured ${rules.length} port routing rules`);
  }

  setAutoTurbo(config: Partial<AutoTurboConfig>): void {
    this.state.autoTurbo = { ...this.state.autoTurbo, ...config };
    this.settingsManager.update({ autoTurbo: this.state.autoTurbo });
    this.socksServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
    this.httpProxyServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
    this.pushState();
    this.log(
      `[Engine] Dynamic Congestion Assist (Auto-Turbo) ${this.state.autoTurbo.enabled ? 'enabled' : 'disabled'}`
    );
  }

  async getRunningApplications(): Promise<string[]> {
    return appDetector.getRunningApplications();
  }

  // ─── Phase 3: LAN Gateway & Tether Assistant ──────────────

  async setLanGateway(config: Partial<LanGatewayConfig>): Promise<void> {
    this.state.lanGateway = { ...this.state.lanGateway, ...config };

    if (config.enabled !== undefined) {
      this.state.lanGateway.bindHost = config.enabled ? '0.0.0.0' : '127.0.0.1';
    }

    this.settingsManager.update({
      lanGateway: {
        enabled: this.state.lanGateway.enabled,
        allowedSubnetsOnly: this.state.lanGateway.allowedSubnetsOnly,
        socksPort: this.state.lanGateway.socksPort,
        httpPort: this.state.lanGateway.httpPort,
      },
    });

    if (this.state.status === 'running') {
      try {
        await this.socksServer.start(this.state.socksPort, this.state.lanGateway.bindHost);
        await this.httpProxyServer.start(this.state.lanGateway.httpPort, this.state.lanGateway.bindHost);
        this.log(
          `[LAN Gateway] ${this.state.lanGateway.enabled ? 'Activated on 0.0.0.0' : 'Restricted to loopback (127.0.0.1)'} (SOCKS: ${this.state.socksPort}, HTTP: ${this.state.lanGateway.httpPort})`
        );
      } catch (e) {
        this.log(`[LAN Gateway] Failed to restart proxies: ${e}`);
      }
    }

    this.pushState();
  }

  setUiMode(uiMode: UiMode): void {
    this.state.uiMode = uiMode;
    this.settingsManager.update({ uiMode });
    this.pushState();
  }

  setOnboardingDismissed(dismissed: boolean): void {
    this.state.onboardingDismissed = dismissed;
    this.settingsManager.update({ onboardingDismissed: dismissed });
    this.pushState();
  }

  setMiniPill(enabled: boolean): void {
    this.state.miniPillEnabled = enabled;
    this.settingsManager.update({ miniPillEnabled: enabled });
    this.pushState();
  }

  /** One-click safety panic button: restore all Windows network defaults immediately */
  async restoreNetworkDefaults(): Promise<void> {
    if (this.state.status !== 'stopped') {
      await this.stop();
    }
    if (this.wintun) {
      this.wintun.stop();
      this.wintun = null;
    }
    disableSystemProxy();
    revertUsbTetherMetrics(this.state.adapters);
    this.state.systemProxyActive = false;
    this.state.wintunActive = false;
    this.state.lastRestoreTimestamp = Date.now();
    this.refreshAdapters();
    this.emitNotice('success', 'Windows network settings restored to defaults.');
    this.log('[Safety] Restored Windows proxy and interface metrics to defaults');
    this.pushState();
  }

  private emitNotice(level: AppNotice['level'], message: string): void {
    this.noticeSeq++;
    this.state.notice = {
      id: this.noticeSeq,
      level,
      message,
      timestamp: Date.now(),
    };
  }

  optimizeTether(): TetherAssistantState {
    const tether = this.state.adapters.find(a => tetherAssistant.isTetherAdapter(a));
    if (tether) {
      tetherAssistant.optimize(tether);
    } else {
      applyWcmFix();
    }
    this.state.tetherAssistant = tetherAssistant.getState();
    this.refreshAdapters();
    this.pushState();
    return this.state.tetherAssistant;
  }

  /** Run real-world per-adapter speed & bottleneck diagnostics */
  async runDiagnostics(): Promise<DiagnosticReport> {
    this.refreshAdapters();
    this.log('[Diagnostics] Running per-adapter speed and bottleneck checks...');
    const report = await runNetworkDiagnostics({
      adapters: this.state.adapters,
      systemProxyActive: this.state.systemProxyActive,
      engineRunning: this.state.status === 'running',
      mode: this.state.mode,
      killerActive: this.state.killerWarning,
      killerServices: this.state.killerServices,
      autoTurboEnabled: this.state.autoTurbo.enabled,
      autoTurboActive: this.state.autoTurbo.active,
    });
    for (const r of report.adapters) {
      const speedText = r.downloadMbps !== null ? `${r.downloadMbps} Mbps` : `error (${r.error ?? 'failed'})`;
      this.log(`[Diagnostics] ${r.name}: ${speedText}, ping ${r.pingMs}ms, link ${r.linkSpeedMbps} Mbps, metric ${r.metric ?? 'auto'}`);
      if (r.downloadMbps !== null && r.downloadMbps > 0) {
        this.measuredCapacities.set(r.ifIndex, Math.round((r.downloadMbps * 1_000_000) / 8));
      }
      if (r.pingMs > 0 && r.pingMs < 999) {
        this.pingCache.set(r.ifIndex, r.pingMs);
        this.pool.updatePing(r.ifIndex, r.pingMs);
      }
    }
    for (const f of report.findings) {
      this.log(`[Diagnostics] Finding: ${f}`);
    }
    this.pushStats();
    return report;
  }

  // ─── Polling ──────────────────────────────────────────────

  private refreshAdapters(): void {
    const fresh = getAdapters();
    const excludedNames = new Set(this.settingsManager.get().excludedAdapterNames);
    // Preserve includedInBonding state (falling back to persisted exclusions on first load)
    for (const adapter of fresh) {
      const prev = this.state.adapters.find(a => a.ifIndex === adapter.ifIndex);
      if (prev) {
        adapter.includedInBonding = prev.includedInBonding;
      } else if (excludedNames.has(adapter.name)) {
        adapter.includedInBonding = false;
      }
      const desc = (adapter.description || '').toLowerCase();
      adapter.killerDetected =
        this.state.killerWarning &&
        (desc.includes('killer') || adapter.type === 'wifi' || adapter.type === 'ethernet');
    }
    this.state.adapters = fresh;
  }

  private pollAdapters(): void {
    const prev = this.state.adapters.map(a => `${a.ifIndex}:${a.status}:${a.metric ?? ''}`).join(',');
    this.refreshAdapters();
    const curr = this.state.adapters.map(a => `${a.ifIndex}:${a.status}:${a.metric ?? ''}`).join(',');

    // Never auto-override USB tether route metric to 9999 during polling; keep it manual-only
    // so direct non-proxy apps are never starved off faster 5G USB tethers.
    tetherAssistant.evaluateAdapters(this.state.adapters, { autoMetricFix: false });
    this.state.tetherAssistant = tetherAssistant.getState();
    this.state.lanGateway.localIp = getPrimaryLocalIp(this.state.adapters);

    if (prev !== curr) {
      this.pool.updateAdapters(this.state.adapters);
      this.socksServer.updateAdapters(this.state.adapters, this.state.mode);
      this.httpProxyServer.updateAdapters(this.state.adapters, this.state.mode);
      resetRoundRobin();
      this.pushState();
      this.log('[Engine] Adapter change detected — pool updated');
    }
  }

  private async measurePings(): Promise<void> {
    const pings = await pingAllAdapters(this.state.adapters);
    const pingMap = new Map<number, number>();
    const prevUnhealthy = new Set(this.state.unhealthyAdapters);
    const nextUnhealthy: number[] = [];

    for (const [ifIndex, ms] of pings) {
      this.pool.updatePing(ifIndex, ms);
      this.pingCache.set(ifIndex, ms);
      pingMap.set(ifIndex, ms);

      const adapter = this.state.adapters.find(a => a.ifIndex === ifIndex);
      if (ms >= 999) {
        const fails = (this.pingFailCounts.get(ifIndex) ?? 0) + 1;
        this.pingFailCounts.set(ifIndex, fails);
        if (fails >= 2) {
          nextUnhealthy.push(ifIndex);
          if (!prevUnhealthy.has(ifIndex) && adapter) {
            const healthyOther = this.state.adapters.find(
              a => a.ifIndex !== ifIndex && a.status === 'connected' && a.includedInBonding && (this.pingCache.get(a.ifIndex) ?? 0) < 999
            );
            const msg = healthyOther
              ? `${adapter.name} lost internet — routing new connections through ${healthyOther.name}`
              : `${adapter.name} lost internet reachability`;
            this.emitNotice('warning', msg);
            this.log(`[Health] ${msg}`);
          }
        }
      } else {
        this.pingFailCounts.set(ifIndex, 0);
        if (prevUnhealthy.has(ifIndex) && adapter) {
          const msg = `${adapter.name} internet restored (${ms} ms)`;
          this.emitNotice('success', msg);
          this.log(`[Health] ${msg}`);
        }
      }
    }

    this.state.unhealthyAdapters = nextUnhealthy;
    this.socksServer.updatePings(pingMap);
    this.httpProxyServer.updatePings(pingMap);
    if (prevUnhealthy.size !== nextUnhealthy.length || nextUnhealthy.some(id => !prevUnhealthy.has(id))) {
      this.pushState();
    }
  }

  // ─── IPC Push Helpers ─────────────────────────────────────

  private sendToRenderer(channel: string, ...args: any[]): void {
    try {
      if (
        this.mainWindow &&
        !this.mainWindow.isDestroyed() &&
        !this.mainWindow.webContents.isDestroyed()
      ) {
        this.mainWindow.webContents.send(channel, ...args);
      }
    } catch {
      // Ignore destroyed webContents / reload race condition
    }
  }

  private pushState(): void {
    this.sendToRenderer(IPC.STATE_UPDATE, this.state);
    this.emit('state-changed', this.state);
  }

  private pushStats(): void {
    // 1. Sample both proxy-bonded stats and native OS NIC counters
    const proxyStatsList = this.pool.getStats();
    const proxyByIndex = new Map<number, AdapterStats>();
    for (const ps of proxyStatsList) {
      proxyByIndex.set(ps.ifIndex, ps);
    }

    const osSamples = this.osStats.sample(this.state.adapters);

    // 2. Build merged stats covering all connected adapters (even when idle or proxy-bypassed)
    const merged: AdapterStats[] = [];
    const capacityMap = new Map<number, number>();

    for (const adapter of this.state.adapters) {
      if (adapter.status !== 'connected' && !proxyByIndex.has(adapter.ifIndex)) continue;

      const ps = proxyByIndex.get(adapter.ifIndex);
      const osSample = osSamples.get(adapter.ifIndex);

      // Keep adapter link speed and MTU fresh from zero-cost GetIfEntry2 read
      if (osSample) {
        adapter.speedMbps = osSample.info.speedMbps;
        adapter.rxSpeedMbps = osSample.info.rxSpeedMbps;
        adapter.txSpeedMbps = osSample.info.txSpeedMbps;
        adapter.mtu = osSample.info.mtu;
      }

      const rxBps = ps?.rxBps ?? 0;
      const txBps = ps?.txBps ?? 0;
      const osRxBps = osSample?.rxBps ?? 0;
      const osTxBps = osSample?.txBps ?? 0;
      const directBypassRxBps = Math.max(0, osRxBps - rxBps);
      const directBypassTxBps = Math.max(0, osTxBps - txBps);
      const peakRxBps = Math.max(ps?.peakRxBps ?? 0, osRxBps);

      // Feed weighted dispatch strictly from proxy-measured peak or direct diagnostic speed test.
      // Never feed osRxBps here, because non-proxy apps (e.g. qBittorrent on Wi-Fi) create a
      // feedback loop that starves the secondary adapter in Combine Speed (Smart) mode.
      const dispatchCapacityBps = Math.max(
        ps?.peakRxBps ?? 0,
        this.measuredCapacities.get(adapter.ifIndex) ?? 0
      );
      if (dispatchCapacityBps > 0) {
        capacityMap.set(adapter.ifIndex, dispatchCapacityBps);
      }

      merged.push({
        ifIndex: adapter.ifIndex,
        name: adapter.name,
        txBytes: ps?.txBytes ?? 0,
        rxBytes: ps?.rxBytes ?? 0,
        txBps,
        rxBps,
        osTxBps,
        osRxBps,
        osSessionTxBytes: osSample?.sessionTxBytes ?? 0,
        osSessionRxBytes: osSample?.sessionRxBytes ?? 0,
        directBypassRxBps,
        directBypassTxBps,
        peakRxBps,
        inErrors: osSample?.inErrors ?? 0,
        outErrors: osSample?.outErrors ?? 0,
        inDiscards: osSample?.inDiscards ?? 0,
        outDiscards: osSample?.outDiscards ?? 0,
        pingMs: ps?.pingMs || this.pingCache.get(adapter.ifIndex) || 0,
        activeConnections: ps?.activeConnections ?? 0,
      });
    }

    this.state.stats = merged;
    this.socksServer.updateCapacities(capacityMap);
    this.httpProxyServer.updateCapacities(capacityMap);

    this.state.bridge.connectedClients = this.bridgeServer.getClientCount();
    this.state.lanGateway.activeClients =
      this.socksServer.getActiveClientCount() + this.httpProxyServer.getActiveClientCount();

    // Evaluate Auto-Turbo Congestion Assist using combined real demand (max of proxy & OS)
    if (this.state.autoTurbo.enabled && this.state.status === 'running') {
      let secondaryIndex = this.state.autoTurbo.secondaryAdapterIndex;
      const connected = this.state.adapters.filter(
        a => a.status === 'connected' && a.includedInBonding && a.ipv4
      );
      if (secondaryIndex === null && connected.length > 1) {
        const tether = connected.find(a => a.type === 'usb-tether');
        if (tether) {
          secondaryIndex = tether.ifIndex;
        } else {
          const sorted = [...connected].sort((a, b) => (a.speedMbps || 100) - (b.speedMbps || 100));
          secondaryIndex = sorted[0].ifIndex;
        }
      }

      if (secondaryIndex !== null) {
        let proxyTotalBps = 0;
        let osTotalBps = 0;
        for (const s of this.state.stats) {
          proxyTotalBps += (s.rxBps + s.txBps);
          osTotalBps += ((s.osRxBps ?? 0) + (s.osTxBps ?? 0));
        }
        const totalBps = Math.max(proxyTotalBps, osTotalBps);
        const primaryStat = this.state.stats.find(s => s.ifIndex !== secondaryIndex);
        const primaryPing = primaryStat?.pingMs ?? 0;

        const shouldTurbo =
          totalBps >= this.state.autoTurbo.highThroughputThresholdBps ||
          (primaryPing > 0 && primaryPing >= this.state.autoTurbo.highLatencyThresholdMs);

        if (shouldTurbo && !this.state.autoTurbo.active) {
          this.state.autoTurbo.active = true;
          this.socksServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
          this.httpProxyServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
          this.log(
            `[Auto-Turbo] High demand detected (${(totalBps / (1024 * 1024)).toFixed(1)} MB/s, Ping: ${primaryPing}ms) — Engaging secondary link`
          );
          this.pushState();
        } else if (!shouldTurbo && this.state.autoTurbo.active) {
          if (
            totalBps < this.state.autoTurbo.highThroughputThresholdBps * 0.5 &&
            (primaryPing === 0 || primaryPing < this.state.autoTurbo.highLatencyThresholdMs * 0.8)
          ) {
            this.state.autoTurbo.active = false;
            this.socksServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
            this.httpProxyServer.updateRules(this.state.appRules, this.state.portRules, this.state.autoTurbo);
            this.log('[Auto-Turbo] Traffic normalized — Secondary link returned to standby');
            this.pushState();
          }
        }
      }
    }

    // Refresh recent proxied flows (prune idle entries older than 60s)
    const cutoff = Date.now() - 60_000;
    for (const [k, v] of this.flowTracker.entries()) {
      if (v.lastSeen < cutoff) this.flowTracker.delete(k);
    }
    this.state.activeFlows = Array.from(this.flowTracker.values())
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .slice(0, 12);

    this.sendToRenderer(IPC.STATS_UPDATE, this.state.stats);
    this.emit('stats-changed', this.state.stats, this.state.activeFlows);
  }

  private log(msg: string): void {
    console.log(msg);
    this.sendToRenderer(IPC.LOG, msg);
  }
}
