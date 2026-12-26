/**
 * useNetFlo.ts
 * ─────────────────────────────────────────────────────────────
 * React hook that manages NetFlo state, subscribes to IPC events,
 * and exposes all engine control actions to the UI.
 */

import { useState, useEffect, useCallback } from 'react';
import type { NetFloState, AdapterStats, DispatchMode, DiagnosticReport } from '../../shared/types';

export interface ChartDataPoint {
  t: number;
  [seriesKey: string]: number;
}

// window.netflo is typed here — injected by preload.ts
declare global {
  interface Window {
    netflo: {
      getState: () => Promise<NetFloState>;
      start: () => Promise<NetFloState>;
      stop: () => Promise<NetFloState>;
      setMode: (mode: DispatchMode) => Promise<NetFloState>;
      setAdapterIncluded: (ifIndex: number, included: boolean) => Promise<NetFloState>;
      setSystemProxy: (enabled: boolean) => Promise<NetFloState>;
      setWintun: (enabled: boolean) => Promise<NetFloState>;
      applyFixes: () => Promise<NetFloState>;
      openKillerSettings: () => void;
      getQuotas: () => Promise<any[]>;
      setQuota: (
        ifIndex: number,
        adapterName: string,
        dailyCapBytes: number | null,
        actionOnExceed?: string,
        warningThresholdPercent?: number,
        planPeriod?: 'daily' | 'monthly'
      ) => Promise<NetFloState>;
      resetQuota: (ifIndex: number) => Promise<NetFloState>;
      setPowerSave: (enabled: boolean) => Promise<NetFloState>;
      setMeetingShield: (enabled: boolean) => Promise<NetFloState>;
      getAppRules: () => Promise<any[]>;
      setAppRules: (rules: any[]) => Promise<NetFloState>;
      getPortRules: () => Promise<any[]>;
      setPortRules: (rules: any[]) => Promise<NetFloState>;
      getRunningApps: () => Promise<string[]>;
      setAutoTurbo: (config: any) => Promise<NetFloState>;
      setLanGateway: (config: any) => Promise<NetFloState>;
      optimizeTether: () => Promise<NetFloState>;
      runDiagnostics: () => Promise<DiagnosticReport>;
      setUiMode: (uiMode: 'simple' | 'advanced') => Promise<NetFloState>;
      setOnboardingDismissed: (dismissed: boolean) => Promise<NetFloState>;
      setMiniPill: (enabled: boolean) => Promise<NetFloState>;
      restoreDefaults: () => Promise<NetFloState>;
      onStateUpdate: (cb: (state: NetFloState) => void) => () => void;
      onStatsUpdate: (cb: (stats: AdapterStats[]) => void) => () => void;
      onLog: (cb: (msg: string) => void) => () => void;
    };
  }
}

const MAX_LOG_LINES = 200;
const MAX_HISTORY_POINTS = 60;

export function useNetFlo() {
  const [state, setState] = useState<NetFloState | null>(null);
  const [stats, setStats] = useState<AdapterStats[]>([]);
  const [chartHistory, setChartHistory] = useState<ChartDataPoint[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [diagnostics, setDiagnostics] = useState<DiagnosticReport | null>(null);
  const [diagnosticsRunning, setDiagnosticsRunning] = useState(false);

  const appendStatsPoint = useCallback((nextStats: AdapterStats[]) => {
    setStats(nextStats);
    if (nextStats.length === 0) return;

    const point: ChartDataPoint = { t: Date.now() };
    for (const s of nextStats) {
      point[`rx_${s.ifIndex}`] = s.rxBps;
      point[`tx_${s.ifIndex}`] = s.txBps;
      point[`os_rx_${s.ifIndex}`] = s.osRxBps ?? s.rxBps;
      point[`os_tx_${s.ifIndex}`] = s.osTxBps ?? s.txBps;
    }

    setChartHistory(prev => {
      const next = [...prev, point];
      return next.length > MAX_HISTORY_POINTS ? next.slice(next.length - MAX_HISTORY_POINTS) : next;
    });
  }, []);

  // ── Bootstrap ───────────────────────────────────────────────
  useEffect(() => {
    if (!window.netflo) {
      console.error('window.netflo is not available');
      return;
    }
    window.netflo.getState()
      .then(s => {
        setState(s);
        if (s.stats && s.stats.length > 0) {
          appendStatsPoint(s.stats);
        }
      })
      .catch((err) => console.error('Failed to get initial state:', err));

    const offState = window.netflo.onStateUpdate(setState);
    const offStats = window.netflo.onStatsUpdate(appendStatsPoint);
    const offLog   = window.netflo.onLog(msg => {
      setLogs(prev => [...prev.slice(-(MAX_LOG_LINES - 1)), msg]);
    });

    return () => { offState(); offStats(); offLog(); };
  }, [appendStatsPoint]);

  // ── Actions ─────────────────────────────────────────────────
  const start = useCallback(async () => {
    setLoading(true);
    try { setState(await window.netflo.start()); }
    finally { setLoading(false); }
  }, []);

  const stop = useCallback(async () => {
    setLoading(true);
    try { setState(await window.netflo.stop()); }
    finally { setLoading(false); }
  }, []);

  const setMode = useCallback(async (mode: DispatchMode) => {
    setState(await window.netflo.setMode(mode));
  }, []);

  const setAdapterIncluded = useCallback(async (ifIndex: number, included: boolean) => {
    setState(await window.netflo.setAdapterIncluded(ifIndex, included));
  }, []);

  const setSystemProxy = useCallback(async (enabled: boolean) => {
    setState(await window.netflo.setSystemProxy(enabled));
  }, []);

  const setWintun = useCallback(async (enabled: boolean) => {
    setState(await window.netflo.setWintun(enabled));
  }, []);

  const applyFixes = useCallback(async () => {
    setLoading(true);
    try { setState(await window.netflo.applyFixes()); }
    finally { setLoading(false); }
  }, []);

  const openKillerSettings = useCallback(() => {
    window.netflo.openKillerSettings();
  }, []);

  const setQuota = useCallback(
    async (
      ifIndex: number,
      adapterName: string,
      dailyCapBytes: number | null,
      actionOnExceed?: string,
      warningThresholdPercent?: number,
      planPeriod?: 'daily' | 'monthly'
    ) => {
      setState(
        await window.netflo.setQuota(
          ifIndex,
          adapterName,
          dailyCapBytes,
          actionOnExceed,
          warningThresholdPercent,
          planPeriod
        )
      );
    },
    []
  );

  const resetQuota = useCallback(async (ifIndex: number) => {
    setState(await window.netflo.resetQuota(ifIndex));
  }, []);

  const setPowerSave = useCallback(async (enabled: boolean) => {
    setState(await window.netflo.setPowerSave(enabled));
  }, []);

  const setMeetingShield = useCallback(async (enabled: boolean) => {
    setState(await window.netflo.setMeetingShield(enabled));
  }, []);

  const setAppRules = useCallback(async (rules: any[]) => {
    setState(await window.netflo.setAppRules(rules));
  }, []);

  const setPortRules = useCallback(async (rules: any[]) => {
    setState(await window.netflo.setPortRules(rules));
  }, []);

  const getRunningApps = useCallback(async () => {
    return window.netflo.getRunningApps();
  }, []);

  const setAutoTurbo = useCallback(async (config: any) => {
    setState(await window.netflo.setAutoTurbo(config));
  }, []);

  const setLanGateway = useCallback(async (config: any) => {
    setState(await window.netflo.setLanGateway(config));
  }, []);

  const optimizeTether = useCallback(async () => {
    setState(await window.netflo.optimizeTether());
  }, []);

  const runDiagnostics = useCallback(async () => {
    setDiagnosticsRunning(true);
    try {
      const report = await window.netflo.runDiagnostics();
      setDiagnostics(report);
      return report;
    } finally {
      setDiagnosticsRunning(false);
    }
  }, []);

  const setUiMode = useCallback(async (uiMode: 'simple' | 'advanced') => {
    setState(await window.netflo.setUiMode(uiMode));
  }, []);

  const setOnboardingDismissed = useCallback(async (dismissed: boolean) => {
    setState(await window.netflo.setOnboardingDismissed(dismissed));
  }, []);

  const setMiniPill = useCallback(async (enabled: boolean) => {
    setState(await window.netflo.setMiniPill(enabled));
  }, []);

  const restoreDefaults = useCallback(async () => {
    setLoading(true);
    try { setState(await window.netflo.restoreDefaults()); }
    finally { setLoading(false); }
  }, []);

  return {
    state,
    stats,
    chartHistory,
    logs,
    loading,
    diagnostics,
    diagnosticsRunning,
    start,
    stop,
    setMode,
    setAdapterIncluded,
    setSystemProxy,
    setWintun,
    applyFixes,
    openKillerSettings,
    setQuota,
    resetQuota,
    setPowerSave,
    setMeetingShield,
    setAppRules,
    setPortRules,
    getRunningApps,
    setAutoTurbo,
    setLanGateway,
    optimizeTether,
    runDiagnostics,
    setUiMode,
    setOnboardingDismissed,
    setMiniPill,
    restoreDefaults,
    isRunning: state?.status === 'running',
    isStopped: state?.status === 'stopped',
  };
}

