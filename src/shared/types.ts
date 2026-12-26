// ============================================================
// NetFlo — Shared Types
// Used by both main process and renderer (via IPC)
// ============================================================

export type AdapterType = 'wifi' | 'ethernet' | 'usb-tether' | 'virtual' | 'unknown';
export type AdapterStatus = 'connected' | 'disconnected' | 'disabled';
export type DispatchMode = 'round-robin' | 'weighted' | 'failover' | 'gaming';
export type NetFloStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

export interface NetworkAdapter {
  /** Interface index from Windows (matches IP_UNICAST_IF) */
  ifIndex: number;
  /** Human-readable name, e.g. "Wi-Fi" */
  name: string;
  /** Internal GUID/alias used by netsh */
  alias: string;
  /** Hardware interface description */
  description?: string;
  type: AdapterType;
  status: AdapterStatus;
  /** IPv4 address if connected */
  ipv4?: string;
  /** IPv6 address if connected */
  ipv6?: string;
  /** MAC address */
  mac: string;
  /** Link speed in Mbps (0 if disconnected) */
  speedMbps: number;
  /** Receive link speed in Mbps if available */
  rxSpeedMbps?: number;
  /** Transmit link speed in Mbps if available */
  txSpeedMbps?: number;
  /** Interface MTU in bytes */
  mtu?: number;
  /** Gateway IP for this adapter */
  gateway?: string;
  /** Current IPv4 route metric (lower = preferred by Windows) */
  metric?: number;
  /** Current IPv6 route metric if available */
  ipv6Metric?: number;
  /** Whether this adapter is currently included in NetFlo bonding */
  includedInBonding: boolean;
  /** Whether Killer Network prioritization is detected on this adapter */
  killerDetected: boolean;
}

export interface AdapterStats {
  ifIndex: number;
  name: string;
  /** Cumulative bytes sent through NetFlo proxy */
  txBytes: number;
  /** Cumulative bytes received through NetFlo proxy */
  rxBytes: number;
  /** Bytes per second sent through NetFlo proxy */
  txBps: number;
  /** Bytes per second received through NetFlo proxy */
  rxBps: number;
  /** Total OS NIC bytes per second sent (all apps, including non-proxy) */
  osTxBps?: number;
  /** Total OS NIC bytes per second received (all apps, including non-proxy) */
  osRxBps?: number;
  /** Total OS NIC bytes sent in current app session */
  osSessionTxBytes?: number;
  /** Total OS NIC bytes received in current app session */
  osSessionRxBytes?: number;
  /** Traffic bypassing NetFlo proxy (osRxBps - rxBps) */
  directBypassRxBps?: number;
  /** Traffic bypassing NetFlo proxy (osTxBps - txBps) */
  directBypassTxBps?: number;
  /** Recent peak receive rate observed on this adapter (bytes/sec) */
  peakRxBps?: number;
  /** Packet errors/discards delta reported by OS */
  inErrors?: number;
  outErrors?: number;
  inDiscards?: number;
  outDiscards?: number;
  /** Ping to 8.8.8.8 in ms (updated every ~5-10s) */
  pingMs: number;
  /** Number of active connections routed through this adapter */
  activeConnections: number;
}

export interface AdapterDiagnosticResult {
  ifIndex: number;
  name: string;
  type: AdapterType;
  linkSpeedMbps: number;
  mtu: number;
  ipv4?: string;
  ipv6?: string;
  metric?: number;
  ipv6Metric?: number;
  pingMs: number;
  downloadMbps: number | null;
  error?: string;
  warnings: string[];
}

export interface DiagnosticReport {
  timestamp: number;
  systemProxyActive: boolean;
  engineRunning: boolean;
  mode: DispatchMode;
  killerActive: boolean;
  killerServices: string[];
  autoTurboActive: boolean;
  adapters: AdapterDiagnosticResult[];
  combinedDownloadMbps?: number | null;
  combinedGainPercent?: number | null;
  shareSummary?: string;
  findings: string[];
}

export type UiMode = 'simple' | 'advanced';

export interface ActiveFlowEntry {
  key: string;
  host: string;
  processName?: string;
  adapterName: string;
  count: number;
  lastSeen: number;
}

export interface AppNotice {
  id: number;
  level: 'info' | 'warning' | 'success';
  message: string;
  timestamp: number;
}

export interface AdapterQuota {
  ifIndex: number;
  adapterName: string;
  dailyCapBytes: number | null; // e.g. 1024 * 1024 * 1024 (1 GB), null = unlimited
  usedTodayBytes: number;       // total rxBytes + txBytes counted in current period
  lastResetDate: string;        // YYYY-MM-DD (daily) or YYYY-MM (monthly)
  planPeriod?: 'daily' | 'monthly';
  actionOnExceed: 'disconnect' | 'notify-only';
  warningThresholdPercent: number; // default 80
  warningTriggered: boolean;
  capExceeded: boolean;
}

export interface AutoTurboConfig {
  enabled: boolean;
  active: boolean;
  highThroughputThresholdBps: number; // default 10 * 1024 * 1024 (10 MB/s)
  highLatencyThresholdMs: number;     // default 150 ms
  secondaryAdapterIndex: number | null; // tethering adapter on standby
}

export interface LanGatewayConfig {
  enabled: boolean;
  bindHost: string; // '127.0.0.1' or '0.0.0.0'
  socksPort: number; // default 1080
  httpPort: number;  // default 8080
  allowedSubnetsOnly: boolean; // default true (RFC1918 private IPs only)
  localIp: string;
  activeClients: number;
}

export interface TetherAssistantState {
  detected: boolean;
  adapterName?: string;
  ifIndex?: number;
  status: 'idle' | 'detected' | 'optimized' | 'error';
  lastOptimizedTime?: number;
  wcmProtected: boolean;
}

export interface BridgeState {
  enabled: boolean;
  port: number; // 1088
  connectedClients: number;
}

export interface NetFloState {
  status: NetFloStatus;
  mode: DispatchMode;
  adapters: NetworkAdapter[];
  stats: AdapterStats[];
  socksPort: number;
  errorMessage?: string;
  wcmFixApplied: boolean;
  killerWarning: boolean;
  /** Names of Killer services detected */
  killerServices: string[];
  /** Whether Windows System Proxy is enabled pointing to NetFlo */
  systemProxyActive: boolean;
  /** Whether Wintun Virtual Adapter is active */
  wintunActive: boolean;
  /** Quotas configured for adapters */
  quotas: AdapterQuota[];
  /** Whether Zero-Drop Meeting Shield is active */
  meetingShieldActive: boolean;
  /** Number of meeting flows protected */
  protectedMeetingCount: number;
  /** Whether power-saver mode is active (on battery) */
  powerSaveMode: boolean;
  /** Per-App routing rules */
  appRules: AppRule[];
  /** Port-specific routing rules */
  portRules: PortRule[];
  /** Dynamic congestion assist & auto-turbo configuration */
  autoTurbo: AutoTurboConfig;
  /** LAN Gateway & Hotspot Share */
  lanGateway: LanGatewayConfig;
  /** One-Click Phone Tether Assistant */
  tetherAssistant: TetherAssistantState;
  /** Local IPC Bridge to Download Manager */
  bridge: BridgeState;
  /** Simple vs Advanced UI mode */
  uiMode: UiMode;
  /** Whether first-run onboarding guide has been dismissed */
  onboardingDismissed: boolean;
  /** Whether always-on-top mini floating speed pill is shown */
  miniPillEnabled: boolean;
  /** Active recent proxied app flows */
  activeFlows: ActiveFlowEntry[];
  /** Last network-defaults restore timestamp */
  lastRestoreTimestamp?: number;
  /** Recent user-facing status notice (e.g. Wi-Fi failover) */
  notice?: AppNotice;
  /** IfIndices currently failing reachability checks */
  unhealthyAdapters: number[];
}

export interface AppRule {
  id: string;
  /** Process name, e.g. "steam.exe" */
  processName: string;
  /** null = use global mode */
  mode: DispatchMode | null;
  /** null = all adapters, otherwise pin to specific adapter ifIndex */
  pinnedAdapterIndex: number | null;
  enabled: boolean;
}

export interface PortRule {
  id: string;
  protocol: 'tcp' | 'udp' | 'both';
  port: number;
  /** null = use global mode */
  mode: DispatchMode | null;
  pinnedAdapterIndex: number | null;
  enabled: boolean;
  description: string;
}

/** IPC channel names (type-safe) */
export const IPC = {
  // Main → Renderer
  STATE_UPDATE: 'netflo:state-update',
  STATS_UPDATE: 'netflo:stats-update',
  ADAPTER_CHANGE: 'netflo:adapter-change',
  LOG: 'netflo:log',

  // Renderer → Main
  GET_STATE: 'netflo:get-state',
  SET_MODE: 'netflo:set-mode',
  SET_ADAPTER_INCLUDED: 'netflo:set-adapter-included',
  SET_SYSTEM_PROXY: 'netflo:set-system-proxy',
  SET_WINTUN: 'netflo:set-wintun',
  START: 'netflo:start',
  STOP: 'netflo:stop',
  APPLY_FIXES: 'netflo:apply-fixes',
  OPEN_KILLER_SETTINGS: 'netflo:open-killer-settings',
  GET_QUOTAS: 'netflo:get-quotas',
  SET_QUOTA: 'netflo:set-quota',
  RESET_QUOTA: 'netflo:reset-quota',
  SET_POWER_SAVE: 'netflo:set-power-save',
  SET_MEETING_SHIELD: 'netflo:set-meeting-shield',
  GET_APP_RULES: 'netflo:get-app-rules',
  SET_APP_RULES: 'netflo:set-app-rules',
  GET_PORT_RULES: 'netflo:get-port-rules',
  SET_PORT_RULES: 'netflo:set-port-rules',
  GET_RUNNING_APPS: 'netflo:get-running-apps',
  SET_AUTO_TURBO: 'netflo:set-auto-turbo',
  SET_LAN_GATEWAY: 'netflo:set-lan-gateway',
  OPTIMIZE_TETHER: 'netflo:optimize-tether',
  RUN_DIAGNOSTICS: 'netflo:run-diagnostics',
  SET_UI_MODE: 'netflo:set-ui-mode',
  SET_ONBOARDING_DISMISSED: 'netflo:set-onboarding-dismissed',
  SET_MINI_PILL: 'netflo:set-mini-pill',
  RESTORE_DEFAULTS: 'netflo:restore-defaults',
} as const;


/** Default gaming mode UDP ports — game server traffic */
export const GAMING_UDP_PORTS = new Set([
  27015, 27016, 27017, 27018, 27019, 27020, // Steam game servers
  3074,  // Xbox Live / Call of Duty
  7777,  // Unreal Engine games
  25565, // Minecraft
  5795,  // Rocket League
  6250,  // Rocket League
  7000, 7001, 7002, // various games
  9308,  // Rust
  28015, 28016, // Rust
  4380,  // Steam peer-to-peer
  443,   // keep this as fallback TCP
]);

/** Meeting & VoIP ports prioritized by Meeting Shield */
export const MEETING_PORTS = new Set([
  3478, 3479, 3480, 3481, // STUN / TURN / Teams
  5004, 5005,             // RTP Audio/Video
  5060, 5061,             // SIP
  8801, 8802,             // Zoom Media
]);

/** Known meeting domains */
export const MEETING_DOMAINS = [
  'zoom.us',
  'teams.microsoft.com',
  'skype.com',
  'discord.gg',
  'discord.media',
  'meet.google.com',
  'webex.com',
];

/** Ports considered "download" traffic — will be load-balanced */
export const DOWNLOAD_PORTS = new Set([80, 443, 8080]);

