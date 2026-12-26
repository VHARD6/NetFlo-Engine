const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const { chooseAdapter, resetRoundRobin } = require('../dist/main/network/dispatcher');
const { OsStatsMonitor, getInterfaceInfo } = require('../dist/main/network/osStats');
const { getAdapters } = require('../dist/main/network/interfaces');
const { TetherAssistant } = require('../dist/main/fixes/tetherAssistant');
const { ConnectionPool } = require('../dist/main/network/connectionPool');

describe('Telemetry & 5G Bandwidth Upgrades', () => {
  test('weighted dispatch mode steers proportionally more flows to faster 5G adapter', () => {
    resetRoundRobin();
    const wifi = {
      ifIndex: 1,
      name: 'Wi-Fi',
      speedMbps: 30,
      status: 'connected',
      includedInBonding: true,
      ipv4: '192.168.1.10',
    };
    const fiveG = {
      ifIndex: 2,
      name: '5G USB Tether',
      type: 'usb-tether',
      speedMbps: 300,
      status: 'connected',
      includedInBonding: true,
      ipv4: '192.168.42.10',
    };
    const flow = { proto: 'tcp', dstHost: 'example.com', dstPort: 443 };
    const counts = new Map([[1, 0], [2, 0]]);
    for (let i = 0; i < 110; i++) {
      const picked = chooseAdapter(flow, 'weighted', [wifi, fiveG]);
      counts.set(picked.ifIndex, counts.get(picked.ifIndex) + 1);
    }
    assert.equal(counts.get(1), 10, '30 Mbps link should get 10/110 flows');
    assert.equal(counts.get(2), 100, '300 Mbps 5G link should get 100/110 flows');
  });

  test('weighted dispatch mode honors live observed adapterCapacities over static link speed', () => {
    resetRoundRobin();
    const wifi = {
      ifIndex: 10,
      name: 'Wi-Fi',
      speedMbps: 866, // High Wi-Fi PHY link, but slow 30 Mbps ISP plan
      status: 'connected',
      includedInBonding: true,
      ipv4: '192.168.1.10',
    };
    const fiveG = {
      ifIndex: 20,
      name: '5G Tether',
      type: 'usb-tether',
      speedMbps: 425, // Lower USB PHY link, but fast 240 Mbps 5G ISP
      status: 'connected',
      includedInBonding: true,
      ipv4: '192.168.42.10',
    };
    const caps = new Map([
      [10, 3_750_000],   // 30 Mbps
      [20, 30_000_000],  // 240 Mbps
    ]);
    const flow = { proto: 'tcp', dstHost: 'cdn.example.com', dstPort: 443 };
    const counts = new Map([[10, 0], [20, 0]]);
    for (let i = 0; i < 90; i++) {
      const picked = chooseAdapter(flow, 'weighted', [wifi, fiveG], { adapterCapacities: caps });
      counts.set(picked.ifIndex, counts.get(picked.ifIndex) + 1);
    }
    assert.equal(counts.get(10), 10);
    assert.equal(counts.get(20), 80);
  });

  test('OsStatsMonitor and getAdapters populate real Windows link speed and MTU', () => {
    if (process.platform !== 'win32') return;
    const adapters = getAdapters();
    const connected = adapters.find(a => a.status === 'connected' && a.ifIndex > 0);
    assert.ok(connected, 'Expected at least one connected Windows adapter');

    const info = getInterfaceInfo(connected.ifIndex);
    assert.ok(info, 'GetIfEntry2 should return info for connected adapter');
    assert.ok(info.speedMbps > 0, `Expected non-zero link speed, got ${info.speedMbps}`);
    assert.ok(info.mtu >= 1280, `Expected valid MTU, got ${info.mtu}`);
    assert.ok(connected.speedMbps > 0, 'getAdapters() should populate speedMbps');

    const monitor = new OsStatsMonitor();
    const first = monitor.sample(adapters);
    assert.ok(first.has(connected.ifIndex));
    assert.equal(first.get(connected.ifIndex).sessionRxBytes, 0);
  });

  test('TetherAssistant skips metric=9999 override when autoMetricFix is false', () => {
    const assistant = new TetherAssistant();
    const tether = {
      ifIndex: 42,
      name: 'Remote NDIS based Internet Sharing Device',
      alias: 'Ethernet 3',
      type: 'usb-tether',
      status: 'connected',
      speedMbps: 425,
      mac: '00:11:22:33:44:55',
      includedInBonding: true,
      killerDetected: false,
    };
    const state = assistant.evaluateAdapters([tether], { autoMetricFix: false });
    assert.equal(state.detected, true);
    assert.equal(state.status, 'detected', 'Must stay detected (not override metric to 9999) when autoMetricFix is false');
  });

  test('ConnectionPool.sampleRates computes exact monotonic rates and tracks peakRxBps', async () => {
    const pool = new ConnectionPool();
    const adapter = {
      ifIndex: 7,
      name: 'Test',
      alias: 'Test',
      type: 'wifi',
      status: 'connected',
      ipv4: '127.0.0.1',
      mac: '',
      speedMbps: 100,
      includedInBonding: true,
      killerDetected: false,
    };
    pool.updateAdapters([adapter]);
    const internal = pool.pools.get(7);
    internal.rxBytes = 2_500_000;
    await new Promise(r => setTimeout(r, 260));
    const stats = pool.getStats();
    assert.equal(stats.length, 1);
    assert.ok(stats[0].rxBps > 5_000_000, `Expected accurate burst rxBps > 5 MB/s, got ${stats[0].rxBps}`);
    assert.equal(stats[0].peakRxBps, stats[0].rxBps);
    assert.ok(pool.getObservedCapacities().get(7) > 5_000_000);
  });

  test('detectKillerSuite uses valid sc query syntax and returns array', () => {
    const { detectKillerSuite } = require('../dist/main/fixes/killerDetect');
    const res = detectKillerSuite();
    assert.equal(typeof res.detected, 'boolean');
    assert.ok(Array.isArray(res.services));
  });
});
