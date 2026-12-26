import React, { useState } from 'react';
import { useNetFlo } from './hooks/useNetFlo';
import { AdapterList } from './components/AdapterList';
import { ThroughputChart } from './components/ThroughputChart';
import { ModeSelector } from './components/ModeSelector';
import { KillerWarning } from './components/KillerWarning';
import { StatusBar } from './components/StatusBar';
import { LogPanel } from './components/LogPanel';
import { QuotaCard } from './components/QuotaCard';
import { SafeguardsCard } from './components/SafeguardsCard';
import { AppRoutingCard } from './components/AppRoutingCard';
import { AutoTurboCard } from './components/AutoTurboCard';
import { LanGatewayCard } from './components/LanGatewayCard';
import { TetherAssistantCard } from './components/TetherAssistantCard';
import { BridgeCard } from './components/BridgeCard';
import { AppProxyHelperCard } from './components/AppProxyHelperCard';
import {
  IconOverview,
  IconLayers,
  IconShield,
  IconShare,
  IconTerminal,
  IconPlay,
  IconSquare,
  IconRefresh,
  IconWifi,
  IconArrowUp,
  IconArrowDown,
  IconActivity,
  IconCheck,
  IconCopy,
  IconAlert,
  IconCross,
} from './components/Icons';

type TabId = 'overview' | 'routing' | 'safeguards' | 'ecosystem' | 'logs';

function formatSpeed(bps: number): string {
  if (bps >= 1024 * 1024 * 1024) return `${(bps / (1024 * 1024 * 1024)).toFixed(2)} GB/s`;
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${bps} B/s`;
}

function formatModeLabel(mode: string): string {
  switch (mode) {
    case 'weighted':
      return 'Combine Speed (Smart)';
    case 'round-robin':
      return 'Equal Split';
    case 'failover':
      return 'Backup Only';
    case 'gaming':
      return 'Low Ping (Gaming)';
    default:
      return mode;
  }
}

export default function App() {
  const {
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
    getRunningApps,
    setAutoTurbo,
    setLanGateway,
    optimizeTether,
    runDiagnostics,
    setUiMode,
    setOnboardingDismissed,
    setMiniPill,
    restoreDefaults,
    isRunning,
  } = useNetFlo();

  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [chartSource, setChartSource] = useState<'os' | 'proxy'>('os');
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [dismissedNoticeId, setDismissedNoticeId] = useState<number | null>(null);

  if (!state) {
    return (
      <div className="flex h-screen items-center justify-center bg-canvas">
        <div className="text-zinc-500 font-mono text-xs flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-indigo-500 animate-pulse shadow-[0_0_10px_rgba(99,102,241,0.5)]" />
          <span>Initializing NetFlo Core...</span>
        </div>
      </div>
    );
  }

  const isSimple = state.uiMode !== 'advanced';

  // Calculate live aggregate bandwidth (both proxy-bonded and total OS NIC)
  let proxyRxBps = 0;
  let proxyTxBps = 0;
  let osRxBps = 0;
  let osTxBps = 0;
  for (const s of stats) {
    proxyRxBps += s.rxBps;
    proxyTxBps += s.txBps;
    osRxBps += s.osRxBps ?? s.rxBps;
    osTxBps += s.osTxBps ?? s.txBps;
  }
  const proxyTotal = proxyRxBps + proxyTxBps;
  const osTotal = osRxBps + osTxBps;
  const activeRxBps = chartSource === 'os' ? osRxBps : proxyRxBps;
  const activeTxBps = chartSource === 'os' ? osTxBps : proxyTxBps;
  const totalThroughput = chartSource === 'os' ? osTotal : proxyTotal;
  const showBypassHint = osTotal > 64 * 1024 && (!state.systemProxyActive || proxyTotal < osTotal * 0.4);

  const connectedAdapters = state.adapters.filter(a => a.status === 'connected' && a.includedInBonding);
  const totalConnected = state.adapters.filter(a => a.status === 'connected').length;
  const visibleNotice = state.notice && state.notice.id !== dismissedNoticeId ? state.notice : null;

  const handleCopySummary = () => {
    if (!diagnostics?.shareSummary) return;
    navigator.clipboard.writeText(diagnostics.shareSummary);
    setCopiedSummary(true);
    setTimeout(() => setCopiedSummary(false), 1800);
  };

  const navItems: { id: TabId; label: string; icon: React.ReactNode; badge?: string }[] = [
    { id: 'overview', label: 'Overview', icon: <IconOverview size={14} /> },
    { id: 'routing', label: 'Routing & Modes', icon: <IconLayers size={14} />, badge: state.mode },
    {
      id: 'safeguards',
      label: 'Safeguards & Quota',
      icon: <IconShield size={14} />,
      badge: state.meetingShieldActive ? 'Shielded' : undefined,
    },
    {
      id: 'ecosystem',
      label: 'LAN & Ecosystem',
      icon: <IconShare size={14} />,
      badge: state.lanGateway.enabled ? 'Gateway' : undefined,
    },
    {
      id: 'logs',
      label: 'Console & Logs',
      icon: <IconTerminal size={14} />,
      badge: state.killerWarning ? 'Alert' : undefined,
    },
  ];

  const renderDiagnosticsPanel = () => {
    if (!diagnostics) return null;
    return (
      <div className="glass-panel p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="section-label">Speed Comparison & Bottleneck Report</span>
          <div className="flex items-center gap-2">
            {diagnostics.shareSummary && (
              <button
                type="button"
                onClick={handleCopySummary}
                className="text-[10px] font-mono px-2 py-1 rounded border border-white/[0.1] bg-white/[0.03] hover:bg-white/[0.08] text-zinc-200 flex items-center gap-1 transition-colors"
                title="Copy plain-text summary for sharing"
              >
                {copiedSummary ? (
                  <>
                    <IconCheck size={11} className="text-emerald-400" />
                    <span className="text-emerald-300">Copied</span>
                  </>
                ) : (
                  <>
                    <IconCopy size={11} />
                    <span>Copy Summary</span>
                  </>
                )}
              </button>
            )}
            <span className="text-[10px] font-mono text-zinc-500">
              {new Date(diagnostics.timestamp).toLocaleTimeString()}
            </span>
          </div>
        </div>

        {diagnostics.combinedDownloadMbps != null && (
          <div className="p-3 rounded-lg bg-emerald-500/[0.08] border border-emerald-500/25 flex items-center justify-between gap-3 flex-wrap">
            <div>
              <div className="text-[10px] font-mono uppercase tracking-wider text-emerald-300">
                Combined Parallel Download Test
              </div>
              <div className="text-xs text-zinc-300 mt-0.5">
                Simultaneous multi-stream download across all active connections.
              </div>
            </div>
            <div className="flex items-baseline gap-2 font-mono">
              <span className="text-xl font-bold text-white">
                {diagnostics.combinedDownloadMbps} Mbps
              </span>
              {diagnostics.combinedGainPercent != null && diagnostics.combinedGainPercent > 0 && (
                <span className="badge-green text-[10px]">
                  +{diagnostics.combinedGainPercent}% vs fastest single
                </span>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {diagnostics.adapters.map(a => (
            <div key={a.ifIndex} className="p-3 rounded-lg bg-white/[0.02] border border-white/[0.06] space-y-1.5 font-mono text-[11px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-100">{a.name}</span>
                <span className="text-emerald-400 font-bold">
                  {a.downloadMbps !== null ? `${a.downloadMbps} Mbps` : `Failed (${a.error ?? 'err'})`}
                </span>
              </div>
              <div className="text-zinc-400 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px]">
                <span>Link: {a.linkSpeedMbps > 0 ? `${a.linkSpeedMbps} Mbps` : 'Unknown'}</span>
                <span>Ping: {a.pingMs < 999 ? `${a.pingMs}ms` : 'Timeout'}</span>
                <span>MTU: {a.mtu || 'Unknown'}</span>
                <span>Metric v4/v6: {a.metric ?? 'auto'}/{a.ipv6Metric ?? 'auto'}</span>
              </div>
              {a.warnings.map((w, idx) => (
                <div key={idx} className="text-[10px] text-amber-300 font-sans leading-snug pt-0.5">
                  {w}
                </div>
              ))}
            </div>
          ))}
        </div>

        <div className="border-t border-white/[0.06] pt-2.5 space-y-1">
          {diagnostics.findings.map((f, idx) => (
            <div key={idx} className="text-[11px] text-zinc-300 leading-snug">
              - {f}
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderHeroTelemetry = () => (
    <div className="glass-panel p-5 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-indigo-950/30 via-[#0e1017] to-[#0a0b10] space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div>
          <span className="section-label block mb-1.5 text-zinc-400">
            {chartSource === 'os'
              ? 'Live Total OS Throughput (All Apps)'
              : 'Live Proxy Throughput (Via NetFlo)'}
          </span>
          <div className="flex items-baseline gap-3.5 flex-wrap">
            <span className="text-4xl font-mono font-bold tracking-tight text-white drop-shadow-[0_2px_16px_rgba(99,102,241,0.35)]">
              {formatSpeed(totalThroughput)}
            </span>
            <div className="flex items-center gap-2">
              <span className="badge-green px-2.5 py-1 text-xs gap-1">
                <IconArrowDown size={11} /> {formatSpeed(activeRxBps)}
              </span>
              <span className="badge-blue px-2.5 py-1 text-xs gap-1">
                <IconArrowUp size={11} /> {formatSpeed(activeTxBps)}
              </span>
            </div>
          </div>
          <div className="text-[11px] font-mono text-zinc-500 mt-1.5 flex items-center gap-3 flex-wrap">
            <span>
              Via NetFlo: <span className="text-indigo-300">{formatSpeed(proxyTotal)}</span>
            </span>
            <span>
              OS Total: <span className="text-zinc-300">{formatSpeed(osTotal)}</span>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap justify-end">
          <div className="inline-flex rounded-md border border-white/[0.08] bg-white/[0.02] p-0.5 text-[10px] font-mono">
            <button
              type="button"
              onClick={() => setChartSource('os')}
              className={`px-2 py-0.5 rounded transition-colors ${
                chartSource === 'os' ? 'bg-indigo-500/30 text-white font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              OS Total
            </button>
            <button
              type="button"
              onClick={() => setChartSource('proxy')}
              className={`px-2 py-0.5 rounded transition-colors ${
                chartSource === 'proxy' ? 'bg-indigo-500/30 text-white font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Proxy
            </button>
          </div>

          {!isSimple && (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('routing')}
                className="text-[11px] text-zinc-300 hover:text-white px-2.5 py-1 rounded-md border border-white/[0.08] hover:border-white/[0.2] bg-white/[0.02] hover:bg-white/[0.05] transition-all font-mono"
              >
                Mode: <span className="text-indigo-300 font-medium">{formatModeLabel(state.mode)}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('safeguards')}
                className="text-[11px] text-zinc-300 hover:text-white px-2.5 py-1 rounded-md border border-white/[0.08] hover:border-white/[0.2] bg-white/[0.02] hover:bg-white/[0.05] transition-all font-mono"
              >
                {state.meetingShieldActive ? (
                  <span className="text-emerald-400">Call Shield On</span>
                ) : (
                  <span className="text-zinc-400">Call Shield Off</span>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Honest aggregation note */}
      <div className="text-[11px] text-zinc-400 leading-relaxed border-t border-white/[0.05] pt-2.5">
        Parallel per-connection aggregation: combines speeds across multi-connection downloads and uploads (browsers, Steam, IDM, cloud tools) locally with no cloud VPN. A single-stream transfer uses one link at a time.
      </div>

      {showBypassHint && (
        <div className="px-3 py-2 rounded-md border border-amber-500/25 bg-amber-500/10 text-[11px] text-amber-200 flex items-center justify-between gap-3">
          <span>
            {state.systemProxyActive
              ? 'Most active traffic is bypassing the Windows HTTP/SOCKS proxy (for example Steam, QUIC/HTTP3, games, or UDP).'
              : 'Traffic is downloading directly through Windows because System Proxy is OFF. Turn System Proxy ON while running to combine browser and HTTP/HTTPS apps.'}
          </span>
          {!state.systemProxyActive && isRunning && (
            <button
              type="button"
              onClick={() => setSystemProxy(true)}
              className="shrink-0 px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/30 text-amber-100 font-mono text-[10px]"
            >
              Enable Proxy
            </button>
          )}
        </div>
      )}

      {/* Ambient Real-Time Telemetry Graph */}
      <div className="h-48 pt-2 border-t border-white/[0.06]">
        <ThroughputChart adapters={state.adapters} history={chartHistory} source={chartSource} />
      </div>
    </div>
  );

  const renderSystemProxyRow = () => (
    <div className="glass-panel p-4 space-y-3">
      <span className="section-label block pb-1">
        System-Wide App Routing
      </span>
      <div className="border-y border-white/[0.06] py-3 px-2 flex items-center justify-between gap-4 text-xs">
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-zinc-100">Windows System HTTP/HTTPS Proxy</div>
          <div className="text-[11px] text-zinc-400 mt-0.5">
            Routes browsers and desktop apps (Chrome, Edge, Google Drive, Steam HTTP) through NetFlo. OFF by default and automatically reverted whenever you stop or close the app.
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={state.systemProxyActive}
          onClick={() => setSystemProxy(!state.systemProxyActive)}
          disabled={!isRunning}
          className={`
            relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-200
            focus:outline-none disabled:opacity-30 disabled:cursor-not-allowed
            ${state.systemProxyActive ? 'bg-emerald-500 shadow-[0_0_10px_rgba(16,185,129,0.4)]' : 'bg-zinc-800'}
          `}
        >
          <span
            className={`
              inline-block h-2.5 w-2.5 transform rounded-full bg-white shadow-sm transition-transform duration-200
              ${state.systemProxyActive ? 'translate-x-3.5' : 'translate-x-0.5'}
            `}
          />
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col h-screen bg-canvas text-zinc-100 select-none overflow-hidden">
      {/* Frameless Titlebar */}
      <header className="drag-region flex items-center justify-between pl-4 pr-36 h-9 bg-panel border-b border-white/[0.06] shrink-0">
        <div className="flex items-center gap-2.5 no-drag">
          <div className="w-4 h-4 rounded bg-gradient-to-tr from-indigo-600 to-indigo-400 flex items-center justify-center text-white shadow-[0_0_10px_rgba(99,102,241,0.5)]">
            <IconWifi size={10} />
          </div>
          <span className="font-semibold text-xs text-white tracking-tight">NetFlo</span>
          <span className="text-[10px] text-zinc-500 font-mono">v0.1.0</span>
          <span
            className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-300"
            title="No cloud VPN servers, no account, no subscription, no telemetry"
          >
            100% Local
          </span>
        </div>

        <div className="flex items-center gap-3 no-drag">
          {/* Simple / Advanced Segmented Toggle */}
          <div className="inline-flex rounded-md border border-white/[0.08] bg-white/[0.02] p-0.5 text-[10px] font-mono">
            <button
              type="button"
              onClick={() => {
                setUiMode('simple');
                setActiveTab('overview');
              }}
              className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                isSimple ? 'bg-indigo-500/30 text-white font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Simple
            </button>
            <button
              type="button"
              onClick={() => setUiMode('advanced')}
              className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                !isSimple ? 'bg-indigo-500/30 text-white font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Advanced
            </button>
          </div>

          <StatusBar
            status={state.status}
            socksPort={state.socksPort}
            meetingShieldActive={state.meetingShieldActive}
            powerSaveMode={state.powerSaveMode}
          />
        </div>
      </header>

      {/* Killer Suite Alert Banner */}
      {state.killerWarning && (
        <KillerWarning
          services={state.killerServices}
          onOpenSettings={openKillerSettings}
        />
      )}

      {/* User-Facing Status Notice (Failover, Recovery, Restore) */}
      {visibleNotice && (
        <div
          className={`px-4 py-1.5 text-[11px] flex items-center justify-between gap-3 border-b shrink-0 ${
            visibleNotice.level === 'warning'
              ? 'bg-amber-500/10 border-amber-500/25 text-amber-200'
              : visibleNotice.level === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
              : 'bg-sky-500/10 border-sky-500/25 text-sky-200'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {visibleNotice.level === 'warning' ? (
              <IconAlert size={12} className="shrink-0" />
            ) : (
              <IconCheck size={12} className="shrink-0" />
            )}
            <span className="truncate">{visibleNotice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setDismissedNoticeId(visibleNotice.id)}
            className="text-current opacity-60 hover:opacity-100 shrink-0"
            title="Dismiss notice"
          >
            <IconCross size={12} />
          </button>
        </div>
      )}

      {/* Main App Shell */}
      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <aside className="w-56 shrink-0 bg-panel border-r border-white/[0.06] flex flex-col justify-between p-3.5">
          {/* Top Controls */}
          <div className="space-y-4">
            <div>
              {isRunning ? (
                <button
                  type="button"
                  onClick={stop}
                  disabled={loading}
                  className="w-full btn-danger text-xs py-2 font-medium"
                >
                  <IconSquare size={11} />
                  <span>Stop Combining</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={start}
                  disabled={loading}
                  className="w-full btn-primary text-xs py-2 font-medium"
                >
                  <IconPlay size={11} />
                  <span>Combine My Internet</span>
                </button>
              )}
            </div>

            {isSimple ? (
              <div className="space-y-3 px-1">
                <div className="text-[11px] text-zinc-400 leading-relaxed">
                  Plug in Wi-Fi, Ethernet, or phone USB tethering, choose a goal, and start combining speeds safely on your PC.
                </div>
                <div className="rounded-lg bg-white/[0.02] border border-white/[0.06] p-2.5 space-y-1.5 text-[10px] font-mono">
                  <div className="flex items-center justify-between text-zinc-400">
                    <span>Current Goal</span>
                    <span className="text-indigo-300 font-medium">{formatModeLabel(state.mode)}</span>
                  </div>
                  <div className="flex items-center justify-between text-zinc-400">
                    <span>Big Downloads Only</span>
                    <span className={state.autoTurbo.enabled ? 'text-emerald-400' : 'text-zinc-500'}>
                      {state.autoTurbo.enabled ? 'On' : 'Off'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-zinc-400">
                    <span>No Cloud VPN</span>
                    <span className="text-emerald-400">Local Only</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setUiMode('advanced')}
                  className="w-full text-left text-[11px] text-zinc-400 hover:text-indigo-300 transition-colors cursor-pointer"
                >
                  Need per-app rules, data caps, or LAN sharing? Open Advanced view.
                </button>
              </div>
            ) : (
              <nav className="space-y-1">
                {navItems.map(item => {
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={`
                        w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition-all cursor-pointer border-l-2
                        ${isActive
                          ? 'bg-indigo-500/[0.12] text-white border-indigo-400 font-semibold shadow-[inset_0_0_12px_rgba(99,102,241,0.06)]'
                          : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.03]'
                        }
                      `}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className={isActive ? 'text-indigo-400' : 'text-zinc-500'}>
                          {item.icon}
                        </span>
                        <span className="truncate">{item.label}</span>
                      </div>
                      {item.badge && (
                        <span
                          className={`text-[9px] px-1.5 py-0.5 rounded font-mono uppercase ${
                            item.badge === 'Alert'
                              ? 'bg-amber-500/20 text-amber-300'
                              : isActive
                              ? 'bg-indigo-500/30 text-indigo-200'
                              : 'bg-white/[0.04] text-zinc-500'
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            )}
          </div>

          {/* Sidebar Bottom Controls */}
          <div className="space-y-3 pt-3.5 border-t border-white/[0.06]">
            {/* System Proxy Switch */}
            <div className="flex items-center justify-between text-xs">
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-zinc-200">System Proxy</div>
                <div className="text-[10px] text-zinc-500">Auto-reverts on stop</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={state.systemProxyActive}
                onClick={() => setSystemProxy(!state.systemProxyActive)}
                disabled={!isRunning}
                className={`
                  relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-200
                  focus:outline-none disabled:opacity-30 disabled:cursor-not-allowed
                  ${state.systemProxyActive ? 'bg-emerald-500 shadow-[0_0_10px_rgba(16,185,129,0.4)]' : 'bg-zinc-800'}
                `}
              >
                <span
                  className={`
                    inline-block h-2.5 w-2.5 transform rounded-full bg-white shadow-sm transition-transform duration-200
                    ${state.systemProxyActive ? 'translate-x-3.5' : 'translate-x-0.5'}
                  `}
                />
              </button>
            </div>

            {/* Floating Speed Pill Switch */}
            <div className="flex items-center justify-between text-xs">
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-zinc-200">Floating Speed Pill</div>
                <div className="text-[10px] text-zinc-500">Always-on-top mini bar</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={state.miniPillEnabled}
                onClick={() => setMiniPill(!state.miniPillEnabled)}
                className={`
                  relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none
                  ${state.miniPillEnabled ? 'bg-indigo-500 shadow-[0_0_10px_rgba(99,102,241,0.4)]' : 'bg-zinc-800'}
                `}
              >
                <span
                  className={`
                    inline-block h-2.5 w-2.5 transform rounded-full bg-white shadow-sm transition-transform duration-200
                    ${state.miniPillEnabled ? 'translate-x-3.5' : 'translate-x-0.5'}
                  `}
                />
              </button>
            </div>

            {/* Quick Status Stats */}
            <div className="pt-2 border-t border-white/[0.04] text-[10px] space-y-1 font-mono">
              <div className="flex items-center justify-between text-zinc-400">
                <span>Active Links</span>
                <span className="text-zinc-200 font-medium">
                  {connectedAdapters.length} of {state.adapters.length}
                </span>
              </div>
              <div className="flex items-center justify-between text-zinc-400">
                <span>Live Speed</span>
                <span className="text-indigo-300 font-bold">
                  {formatSpeed(totalThroughput)}
                </span>
              </div>
            </div>

            {/* One-Click Panic Restore Button */}
            <button
              type="button"
              onClick={restoreDefaults}
              disabled={loading}
              className="w-full py-1.5 px-2.5 rounded-md border border-white/[0.08] bg-white/[0.02] hover:bg-rose-500/10 hover:border-rose-500/30 hover:text-rose-200 text-zinc-400 text-[10px] font-medium transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
              title="Stop NetFlo, clear Windows System Proxy, stop Wintun, and restore automatic adapter metrics"
            >
              <IconRefresh size={10} />
              <span>Restore Network Defaults</span>
            </button>
            {state.lastRestoreTimestamp && (
              <div className="text-[9px] text-center font-mono text-emerald-400/80 -mt-1.5">
                Restored {new Date(state.lastRestoreTimestamp).toLocaleTimeString()}
              </div>
            )}
          </div>
        </aside>

        {/* Main Viewport */}
        <main className="flex-1 overflow-y-auto px-6 py-5 space-y-5 bg-[radial-gradient(ellipse_80%_50%_at_50%_-15%,rgba(99,102,241,0.12),transparent_70%)]">
          {/* SIMPLE MODE */}
          {isSimple && (
            <div className="space-y-5">
              {/* Dismissible 3-Step First-Run Onboarding Checklist */}
              {!state.onboardingDismissed && (
                <div className="glass-panel p-4 space-y-3 border-indigo-500/20">
                  <div className="flex items-center justify-between gap-2">
                    <span className="section-label text-indigo-300">Quick Start Checklist</span>
                    <button
                      type="button"
                      onClick={() => setOnboardingDismissed(true)}
                      className="text-[10px] font-mono text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                    <div className="p-3 rounded-lg bg-white/[0.02] border border-white/[0.06] space-y-1">
                      <div className="flex items-center gap-2 font-semibold text-zinc-100">
                        <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-mono ${totalConnected >= 2 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/[0.08] text-zinc-400'}`}>
                          {totalConnected >= 2 ? <IconCheck size={10} /> : '1'}
                        </span>
                        <span>Connect 2+ Networks</span>
                      </div>
                      <p className="text-[11px] text-zinc-400 leading-snug">
                        {totalConnected >= 2
                          ? `${totalConnected} connections detected and ready.`
                          : `Keep Wi-Fi on and plug in phone USB tethering (${totalConnected} connected now).`}
                      </p>
                    </div>

                    <div className="p-3 rounded-lg bg-white/[0.02] border border-white/[0.06] space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-semibold text-zinc-100">
                          <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-mono ${diagnostics ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/[0.08] text-zinc-400'}`}>
                            {diagnostics ? <IconCheck size={10} /> : '2'}
                          </span>
                          <span>Check for Blockers</span>
                        </div>
                        <button
                          type="button"
                          onClick={runDiagnostics}
                          disabled={diagnosticsRunning}
                          className="text-[10px] font-mono text-indigo-300 hover:text-indigo-200 cursor-pointer disabled:opacity-40"
                        >
                          {diagnosticsRunning ? 'Testing...' : 'Run Check'}
                        </button>
                      </div>
                      <p className="text-[11px] text-zinc-400 leading-snug">
                        Measures each link speed and checks for Killer software, low MTU, or route metric issues.
                      </p>
                    </div>

                    <div className="p-3 rounded-lg bg-white/[0.02] border border-white/[0.06] space-y-1">
                      <div className="flex items-center gap-2 font-semibold text-zinc-100">
                        <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-mono ${isRunning ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/[0.08] text-zinc-400'}`}>
                          {isRunning ? <IconCheck size={10} /> : '3'}
                        </span>
                        <span>Combine My Internet</span>
                      </div>
                      <p className="text-[11px] text-zinc-400 leading-snug">
                        Click the button in the sidebar. System settings revert automatically when you stop or close NetFlo.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {renderHeroTelemetry()}

              {/* Simple Goal Presets */}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="section-label mr-1">Goal</span>
                <button
                  type="button"
                  onClick={() => setMode('weighted')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                    state.mode === 'weighted'
                      ? 'bg-indigo-500/20 border-indigo-400/50 text-white'
                      : 'bg-white/[0.02] border-white/[0.08] text-zinc-300 hover:bg-white/[0.05]'
                  }`}
                >
                  Combine Speed (Smart)
                </button>
                <button
                  type="button"
                  onClick={() => setMode('failover')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                    state.mode === 'failover'
                      ? 'bg-indigo-500/20 border-indigo-400/50 text-white'
                      : 'bg-white/[0.02] border-white/[0.08] text-zinc-300 hover:bg-white/[0.05]'
                  }`}
                >
                  Backup Only
                </button>
                <button
                  type="button"
                  onClick={() => setMode('gaming')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                    state.mode === 'gaming'
                      ? 'bg-indigo-500/20 border-indigo-400/50 text-white'
                      : 'bg-white/[0.02] border-white/[0.08] text-zinc-300 hover:bg-white/[0.05]'
                  }`}
                >
                  Low Ping (Gaming)
                </button>
                <button
                  type="button"
                  onClick={() => setAutoTurbo({ ...state.autoTurbo, enabled: !state.autoTurbo.enabled })}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                    state.autoTurbo.enabled
                      ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-100'
                      : 'bg-white/[0.02] border-white/[0.08] text-zinc-300 hover:bg-white/[0.05]'
                  }`}
                  title="Saves phone data by only turning on your backup connection during heavy downloads"
                >
                  Big Downloads Only: {state.autoTurbo.enabled ? 'On' : 'Off'}
                </button>
              </div>

              {/* Connected Interfaces */}
              <div className="space-y-2">
                <div className="flex items-center justify-between pb-1 flex-wrap gap-2">
                  <span className="section-label">
                    Your Connections ({connectedAdapters.length} of {state.adapters.length} Active)
                  </span>
                  <button
                    type="button"
                    onClick={runDiagnostics}
                    disabled={diagnosticsRunning}
                    className="text-[11px] text-indigo-300 hover:text-indigo-200 transition-colors flex items-center gap-1 cursor-pointer font-mono disabled:opacity-40"
                  >
                    <IconActivity size={11} />
                    <span>{diagnosticsRunning ? 'Testing Links...' : 'Speed & Bottleneck Test'}</span>
                  </button>
                </div>

                <AdapterList
                  adapters={state.adapters}
                  stats={stats}
                  onToggle={setAdapterIncluded}
                  disabled={!isRunning}
                  systemProxyActive={state.systemProxyActive}
                  unhealthyAdapters={state.unhealthyAdapters}
                />
              </div>

              {renderDiagnosticsPanel()}
              {renderSystemProxyRow()}
            </div>
          )}

          {/* ADVANCED MODE */}
          {!isSimple && activeTab === 'overview' && (
            <div className="space-y-5">
              {renderHeroTelemetry()}

              <div className="space-y-2">
                <div className="flex items-center justify-between pb-1 flex-wrap gap-2">
                  <span className="section-label">
                    Physical Interfaces ({connectedAdapters.length} of {state.adapters.length} Active)
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={runDiagnostics}
                      disabled={diagnosticsRunning}
                      className="text-[11px] text-indigo-300 hover:text-indigo-200 transition-colors flex items-center gap-1 cursor-pointer font-mono disabled:opacity-40"
                    >
                      <IconActivity size={11} />
                      <span>{diagnosticsRunning ? 'Testing Links...' : 'Speed & Bottleneck Test'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={applyFixes}
                      disabled={loading}
                      className="text-[11px] text-zinc-400 hover:text-zinc-200 transition-colors flex items-center gap-1 cursor-pointer font-mono"
                    >
                      <IconRefresh size={11} />
                      <span>Re-apply System Fixes</span>
                    </button>
                  </div>
                </div>

                <AdapterList
                  adapters={state.adapters}
                  stats={stats}
                  onToggle={setAdapterIncluded}
                  disabled={!isRunning}
                  systemProxyActive={state.systemProxyActive}
                  unhealthyAdapters={state.unhealthyAdapters}
                />
              </div>

              {renderDiagnosticsPanel()}
              {renderSystemProxyRow()}
            </div>
          )}

          {!isSimple && activeTab === 'routing' && (
            <div className="space-y-5">
              <ModeSelector
                mode={state.mode}
                onChange={setMode}
                disabled={!isRunning}
              />

              <AutoTurboCard
                config={state.autoTurbo}
                adapters={state.adapters}
                onUpdateConfig={setAutoTurbo}
                disabled={!isRunning}
              />

              <AppRoutingCard
                rules={state.appRules}
                adapters={state.adapters}
                onUpdateRules={setAppRules}
                onGetRunningApps={getRunningApps}
                disabled={!isRunning}
              />
            </div>
          )}

          {!isSimple && activeTab === 'safeguards' && (
            <div className="space-y-5">
              <SafeguardsCard
                meetingShieldActive={state.meetingShieldActive}
                protectedMeetingCount={state.protectedMeetingCount}
                powerSaveMode={state.powerSaveMode}
                onToggleMeetingShield={setMeetingShield}
                onTogglePowerSave={setPowerSave}
                disabled={!isRunning}
              />

              <QuotaCard
                adapters={state.adapters}
                quotas={state.quotas}
                onSetQuota={setQuota}
                onResetQuota={resetQuota}
                disabled={!isRunning}
              />
            </div>
          )}

          {!isSimple && activeTab === 'ecosystem' && (
            <div className="space-y-5">
              <AppProxyHelperCard
                socksPort={state.socksPort}
                httpPort={state.lanGateway.httpPort}
                activeFlows={state.activeFlows}
                isRunning={isRunning}
              />

              <LanGatewayCard
                config={state.lanGateway}
                onUpdate={setLanGateway}
                isRunning={isRunning}
              />

              <TetherAssistantCard
                state={state.tetherAssistant}
                onOptimize={optimizeTether}
                isRunning={isRunning}
              />

              <BridgeCard
                bridge={state.bridge}
                isRunning={isRunning}
              />

              {/* Experimental Wintun moved here from Simple/Overview */}
              <div className="glass-panel p-4 flex items-center justify-between gap-4 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-zinc-100 flex items-center gap-2">
                    <span>Wintun Layer 3 TUN Device</span>
                    <span className="badge-gray text-[9px] py-0 px-1">Experimental</span>
                  </div>
                  <div className="text-[11px] text-zinc-400 mt-0.5">
                    Creates the Wintun virtual adapter driver only (raw IP packet forwarding is not yet active). Requires Administrator privileges. Use System Proxy or the single-app snippets above for live traffic aggregation.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={state.wintunActive}
                  onClick={() => setWintun(!state.wintunActive)}
                  disabled={!isRunning}
                  className={`
                    relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-200
                    focus:outline-none disabled:opacity-30 disabled:cursor-not-allowed
                    ${state.wintunActive ? 'bg-indigo-500 shadow-[0_0_10px_rgba(99,102,241,0.4)]' : 'bg-zinc-800'}
                  `}
                >
                  <span
                    className={`
                      inline-block h-2.5 w-2.5 transform rounded-full bg-white shadow-sm transition-transform duration-200
                      ${state.wintunActive ? 'translate-x-3.5' : 'translate-x-0.5'}
                    `}
                  />
                </button>
              </div>
            </div>
          )}

          {!isSimple && activeTab === 'logs' && (
            <div className="space-y-4 h-[calc(100vh-100px)] flex flex-col">
              <div className="flex-1 min-h-0 glass-panel p-4">
                <LogPanel logs={logs} />
              </div>

              <div className="glass-panel p-3 flex items-center justify-between text-xs shrink-0">
                <span className="text-[11px] text-zinc-400">
                  Re-enforces Windows WCM Simultaneous Policies and checks interface metrics.
                </span>
                <button
                  type="button"
                  onClick={applyFixes}
                  disabled={loading}
                  className="btn-ghost text-xs py-1"
                >
                  <IconRefresh size={11} />
                  <span>Execute Diagnostic Fixes</span>
                </button>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

