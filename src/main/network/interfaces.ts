import os from 'os';
import { execSync } from 'child_process';
import { getInterfaceInfo } from './osStats';
import type { NetworkAdapter, AdapterType, AdapterStatus } from '../../shared/types';

// ─── Interface Discovery ──────────────────────────────────────
// Combines Node.js os.networkInterfaces(), netsh, and native
// iphlpapi GetIfEntry2 telemetry for real link speeds & MTU.

interface NetshInterface {
  alias: string;
  ifIndex: number;
  metric?: number;
  type: string;
}

/** Parse `netsh interface ip show interfaces` output */
function parseNetshInterfaces(): Map<string, NetshInterface> {
  const result = new Map<string, NetshInterface>();
  try {
    const out = execSync('netsh interface ip show interfaces', {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });

    for (const line of out.split(/\r?\n/)) {
      const tokens = line.trim().split(/\s+/);
      if (tokens.length >= 5 && /^\d+$/.test(tokens[0]) && /^\d+$/.test(tokens[1])) {
        const ifIndex = parseInt(tokens[0], 10);
        const metric = parseInt(tokens[1], 10);
        const name = tokens.slice(4).join(' ');
        result.set(name, {
          alias: name,
          ifIndex,
          metric,
          type: 'unknown',
        });
      }
    }
  } catch {
    // netsh can fail in limited contexts; fall back gracefully
  }
  return result;
}

/** Parse `netsh interface ipv6 show interfaces` metrics keyed by ifIndex */
function parseNetshIpv6Metrics(): Map<number, number> {
  const result = new Map<number, number>();
  try {
    const out = execSync('netsh interface ipv6 show interfaces', {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });

    for (const line of out.split(/\r?\n/)) {
      const tokens = line.trim().split(/\s+/);
      if (tokens.length >= 5 && /^\d+$/.test(tokens[0]) && /^\d+$/.test(tokens[1])) {
        const ifIndex = parseInt(tokens[0], 10);
        const metric = parseInt(tokens[1], 10);
        result.set(ifIndex, metric);
      }
    }
  } catch {
    // ignore
  }
  return result;
}

/** Get default gateway for each interface via route table */
function parseGateways(): Map<number, string> {
  const gateways = new Map<number, string>();
  try {
    const out = execSync('netsh interface ip show route', {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    for (const line of out.split(/\r?\n/)) {
      const tokens = line.trim().split(/\s+/);
      if (tokens.includes('0.0.0.0/0')) {
        const prefixIdx = tokens.indexOf('0.0.0.0/0');
        if (tokens.length > prefixIdx + 2) {
          const gwIdx = parseInt(tokens[prefixIdx + 1], 10);
          const gateway = tokens[prefixIdx + 2];
          if (!isNaN(gwIdx) && /^\d+\.\d+\.\d+\.\d+$/.test(gateway)) {
            gateways.set(gwIdx, gateway);
          }
        }
      }
    }
  } catch {
    // ignore
  }
  return gateways;
}

/** Detect Killer Network suite — delegates to killerDetect.ts for accurate active service matching */
export function detectKillerServices(): string[] {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { detectKillerSuite } = require('../fixes/killerDetect');
    return detectKillerSuite().services;
  } catch {
    return [];
  }
}

function isPseudoInterface(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n.includes('loopback') ||
    n.includes('isatap') ||
    n.includes('teredo') ||
    n.includes('6to4') ||
    n.includes('pseudo-interface') ||
    n.includes('iphttps') ||
    n.includes('wi-fi direct') ||
    n.startsWith('local area connection*')
  );
}

/** Classify adapter type from its name and description */
function classifyAdapter(name: string, internal: boolean, description = ''): AdapterType {
  const combined = (name + ' ' + description).toLowerCase();
  if (internal || isPseudoInterface(name)) return 'virtual';
  if (combined.includes('wi-fi') || combined.includes('wifi') || combined.includes('wireless') || combined.includes('wlan') || combined.includes('802.11')) return 'wifi';
  if (combined.includes('rndis') || combined.includes('usb') || combined.includes('tether') || combined.includes('mobile') || combined.includes('ncm') || combined.includes('remote ndis') || combined.includes('apple mobile')) return 'usb-tether';
  if (combined.includes('ethernet') || combined.includes('local area') || combined.includes('realtek') || combined.includes('intel') || combined.includes('killer') || combined.includes('gigabit') || combined.includes('lan')) return 'ethernet';
  return 'unknown';
}

let _cachedDescriptions: Map<string, string> = new Map();
let _lastDescriptionsTime = 0;
const DESCRIPTIONS_CACHE_TTL_MS = 60_000;

/** Get hardware descriptions for interfaces via PowerShell on Windows */
function getAdapterDescriptions(): Map<string, string> {
  const now = Date.now();
  if (_cachedDescriptions.size > 0 && now - _lastDescriptionsTime < DESCRIPTIONS_CACHE_TTL_MS) {
    return _cachedDescriptions;
  }
  const map = new Map<string, string>();
  if (process.platform !== 'win32') return map;
  try {
    const out = execSync(
      'powershell -NoProfile -NonInteractive -Command "Get-NetAdapter | Select-Object ifIndex, Name, InterfaceDescription | ConvertTo-Json"',
      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
    );
    const parsed = JSON.parse(out);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of list) {
      if (item && item.InterfaceDescription) {
        if (item.Name) map.set(item.Name, String(item.InterfaceDescription));
        if (item.ifIndex) map.set(String(item.ifIndex), String(item.InterfaceDescription));
      }
    }
    _cachedDescriptions = map;
    _lastDescriptionsTime = now;
  } catch {
    // Graceful fallback if PowerShell is restricted
  }
  return map.size > 0 ? map : _cachedDescriptions;
}

/** Get all network adapters on this machine */
export function getAdapters(): NetworkAdapter[] {
  const nodeIfaces = os.networkInterfaces();
  const netshIfaces = parseNetshInterfaces();
  const ipv6Metrics = parseNetshIpv6Metrics();
  const gateways = parseGateways();
  const descriptions = getAdapterDescriptions();
  const adapters: NetworkAdapter[] = [];

  for (const [name, addresses] of Object.entries(nodeIfaces)) {
    if (!addresses || addresses.length === 0) continue;

    // Skip loopback, tunnel and virtual pseudo-interfaces
    if (isPseudoInterface(name) || addresses.some(a => a.internal)) continue;

    const ipv4Addr = addresses.find(a => a.family === 'IPv4');
    const ipv6Addr = addresses.find(a => a.family === 'IPv6' && !a.address.startsWith('fe80'));
    const mac = ipv4Addr?.mac ?? ipv6Addr?.mac ?? '00:00:00:00:00:00';

    const netsh = netshIfaces.get(name);
    const ifIndex = netsh?.ifIndex ?? 0;
    const gateway = ifIndex ? gateways.get(ifIndex) : undefined;
    const info = ifIndex ? getInterfaceInfo(ifIndex) : null;

    const desc =
      (info?.description || '') ||
      descriptions.get(name) ||
      (ifIndex ? descriptions.get(String(ifIndex)) : '') ||
      '';
    const type = classifyAdapter(name, false, desc);
    const status: AdapterStatus = ipv4Addr ? 'connected' : 'disconnected';

    adapters.push({
      ifIndex,
      name,
      alias: netsh?.alias ?? info?.alias ?? name,
      description: desc || undefined,
      type,
      status,
      ipv4: ipv4Addr?.address,
      ipv6: ipv6Addr?.address,
      mac,
      speedMbps: info?.speedMbps ?? 0,
      rxSpeedMbps: info?.rxSpeedMbps ?? 0,
      txSpeedMbps: info?.txSpeedMbps ?? 0,
      mtu: info?.mtu,
      gateway,
      metric: netsh?.metric,
      ipv6Metric: ifIndex ? ipv6Metrics.get(ifIndex) : undefined,
      includedInBonding: status === 'connected' && type !== 'virtual',
      killerDetected: false, // updated by engine after detectKillerSuite()
    });
  }

  // Also pick up disconnected physical adapters that netsh knows about
  for (const [name, ni] of netshIfaces.entries()) {
    if (isPseudoInterface(name) || adapters.find(a => a.name === name)) continue;
    const info = getInterfaceInfo(ni.ifIndex);
    const desc =
      (info?.description || '') ||
      descriptions.get(name) ||
      descriptions.get(String(ni.ifIndex)) ||
      '';
    const type = classifyAdapter(name, false, desc);
    adapters.push({
      ifIndex: ni.ifIndex,
      name,
      alias: ni.alias,
      description: desc || undefined,
      type,
      status: 'disconnected',
      mac: '00:00:00:00:00:00',
      speedMbps: info?.speedMbps ?? 0,
      rxSpeedMbps: info?.rxSpeedMbps ?? 0,
      txSpeedMbps: info?.txSpeedMbps ?? 0,
      mtu: info?.mtu,
      metric: ni.metric,
      ipv6Metric: ipv6Metrics.get(ni.ifIndex),
      includedInBonding: false,
      killerDetected: false,
    });
  }

  return adapters.sort((a, b) => a.ifIndex - b.ifIndex);
}

/** Poll adapter link speeds (Mbps) via native iphlpapi GetIfEntry2 */
export function getAdapterSpeeds(): Map<string, number> {
  const speeds = new Map<string, number>();
  const netshIfaces = parseNetshInterfaces();
  for (const [name, ni] of netshIfaces.entries()) {
    const info = getInterfaceInfo(ni.ifIndex);
    speeds.set(name, info?.speedMbps ?? 0);
  }
  return speeds;
}
