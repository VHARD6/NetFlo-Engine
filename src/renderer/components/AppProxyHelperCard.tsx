import React, { useState } from 'react';
import type { ActiveFlowEntry } from '../../shared/types';
import { IconCopy, IconCheck, IconActivity } from './Icons';

interface AppProxyHelperCardProps {
  socksPort: number;
  httpPort: number;
  activeFlows: ActiveFlowEntry[];
  isRunning: boolean;
}

export const AppProxyHelperCard: React.FC<AppProxyHelperCardProps> = ({
  socksPort,
  httpPort,
  activeFlows,
  isRunning,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const snippets = [
    {
      id: 'http',
      label: 'HTTP/HTTPS Proxy (IDM / Browsers)',
      value: `127.0.0.1:${httpPort}`,
    },
    {
      id: 'socks',
      label: 'SOCKS5 Proxy (qBittorrent / Discord / Apps)',
      value: `127.0.0.1:${socksPort}`,
    },
    {
      id: 'chrome',
      label: 'Chrome / Edge Single-App Flag (No System Proxy)',
      value: `chrome.exe --proxy-server="http=127.0.0.1:${httpPort};https=127.0.0.1:${httpPort}"`,
    },
    {
      id: 'curl',
      label: 'curl Command',
      value: `curl -x http://127.0.0.1:${httpPort} https://example.com`,
    },
  ];

  const copyText = (id: string, value: string) => {
    navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  return (
    <div className="glass-panel p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 rounded-md bg-sky-500/10 border border-sky-500/25 flex items-center justify-center text-sky-400">
            <IconActivity size={11} />
          </div>
          <span className="section-label">Active Routed Traffic & Single-App Setup</span>
        </div>
        <span className={isRunning ? 'badge-green text-[10px]' : 'badge-gray text-[10px]'}>
          {activeFlows.length} recent host{activeFlows.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* Live Routed Flows */}
      <div className="space-y-1.5">
        <div className="text-[11px] text-zinc-400">
          Apps and hosts currently routed through NetFlo in the last 60 seconds:
        </div>
        {activeFlows.length === 0 ? (
          <div className="text-[11px] font-mono text-zinc-500 py-2.5 px-3 rounded bg-white/[0.02] border border-white/[0.05]">
            No proxied connections yet. Enable System Proxy or point a single app using a snippet below.
          </div>
        ) : (
          <div className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.06] overflow-hidden max-h-40 overflow-y-auto">
            {activeFlows.map(flow => (
              <div key={flow.key} className="flex items-center justify-between px-3 py-1.5 text-[11px] font-mono bg-white/[0.01]">
                <span className="text-zinc-200 truncate mr-2">
                  {flow.processName ? `${flow.processName} (${flow.host})` : flow.host}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-emerald-400">{flow.adapterName}</span>
                  <span className="text-zinc-500">x{flow.count}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Copy-Paste Snippets */}
      <div className="space-y-2 border-t border-white/[0.06] pt-3">
        <div className="text-[11px] text-zinc-400">
          Prefer not to touch Windows System Proxy? Copy a snippet to route just one app:
        </div>
        <div className="space-y-1.5">
          {snippets.map(s => (
            <div key={s.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white/[0.02] border border-white/[0.05]">
              <div className="min-w-0">
                <div className="text-[10px] text-zinc-400">{s.label}</div>
                <div className="text-[11px] font-mono text-indigo-300 truncate">{s.value}</div>
              </div>
              <button
                type="button"
                onClick={() => copyText(s.id, s.value)}
                className="text-zinc-400 hover:text-white p-1 shrink-0"
                title="Copy snippet"
              >
                {copiedId === s.id ? <IconCheck size={12} className="text-emerald-400" /> : <IconCopy size={12} />}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
