/**
 * osStats.ts
 * -------------------------------------------------------------
 * Zero-subprocess Windows NIC telemetry reader using iphlpapi.dll
 * GetIfEntry2 via koffi.
 *
 * Reads exact 64-bit hardware byte counters (InOctets / OutOctets),
 * real link speeds (TransmitLinkSpeed / ReceiveLinkSpeed), MTU,
 * interface description, and packet error/discard counters directly
 * from the Windows network stack in < 0.1 ms per interface.
 *
 * Why this matters:
 *   - Shows live download/upload throughput even when System Proxy is
 *     OFF or when apps bypass the proxy (Steam, QUIC/HTTP3, games, etc.).
 *   - Populates real link speeds (Mbps) so dispatchers and diagnostics
 *     never rely on hardcoded 0 Mbps values.
 */

import koffi from 'koffi';
import type { NetworkAdapter } from '../../shared/types';

// MIB_IF_ROW2 x64 struct offsets (verified empirically on Windows 11 x64)
const MIB_IF_ROW2_SIZE = 1360;
const OFF_IF_INDEX = 8;           // uint32 NET_IFINDEX
const OFF_ALIAS = 28;             // WCHAR[257] (514 bytes)
const OFF_DESCRIPTION = 542;      // WCHAR[257] (514 bytes)
const OFF_MTU = 1124;             // uint32 ULONG
const OFF_OPER_STATUS = 1156;     // uint32 IF_OPER_STATUS (1 = Up)
const OFF_TX_LINK_SPEED = 1192;   // uint64 bps
const OFF_RX_LINK_SPEED = 1200;   // uint64 bps
const OFF_IN_OCTETS = 1208;       // uint64 bytes
const OFF_IN_DISCARDS = 1232;     // uint64
const OFF_IN_ERRORS = 1240;       // uint64
const OFF_OUT_OCTETS = 1280;      // uint64 bytes
const OFF_OUT_DISCARDS = 1304;    // uint64
const OFF_OUT_ERRORS = 1312;      // uint64
const WCHAR_FIELD_BYTES = 514;

export interface RawInterfaceInfo {
  ifIndex: number;
  alias: string;
  description: string;
  mtu: number;
  operUp: boolean;
  txSpeedMbps: number;
  rxSpeedMbps: number;
  speedMbps: number;
  inOctets: bigint;
  outOctets: bigint;
  inDiscards: bigint;
  inErrors: bigint;
  outDiscards: bigint;
  outErrors: bigint;
}

export interface OsInterfaceRateSample {
  ifIndex: number;
  rxBps: number;
  txBps: number;
  sessionRxBytes: number;
  sessionTxBytes: number;
  inDiscards: number;
  inErrors: number;
  outDiscards: number;
  outErrors: number;
  info: RawInterfaceInfo;
}

interface BaselineEntry {
  startInOctets: bigint;
  startOutOctets: bigint;
  lastInOctets: bigint;
  lastOutOctets: bigint;
  lastInDiscards: bigint;
  lastInErrors: bigint;
  lastOutDiscards: bigint;
  lastOutErrors: bigint;
  lastTimeNs: bigint;
  lastRxBps: number;
  lastTxBps: number;
}

let _initialized = false;
let _getIfEntry2: ((row: Buffer) => number) | null = null;
const _rowBuf = Buffer.alloc(MIB_IF_ROW2_SIZE, 0);

function initIphlpapi(): boolean {
  if (_initialized) return _getIfEntry2 !== null;
  _initialized = true;
  if (process.platform !== 'win32') return false;
  try {
    const iphlpapi = koffi.load('iphlpapi.dll');
    _getIfEntry2 = iphlpapi.func('uint32 __stdcall GetIfEntry2(_Inout_ uint8_t *Row)');
    return true;
  } catch {
    _getIfEntry2 = null;
    return false;
  }
}

function readUtf16NullTerminated(buf: Buffer, offset: number, maxBytes: number): string {
  const slice = buf.subarray(offset, offset + maxBytes);
  const str = slice.toString('utf16le');
  const nullIdx = str.indexOf('\0');
  return (nullIdx === -1 ? str : str.slice(0, nullIdx)).trim();
}

function bpsToMbps(bps: bigint): number {
  if (bps <= 0n || bps >= 0xffffffffffffffffn) return 0;
  return Math.round(Number(bps) / 1_000_000);
}

/** Query live MIB_IF_ROW2 info for a single Windows interface index */
export function getInterfaceInfo(ifIndex: number): RawInterfaceInfo | null {
  if (!ifIndex || ifIndex <= 0) return null;
  if (!initIphlpapi() || !_getIfEntry2) return null;

  _rowBuf.fill(0);
  _rowBuf.writeUInt32LE(ifIndex >>> 0, OFF_IF_INDEX);

  try {
    const rc = _getIfEntry2(_rowBuf);
    if (rc !== 0) return null;

    const txBps = _rowBuf.readBigUInt64LE(OFF_TX_LINK_SPEED);
    const rxBps = _rowBuf.readBigUInt64LE(OFF_RX_LINK_SPEED);
    const txSpeedMbps = bpsToMbps(txBps);
    const rxSpeedMbps = bpsToMbps(rxBps);
    const speedMbps = Math.max(txSpeedMbps, rxSpeedMbps);

    return {
      ifIndex,
      alias: readUtf16NullTerminated(_rowBuf, OFF_ALIAS, WCHAR_FIELD_BYTES),
      description: readUtf16NullTerminated(_rowBuf, OFF_DESCRIPTION, WCHAR_FIELD_BYTES),
      mtu: _rowBuf.readUInt32LE(OFF_MTU),
      operUp: _rowBuf.readUInt32LE(OFF_OPER_STATUS) === 1,
      txSpeedMbps,
      rxSpeedMbps,
      speedMbps,
      inOctets: _rowBuf.readBigUInt64LE(OFF_IN_OCTETS),
      outOctets: _rowBuf.readBigUInt64LE(OFF_OUT_OCTETS),
      inDiscards: _rowBuf.readBigUInt64LE(OFF_IN_DISCARDS),
      inErrors: _rowBuf.readBigUInt64LE(OFF_IN_ERRORS),
      outDiscards: _rowBuf.readBigUInt64LE(OFF_OUT_DISCARDS),
      outErrors: _rowBuf.readBigUInt64LE(OFF_OUT_ERRORS),
    };
  } catch {
    return null;
  }
}

/**
 * Tracks per-adapter OS counter deltas and computes accurate bytes/sec
 * using monotonic high-resolution timestamps.
 */
export class OsStatsMonitor {
  private baselines = new Map<number, BaselineEntry>();

  public sample(adapters: NetworkAdapter[]): Map<number, OsInterfaceRateSample> {
    const out = new Map<number, OsInterfaceRateSample>();
    const nowNs = process.hrtime.bigint();
    const activeIds = new Set<number>();

    for (const adapter of adapters) {
      if (adapter.ifIndex <= 0) continue;
      activeIds.add(adapter.ifIndex);

      const info = getInterfaceInfo(adapter.ifIndex);
      if (!info) continue;

      const prev = this.baselines.get(adapter.ifIndex);
      if (!prev) {
        this.baselines.set(adapter.ifIndex, {
          startInOctets: info.inOctets,
          startOutOctets: info.outOctets,
          lastInOctets: info.inOctets,
          lastOutOctets: info.outOctets,
          lastInDiscards: info.inDiscards,
          lastInErrors: info.inErrors,
          lastOutDiscards: info.outDiscards,
          lastOutErrors: info.outErrors,
          lastTimeNs: nowNs,
          lastRxBps: 0,
          lastTxBps: 0,
        });
        out.set(adapter.ifIndex, {
          ifIndex: adapter.ifIndex,
          rxBps: 0,
          txBps: 0,
          sessionRxBytes: 0,
          sessionTxBytes: 0,
          inDiscards: 0,
          inErrors: 0,
          outDiscards: 0,
          outErrors: 0,
          info,
        });
        continue;
      }

      const dtSec = Number(nowNs - prev.lastTimeNs) / 1e9;
      let rxBps = prev.lastRxBps;
      let txBps = prev.lastTxBps;
      let inDiscardsDelta = 0;
      let inErrorsDelta = 0;
      let outDiscardsDelta = 0;
      let outErrorsDelta = 0;

      // Handle counter reset / driver reload cleanly
      if (info.inOctets < prev.lastInOctets) {
        prev.startInOctets = info.inOctets;
        prev.lastInOctets = info.inOctets;
        rxBps = 0;
      }
      if (info.outOctets < prev.lastOutOctets) {
        prev.startOutOctets = info.outOctets;
        prev.lastOutOctets = info.outOctets;
        txBps = 0;
      }

      if (dtSec >= 0.15) {
        const dIn = Number(info.inOctets - prev.lastInOctets);
        const dOut = Number(info.outOctets - prev.lastOutOctets);
        rxBps = dIn > 0 ? Math.round(dIn / dtSec) : 0;
        txBps = dOut > 0 ? Math.round(dOut / dtSec) : 0;

        inDiscardsDelta = info.inDiscards >= prev.lastInDiscards ? Number(info.inDiscards - prev.lastInDiscards) : 0;
        inErrorsDelta = info.inErrors >= prev.lastInErrors ? Number(info.inErrors - prev.lastInErrors) : 0;
        outDiscardsDelta = info.outDiscards >= prev.lastOutDiscards ? Number(info.outDiscards - prev.lastOutDiscards) : 0;
        outErrorsDelta = info.outErrors >= prev.lastOutErrors ? Number(info.outErrors - prev.lastOutErrors) : 0;

        prev.lastInOctets = info.inOctets;
        prev.lastOutOctets = info.outOctets;
        prev.lastInDiscards = info.inDiscards;
        prev.lastInErrors = info.inErrors;
        prev.lastOutDiscards = info.outDiscards;
        prev.lastOutErrors = info.outErrors;
        prev.lastTimeNs = nowNs;
        prev.lastRxBps = rxBps;
        prev.lastTxBps = txBps;
      }

      const sessionRxBytes = info.inOctets >= prev.startInOctets ? Number(info.inOctets - prev.startInOctets) : 0;
      const sessionTxBytes = info.outOctets >= prev.startOutOctets ? Number(info.outOctets - prev.startOutOctets) : 0;

      out.set(adapter.ifIndex, {
        ifIndex: adapter.ifIndex,
        rxBps,
        txBps,
        sessionRxBytes,
        sessionTxBytes,
        inDiscards: inDiscardsDelta,
        inErrors: inErrorsDelta,
        outDiscards: outDiscardsDelta,
        outErrors: outErrorsDelta,
        info,
      });
    }

    // Prune removed adapters
    for (const id of this.baselines.keys()) {
      if (!activeIds.has(id)) this.baselines.delete(id);
    }

    return out;
  }

  public reset(): void {
    this.baselines.clear();
  }
}
