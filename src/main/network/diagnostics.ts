/**
 * diagnostics.ts
 * -------------------------------------------------------------
 * Real-world per-adapter bandwidth & bottleneck diagnostic runner.
 *
 * Tests each connected adapter directly through IP_UNICAST_IF
 * (bypassing Windows default route selection) and inspects link speed,
 * MTU, IPv4/IPv6 metrics, Killer NDIS services, System Proxy state,
 * and Auto-Turbo standby gating to pinpoint whether slow speeds come
 * from NetFlo configuration or external USB/carrier/hardware limits.
 */

import tls from 'tls';
import { createBoundConnection } from './windowsBinding';
import { pingAdapter } from './pinger';
import { getInterfaceInfo } from './osStats';
import type {
  NetworkAdapter,
  AdapterDiagnosticResult,
  DiagnosticReport,
  DispatchMode,
} from '../../shared/types';

const TEST_HOST = 'speed.cloudflare.com';
const TEST_BYTES = 10_000_000; // 10 MB per adapter
const TEST_TIMEOUT_MS = 8_000;

async function measureAdapterDownloadMbps(ifIndex: number): Promise<{ mbps: number | null; error?: string }> {
  return new Promise(async resolve => {
    let settled = false;
    let rawSock: any = null;
    let tlsSock: tls.TLSSocket | null = null;
    let bytes = 0;
    let startMs = 0;

    const finish = (mbps: number | null, error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { tlsSock?.destroy(); } catch {}
      try { rawSock?.destroy(); } catch {}
      resolve({ mbps, error });
    };

    const timer = setTimeout(() => {
      if (bytes > 250_000 && startMs > 0) {
        const dtSec = Math.max(0.1, (Date.now() - startMs) / 1000);
        const mbps = Number(((bytes * 8) / 1_000_000 / dtSec).toFixed(1));
        finish(mbps);
      } else {
        finish(null, 'Timed out waiting for response');
      }
    }, TEST_TIMEOUT_MS);

    try {
      rawSock = await createBoundConnection(ifIndex, TEST_HOST, 443);
      if (settled) {
        rawSock.destroy();
        return;
      }

      tlsSock = tls.connect({ socket: rawSock, servername: TEST_HOST });
      let headersParsed = false;
      let headerBuf = '';

      tlsSock.once('secureConnect', () => {
        startMs = Date.now();
        tlsSock?.write(
          `GET /__down?bytes=${TEST_BYTES} HTTP/1.1\r\nHost: ${TEST_HOST}\r\nConnection: close\r\n\r\n`
        );
      });

      tlsSock.on('data', chunk => {
        if (!headersParsed) {
          headerBuf += chunk.toString('latin1');
          const idx = headerBuf.indexOf('\r\n\r\n');
          if (idx !== -1) {
            headersParsed = true;
            // Measure payload bytes only once headers end
            const after = Buffer.byteLength(headerBuf.slice(idx + 4), 'latin1');
            bytes += after;
          } else if (bodyLenCheck(headerBuf.length)) {
            headersParsed = true;
          }
          return;
        }
        bytes += chunk.length;
      });

      tlsSock.once('end', () => {
        if (bytes === 0 || startMs === 0) {
          finish(null, 'No payload received');
          return;
        }
        const dtSec = Math.max(0.05, (Date.now() - startMs) / 1000);
        const mbps = Number(((bytes * 8) / 1_000_000 / dtSec).toFixed(1));
        finish(mbps);
      });

      tlsSock.once('error', err => {
        finish(null, err.message);
      });
    } catch (e: any) {
      finish(null, e?.message || String(e));
    }
  });
}

function bodyLenCheck(len: number): boolean {
  return len > 16384;
}

export interface DiagnosticContext {
  adapters: NetworkAdapter[];
  systemProxyActive: boolean;
  engineRunning: boolean;
  mode: DispatchMode;
  killerActive: boolean;
  killerServices: string[];
  autoTurboEnabled: boolean;
  autoTurboActive: boolean;
}

export async function runNetworkDiagnostics(ctx: DiagnosticContext): Promise<DiagnosticReport> {
  const connected = ctx.adapters.filter(a => a.status === 'connected' && a.ipv4);
  const results: AdapterDiagnosticResult[] = [];
  const findings: string[] = [];

  for (const adapter of connected) {
    const info = getInterfaceInfo(adapter.ifIndex);
    const linkSpeedMbps = info?.speedMbps ?? adapter.speedMbps ?? 0;
    const mtu = info?.mtu ?? adapter.mtu ?? 0;
    const pingMs = await pingAdapter(adapter);
    const speedTest = await measureAdapterDownloadMbps(adapter.ifIndex);
    const warnings: string[] = [];

    if (adapter.type === 'usb-tether' && adapter.metric === 9999) {
      warnings.push(
        'Metric is set to 9999 — Windows forces direct/non-proxy apps (qBittorrent, QUIC/HTTP3, games) onto Wi-Fi instead of this tether. Click Restore Network Defaults to reset to automatic.'
      );
    }

    if (
      adapter.metric !== undefined &&
      adapter.ipv6Metric !== undefined &&
      adapter.metric === 9999 &&
      adapter.ipv6Metric < 1000
    ) {
      warnings.push(
        `Asymmetric routing metric: IPv4=${adapter.metric}, IPv6=${adapter.ipv6Metric}. IPv6 traffic may use a different interface than IPv4.`
      );
    }

    if (adapter.type === 'usb-tether' && linkSpeedMbps > 0 && linkSpeedMbps <= 480 && speedTest.mbps !== null && speedTest.mbps >= 180) {
      warnings.push(
        `USB link reports ${linkSpeedMbps} Mbps (typical USB 2.0 RNDIS ceiling is ~250-340 Mbps). A USB 3.x port/data cable can raise this ceiling if the handset supports it.`
      );
    }

    if (adapter.type === 'usb-tether' && speedTest.mbps !== null && linkSpeedMbps >= 100 && speedTest.mbps < 60) {
      warnings.push(
        `Direct IPv4 test on ${adapter.name} pulled ${speedTest.mbps} Mbps while USB link is ${linkSpeedMbps} Mbps. Likely carrier 5G signal/congestion, TTL tether throttling, or phone RNDIS CPU limits.`
      );
    }

    if (mtu > 0 && mtu < 1400) {
      warnings.push(`Low interface MTU (${mtu} bytes) can add header overhead and reduce peak throughput.`);
    }

    results.push({
      ifIndex: adapter.ifIndex,
      name: adapter.name,
      type: adapter.type,
      linkSpeedMbps,
      mtu,
      ipv4: adapter.ipv4,
      ipv6: adapter.ipv6,
      metric: adapter.metric,
      ipv6Metric: adapter.ipv6Metric,
      pingMs,
      downloadMbps: speedTest.mbps,
      error: speedTest.error,
      warnings,
    });
  }

  // Global actionable findings
  if (!ctx.systemProxyActive) {
    findings.push(
      'System Proxy is OFF: browsers and desktop apps bypass NetFlo entirely (so NetFlo cannot bond them and only OS Total graphs will move).'
    );
  }

  if (ctx.killerActive) {
    findings.push(
      `Killer Network services are active (${ctx.killerServices.join(', ')}). Killer Prioritization can override IP_UNICAST_IF socket binding at the NDIS layer and force traffic onto one adapter.`
    );
  }

  if (ctx.autoTurboEnabled && !ctx.autoTurboActive) {
    findings.push(
      'Auto-Turbo is in Standby: the secondary/USB-tether link is excluded until aggregate demand exceeds the trigger threshold.'
    );
  }

  const measured = results.filter(r => r.downloadMbps !== null && r.downloadMbps > 0);
  let combinedDownloadMbps: number | null = null;
  let combinedGainPercent: number | null = null;

  if (measured.length >= 2) {
    // Run simultaneous parallel downloads across all working adapters to prove real combined throughput
    const parallel = await Promise.all(
      measured.map(r => measureAdapterDownloadMbps(r.ifIndex))
    );
    const sum = parallel.reduce((acc, p) => acc + (p.mbps ?? 0), 0);
    if (sum > 0) {
      combinedDownloadMbps = Number(sum.toFixed(1));
      const bestSingle = Math.max(...measured.map(r => r.downloadMbps ?? 0));
      if (bestSingle > 0) {
        combinedGainPercent = Math.round(((combinedDownloadMbps - bestSingle) / bestSingle) * 100);
      }
    }

    const sorted = [...measured].sort((a, b) => (b.downloadMbps ?? 0) - (a.downloadMbps ?? 0));
    const fastest = sorted[0];
    const slowest = sorted[sorted.length - 1];
    if ((fastest.downloadMbps ?? 0) > (slowest.downloadMbps ?? 1) * 2 && ctx.mode === 'round-robin') {
      findings.push(
        `${fastest.name} (${fastest.downloadMbps} Mbps) is >2x faster than ${slowest.name} (${slowest.downloadMbps} Mbps). Switch to Combine Speed (Smart / Weighted) so the faster link carries proportionally more flows.`
      );
    }
  }

  const parts = results.map(r =>
    r.downloadMbps !== null ? `${r.name}: ${r.downloadMbps} Mbps (${r.pingMs} ms)` : `${r.name}: Failed`
  );
  const shareSummary = combinedDownloadMbps !== null
    ? `NetFlo Speed Test | ${parts.join(' | ')} | Combined Parallel: ${combinedDownloadMbps} Mbps${combinedGainPercent !== null && combinedGainPercent > 0 ? ` (+${combinedGainPercent}% vs fastest single link)` : ''}`
    : `NetFlo Speed Test | ${parts.join(' | ')}`;

  if (findings.length === 0) {
    findings.push('No NetFlo-side throttling bottlenecks detected across active adapters.');
  }

  return {
    timestamp: Date.now(),
    systemProxyActive: ctx.systemProxyActive,
    engineRunning: ctx.engineRunning,
    mode: ctx.mode,
    killerActive: ctx.killerActive,
    killerServices: ctx.killerServices,
    autoTurboActive: ctx.autoTurboActive,
    adapters: results,
    combinedDownloadMbps,
    combinedGainPercent,
    shareSummary,
    findings,
  };
}
