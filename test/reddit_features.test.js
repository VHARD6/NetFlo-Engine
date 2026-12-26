const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { SettingsManager, DEFAULT_SETTINGS } = require('../dist/main/fixes/settingsManager');
const { QuotaManager } = require('../dist/main/fixes/quotaManager');
const { chooseAdapter, resetRoundRobin } = require('../dist/main/network/dispatcher');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup issues on Windows
  }
}

describe('SettingsManager', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = makeTempDir('netflo-settings-');
  });

  afterEach(() => {
    cleanupDir(tmpDir);
  });

  it('defaults to simple UI mode, onboarding visible, mini pill off, and weighted steam rule', () => {
    const sm = new SettingsManager(tmpDir);
    const s = sm.get();
    assert.equal(s.uiMode, 'simple');
    assert.equal(s.onboardingDismissed, false);
    assert.equal(s.miniPillEnabled, false);
    assert.equal(s.mode, DEFAULT_SETTINGS.mode);
    const steam = s.appRules.find(r => r.processName === 'steam.exe');
    assert.ok(steam, 'default steam rule should exist');
    assert.equal(steam.mode, 'weighted');
  });

  it('persists and reloads valid settings across instances', () => {
    const sm1 = new SettingsManager(tmpDir);
    sm1.update({
      mode: 'weighted',
      uiMode: 'advanced',
      onboardingDismissed: true,
      miniPillEnabled: true,
      meetingShieldActive: false,
      excludedAdapterNames: ['Ethernet 2'],
      autoTurbo: {
        enabled: true,
        active: true,
        highThroughputThresholdBps: 5 * 1024 * 1024,
        highLatencyThresholdMs: 120,
        secondaryAdapterIndex: 7,
      },
    });

    const sm2 = new SettingsManager(tmpDir);
    const reloaded = sm2.get();
    assert.equal(reloaded.mode, 'weighted');
    assert.equal(reloaded.uiMode, 'advanced');
    assert.equal(reloaded.onboardingDismissed, true);
    assert.equal(reloaded.miniPillEnabled, true);
    assert.equal(reloaded.meetingShieldActive, false);
    assert.deepEqual(reloaded.excludedAdapterNames, ['Ethernet 2']);
    assert.equal(reloaded.autoTurbo.enabled, true);
    assert.equal(reloaded.autoTurbo.active, false, 'autoTurbo.active must never persist true');
    assert.equal(reloaded.autoTurbo.secondaryAdapterIndex, 7);
  });

  it('never persists systemProxyActive or wintunActive and ignores invalid values', () => {
    const filePath = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        mode: 'invalid-mode',
        uiMode: 'hacker-mode',
        systemProxyActive: true,
        wintunActive: true,
        autoTurbo: { enabled: true, active: true },
        excludedAdapterNames: ['Wi-Fi', 123, null],
      }),
      'utf8'
    );

    const sm = new SettingsManager(tmpDir);
    const s = sm.get();
    assert.equal(s.mode, DEFAULT_SETTINGS.mode);
    assert.equal(s.uiMode, 'simple');
    assert.equal(s.autoTurbo.active, false);
    assert.equal('systemProxyActive' in s, false);
    assert.equal('wintunActive' in s, false);
    assert.deepEqual(s.excludedAdapterNames, ['Wi-Fi']);
  });

  it('falls back cleanly on corrupt JSON', () => {
    fs.writeFileSync(path.join(tmpDir, 'settings.json'), '{not valid json', 'utf8');
    const sm = new SettingsManager(tmpDir);
    assert.equal(sm.get().uiMode, 'simple');
    assert.equal(sm.get().mode, DEFAULT_SETTINGS.mode);
  });
});

describe('QuotaManager monthly plans', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = makeTempDir('netflo-quota-');
  });

  afterEach(() => {
    cleanupDir(tmpDir);
  });

  it('uses YYYY-MM period key for monthly plans and YYYY-MM-DD for daily plans', () => {
    const qm = new QuotaManager(tmpDir);
    const monthly = qm.setQuota(10, 'USB Tether', 15 * 1024 * 1024 * 1024, 'disconnect', 80, 'monthly');
    const daily = qm.setQuota(11, '5G Hotspot', 2 * 1024 * 1024 * 1024, 'disconnect', 80, 'daily');

    assert.equal(monthly.planPeriod, 'monthly');
    assert.match(monthly.lastResetDate, /^\d{4}-\d{2}$/);
    assert.equal(daily.planPeriod, 'daily');
    assert.match(daily.lastResetDate, /^\d{4}-\d{2}-\d{2}$/);

    qm.recordBytes(10, 'USB Tether', 500 * 1024 * 1024);
    assert.equal(qm.getQuota(10).usedTodayBytes, 500 * 1024 * 1024);

    qm.resetQuota(10);
    assert.equal(qm.getQuota(10).usedTodayBytes, 0);
    assert.match(qm.getQuota(10).lastResetDate, /^\d{4}-\d{2}$/);
  });

  it('resets monthly quota when rolling over from a previous month', () => {
    const quotasFile = path.join(tmpDir, 'quotas.json');
    fs.writeFileSync(
      quotasFile,
      JSON.stringify([
        {
          ifIndex: 20,
          adapterName: 'USB Tether',
          dailyCapBytes: 1024 * 1024,
          usedTodayBytes: 900 * 1024,
          lastResetDate: '2020-01',
          planPeriod: 'monthly',
          actionOnExceed: 'disconnect',
          warningThresholdPercent: 80,
          warningTriggered: true,
          capExceeded: false,
        },
      ]),
      'utf8'
    );

    const qm = new QuotaManager(tmpDir);
    const q = qm.getQuota(20);
    assert.equal(q.usedTodayBytes, 0);
    assert.equal(q.warningTriggered, false);
    assert.equal(q.capExceeded, false);
    assert.equal(q.lastResetDate, new Date().toISOString().slice(0, 7));
  });
});

describe('Dispatcher anti-disconnect health filtering', () => {
  const wifi = {
    ifIndex: 1,
    name: 'Wi-Fi',
    alias: 'wifi',
    type: 'wifi',
    status: 'connected',
    ipv4: '192.168.1.10',
    mac: '00:11:22:33:44:55',
    speedMbps: 300,
    includedInBonding: true,
    killerDetected: false,
  };
  const usb = {
    ifIndex: 2,
    name: 'USB Tether',
    alias: 'usb',
    type: 'usb-tether',
    status: 'connected',
    ipv4: '10.0.0.2',
    mac: '66:77:88:99:AA:BB',
    speedMbps: 425,
    includedInBonding: true,
    killerDetected: false,
  };
  const flow = { proto: 'tcp', dstHost: 'example.com', dstPort: 443 };

  beforeEach(() => {
    resetRoundRobin();
  });

  it('skips adapter with ping >= 999 when another healthy adapter exists', () => {
    const pings = new Map([
      [1, 999],
      [2, 28],
    ]);

    for (let i = 0; i < 6; i++) {
      const chosenRR = chooseAdapter(flow, 'round-robin', [wifi, usb], { adapterPings: pings });
      assert.equal(chosenRR.ifIndex, 2);
      const chosenW = chooseAdapter(flow, 'weighted', [wifi, usb], { adapterPings: pings });
      assert.equal(chosenW.ifIndex, 2);
    }
  });

  it('falls back cleanly when all adapters fail reachability checks', () => {
    const pings = new Map([
      [1, 999],
      [2, 999],
    ]);
    const chosen = chooseAdapter(flow, 'round-robin', [wifi, usb], { adapterPings: pings });
    assert.ok(chosen.ifIndex === 1 || chosen.ifIndex === 2);
  });

  it('keeps both adapters eligible when pings are not yet measured', () => {
    const seen = new Set();
    for (let i = 0; i < 4; i++) {
      const chosen = chooseAdapter(flow, 'round-robin', [wifi, usb], { adapterPings: new Map() });
      seen.add(chosen.ifIndex);
    }
    assert.equal(seen.size, 2);
  });
});
