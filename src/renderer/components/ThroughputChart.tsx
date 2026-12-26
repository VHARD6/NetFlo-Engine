import React from 'react';
import {
  AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';
import type { NetworkAdapter } from '../../shared/types';
import type { ChartDataPoint } from '../hooks/useNetFlo';

interface ThroughputChartProps {
  adapters: NetworkAdapter[];
  history: ChartDataPoint[];
  source: 'os' | 'proxy';
}

const COLORS = [
  '#10b981', // Emerald
  '#38bdf8', // Sky
  '#6366f1', // Indigo
  '#f59e0b', // Amber
  '#ec4899', // Pink
];

function formatRate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_048_576) return `${(value / 1_048_576).toFixed(1)} MB/s`;
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB/s`;
  return `${Math.round(value)} B/s`;
}

export function ThroughputChart({ adapters, history, source }: ThroughputChartProps) {
  const connectedAdapters = adapters.filter(a => a.status === 'connected');

  if (connectedAdapters.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-zinc-500 text-xs font-mono">
        Waiting for connected network adapters...
      </div>
    );
  }

  // Ensure chart always renders clean axes/gridlines even on the very first tick
  const chartData: ChartDataPoint[] =
    history.length > 0
      ? history
      : [
          Object.fromEntries([
            ['t', Date.now()],
            ...connectedAdapters.flatMap(a => [
              [`${source === 'os' ? 'os_rx' : 'rx'}_${a.ifIndex}`, 0],
              [`${source === 'os' ? 'os_tx' : 'tx'}_${a.ifIndex}`, 0],
            ]),
          ]) as ChartDataPoint,
        ];

  const rxPrefix = source === 'os' ? 'os_rx' : 'rx';
  const txPrefix = source === 'os' ? 'os_tx' : 'tx';

  const labelByKey = new Map<string, string>();
  for (const a of connectedAdapters) {
    labelByKey.set(`${rxPrefix}_${a.ifIndex}`, `${a.name} Download`);
    labelByKey.set(`${txPrefix}_${a.ifIndex}`, `${a.name} Upload`);
  }

  return (
    <div className="h-full w-full flex flex-col">
      <div className="flex-1 min-h-0 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={chartData} margin={{ top: 8, right: 8, bottom: 2, left: 4 }}>
            <defs>
              {connectedAdapters.map((adapter, i) => {
                const color = COLORS[i % COLORS.length];
                return (
                  <React.Fragment key={adapter.ifIndex}>
                    <linearGradient id={`grad_rx_${source}_${adapter.ifIndex}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={color} stopOpacity={0.3} />
                      <stop offset="100%" stopColor={color} stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id={`grad_tx_${source}_${adapter.ifIndex}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={color} stopOpacity={0.12} />
                      <stop offset="100%" stopColor={color} stopOpacity={0.0} />
                    </linearGradient>
                  </React.Fragment>
                );
              })}
            </defs>

            <CartesianGrid stroke="rgba(255,255,255,0.04)" vertical={false} />
            <XAxis dataKey="t" hide />
            <YAxis
              tickFormatter={formatRate}
              tick={{ fontSize: 10, fill: '#71717a', fontFamily: 'monospace' }}
              width={58}
              tickLine={false}
              axisLine={false}
              domain={[0, (dataMax: number) => Math.max(dataMax, 1024 * 64)]}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: '#0e1017',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                borderRadius: 6,
                fontSize: 11,
                fontFamily: 'monospace',
                color: '#f4f4f5',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.6)',
                padding: '6px 10px',
              }}
              labelFormatter={() => (source === 'os' ? 'Total OS Throughput' : 'Proxy-Bonded Throughput')}
              formatter={(value: number, name: string) => [
                formatRate(value),
                labelByKey.get(name) ?? name,
              ]}
            />

            {connectedAdapters.map((adapter, i) => {
              const color = COLORS[i % COLORS.length];
              return (
                <React.Fragment key={adapter.ifIndex}>
                  <Area
                    type="monotone"
                    dataKey={`${rxPrefix}_${adapter.ifIndex}`}
                    name={`${rxPrefix}_${adapter.ifIndex}`}
                    stroke={color}
                    strokeWidth={1.8}
                    fill={`url(#grad_rx_${source}_${adapter.ifIndex})`}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey={`${txPrefix}_${adapter.ifIndex}`}
                    name={`${txPrefix}_${adapter.ifIndex}`}
                    stroke={color}
                    strokeWidth={1.2}
                    strokeDasharray="3 3"
                    fill={`url(#grad_tx_${source}_${adapter.ifIndex})`}
                    dot={false}
                    isAnimationActive={false}
                  />
                </React.Fragment>
              );
            })}
          </AreaChart>
        </ResponsiveContainer>
      </div>

      {/* Compact external legend so the plot retains full vertical height */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1.5 px-1 text-[10px] font-mono text-zinc-400 shrink-0">
        {connectedAdapters.map((adapter, i) => {
          const color = COLORS[i % COLORS.length];
          return (
            <div key={adapter.ifIndex} className="flex items-center gap-2">
              <span className="inline-block w-3 h-0.5 rounded-full" style={{ backgroundColor: color }} />
              <span className="text-zinc-300">{adapter.name}</span>
              <span className="text-zinc-600">solid=down, dashed=up</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
