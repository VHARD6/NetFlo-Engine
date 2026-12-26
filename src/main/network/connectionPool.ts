/**
 * connectionPool.ts
 * ─────────────────────────────────────────────────────────────
 * Manages per-adapter TCP connection pools.
 * Each adapter gets its own pool of outgoing connections, bound
 * to that adapter's IP using IP_UNICAST_IF on Windows.
 *
 * Also tracks per-adapter throughput statistics.
 */

import net from 'net';
import { createBoundConnection } from './windowsBinding';
import type { NetworkAdapter, AdapterStats } from '../../shared/types';

interface AdapterPool {
  adapter: NetworkAdapter;
  txBytes: number;
  rxBytes: number;
  lastTxBytes: number;
  lastRxBytes: number;
  lastSampleNs: bigint;
  txBps: number;
  rxBps: number;
  peakRxBps: number;
  pingMs: number;
  activeConnections: number;
}

export class ConnectionPool {
  private pools = new Map<number, AdapterPool>(); // keyed by ifIndex
  private statsInterval: NodeJS.Timeout | null = null;
  private onBytesTransferred?: (ifIndex: number, adapterName: string, deltaBytes: number) => void;

  constructor() {}

  setOnBytesTransferred(cb: (ifIndex: number, adapterName: string, deltaBytes: number) => void): void {
    this.onBytesTransferred = cb;
  }

  /** Initialize or update pools based on current adapter list */
  updateAdapters(adapters: NetworkAdapter[]): void {
    const activeIndices = new Set(
      adapters
        .filter(a => a.status === 'connected' && a.includedInBonding && a.ipv4)
        .map(a => a.ifIndex)
    );

    // Remove pools for adapters no longer active
    for (const idx of this.pools.keys()) {
      if (!activeIndices.has(idx)) this.pools.delete(idx);
    }

    const nowNs = process.hrtime.bigint();
    // Add pools for new adapters
    for (const adapter of adapters) {
      if (!activeIndices.has(adapter.ifIndex)) continue;
      if (!this.pools.has(adapter.ifIndex)) {
        this.pools.set(adapter.ifIndex, {
          adapter,
          txBytes: 0, rxBytes: 0,
          lastTxBytes: 0, lastRxBytes: 0,
          lastSampleNs: nowNs,
          txBps: 0, rxBps: 0,
          peakRxBps: 0,
          pingMs: 0,
          activeConnections: 0,
        });
      } else {
        // Update adapter metadata
        this.pools.get(adapter.ifIndex)!.adapter = adapter;
      }
    }
  }

  /**
   * Create a new outgoing TCP connection through a specific adapter.
   * Uses IP_UNICAST_IF on Windows to guarantee the packet exits through
   * the correct adapter regardless of the routing table.
   */
  async createConnection(
    adapter: NetworkAdapter,
    dstHost: string,
    dstPort: number
  ): Promise<net.Socket> {
    const pool = this.pools.get(adapter.ifIndex);
    if (!pool) {
      throw new Error(`No pool for adapter ${adapter.name} (ifIndex=${adapter.ifIndex})`);
    }

    const socket = await createBoundConnection(adapter.ifIndex, dstHost, dstPort);
    pool.activeConnections++;

    // Track bytes transferred through this adapter without consuming chunks
    socket.on('data', (chunk) => {
      pool.rxBytes += chunk.length;
      this.onBytesTransferred?.(adapter.ifIndex, adapter.name, chunk.length);
    });

    const origWrite = socket.write.bind(socket);
    const self = this;
    (socket as any).write = function (data: any, ...args: any[]) {
      const len = (data && (data.byteLength ?? data.length)) || (typeof data === 'string' ? Buffer.byteLength(data) : 0);
      pool.txBytes += len;
      if (len > 0) {
        self.onBytesTransferred?.(adapter.ifIndex, adapter.name, len);
      }
      return origWrite(data, ...args);
    };

    socket.once('close', () => {
      pool.activeConnections = Math.max(0, pool.activeConnections - 1);
    });

    return socket;
  }

  /** Compute fresh bytes/sec using actual monotonic elapsed time */
  public sampleRates(minIntervalSec = 0.2): void {
    const nowNs = process.hrtime.bigint();
    for (const pool of this.pools.values()) {
      const dtSec = Number(nowNs - pool.lastSampleNs) / 1e9;
      if (dtSec < minIntervalSec) continue;

      const dTx = pool.txBytes - pool.lastTxBytes;
      const dRx = pool.rxBytes - pool.lastRxBytes;
      pool.txBps = dTx > 0 ? Math.round(dTx / dtSec) : 0;
      pool.rxBps = dRx > 0 ? Math.round(dRx / dtSec) : 0;
      if (pool.rxBps > pool.peakRxBps) {
        pool.peakRxBps = pool.rxBps;
      } else {
        // Gentle decay so peak reflects recent real-world capacity
        pool.peakRxBps = Math.round(pool.peakRxBps * 0.995);
      }
      pool.lastTxBytes = pool.txBytes;
      pool.lastRxBytes = pool.rxBytes;
      pool.lastSampleNs = nowNs;
    }
  }

  /** Get current stats snapshot for all pools (sampling live rates) */
  getStats(): AdapterStats[] {
    this.sampleRates(0.2);
    return Array.from(this.pools.values()).map(p => ({
      ifIndex: p.adapter.ifIndex,
      name: p.adapter.name,
      txBytes: p.txBytes,
      rxBytes: p.rxBytes,
      txBps: p.txBps,
      rxBps: p.rxBps,
      peakRxBps: p.peakRxBps,
      pingMs: p.pingMs,
      activeConnections: p.activeConnections,
    }));
  }

  /** Get recent peak observed RX throughput map (ifIndex -> bytes/sec) */
  getObservedCapacities(): Map<number, number> {
    const map = new Map<number, number>();
    for (const p of this.pools.values()) {
      if (p.peakRxBps > 0) map.set(p.adapter.ifIndex, p.peakRxBps);
    }
    return map;
  }

  /** Zero live rates while retaining pools */
  resetRates(): void {
    const nowNs = process.hrtime.bigint();
    for (const pool of this.pools.values()) {
      pool.txBps = 0;
      pool.rxBps = 0;
      pool.lastTxBytes = pool.txBytes;
      pool.lastRxBytes = pool.rxBytes;
      pool.lastSampleNs = nowNs;
    }
  }

  /** Start computing bytes/sec every 500ms */
  startStatsCollection(): void {
    if (this.statsInterval) return;
    this.statsInterval = setInterval(() => {
      this.sampleRates(0.25);
    }, 500);
  }

  stopStatsCollection(): void {
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }
    this.resetRates();
  }

  /** Update ping measurement for an adapter (called from pinger) */
  updatePing(ifIndex: number, pingMs: number): void {
    const pool = this.pools.get(ifIndex);
    if (pool) pool.pingMs = pingMs;
  }

  destroy(): void {
    this.stopStatsCollection();
    this.pools.clear();
  }
}
