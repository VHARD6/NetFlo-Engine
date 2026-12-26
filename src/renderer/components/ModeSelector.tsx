import React from 'react';
import type { DispatchMode } from '../../../shared/types';
import { IconLayers, IconShield, IconActivity } from './Icons';

interface ModeSelectorProps {
  mode: DispatchMode;
  onChange: (mode: DispatchMode) => void;
  disabled: boolean;
}

interface ModeOption {
  value: DispatchMode;
  label: string;
  badge: string;
  icon: React.ReactNode;
  description: string;
}

const MODES: ModeOption[] = [
  {
    value: 'weighted',
    label: 'Combine Speed (Smart)',
    badge: 'Best for 5G + Wi-Fi',
    icon: <IconLayers size={14} className="text-emerald-400" />,
    description: 'Sends proportionally more downloads to whichever connection is faster so a quick 5G phone is never slowed down by weaker Wi-Fi.',
  },
  {
    value: 'round-robin',
    label: 'Equal Split',
    badge: '1:1 Balance',
    icon: <IconLayers size={14} className="text-indigo-400" />,
    description: 'Splits connections evenly across every active network. Best when both connections have similar speeds.',
  },
  {
    value: 'failover',
    label: 'Backup Only (Anti-Disconnect)',
    badge: 'Never Drop',
    icon: <IconShield size={14} className="text-emerald-400" />,
    description: 'Uses your main connection and automatically shifts new traffic to your backup link if internet cuts out.',
  },
  {
    value: 'gaming',
    label: 'Low Ping (Gaming & Calls)',
    badge: 'Low Jitter',
    icon: <IconActivity size={14} className="text-sky-400" />,
    description: 'Keeps games, Discord, and video calls on your lowest-latency connection while splitting downloads across all links.',
  },
];

export function ModeSelector({ mode, onChange, disabled }: ModeSelectorProps) {
  return (
    <div className="glass-panel p-4 space-y-3">
      <div className="flex items-center justify-between pb-1">
        <span className="section-label">Connection Mode</span>
        <span className="text-[11px] font-mono text-zinc-400">
          Active: <span className="text-zinc-200 capitalize font-medium">{mode}</span>
        </span>
      </div>

      <div className="divide-y divide-white/[0.06] border-y border-white/[0.06] rounded-lg overflow-hidden">
        {MODES.map(opt => {
          const isSelected = mode === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange(opt.value)}
              disabled={disabled}
              className={`
                w-full text-left py-3 px-3.5 transition-all duration-150 flex items-start gap-3.5
                disabled:opacity-40 disabled:cursor-not-allowed interactive-row
                ${isSelected ? 'bg-indigo-500/[0.08]' : 'bg-transparent'}
              `}
            >
              {/* Radio Indicator */}
              <div className="pt-0.5 shrink-0">
                <div
                  className={`
                    w-4 h-4 rounded-full border flex items-center justify-center transition-all
                    ${isSelected ? 'border-indigo-400 bg-indigo-500 shadow-[0_0_8px_rgba(99,102,241,0.5)]' : 'border-zinc-700 bg-transparent'}
                  `}
                >
                  {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                </div>
              </div>

              {/* Text & Metadata */}
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {opt.icon}
                    <span className={`text-xs font-semibold ${isSelected ? 'text-white' : 'text-zinc-300'}`}>
                      {opt.label}
                    </span>
                  </div>
                  <span className={isSelected ? 'badge-purple text-[10px]' : 'badge-gray text-[10px]'}>
                    {opt.badge}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400 mt-1 leading-relaxed pl-5">
                  {opt.description}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
