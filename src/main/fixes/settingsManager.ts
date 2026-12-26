/**
 * settingsManager.ts
 * -------------------------------------------------------------
 * Persists user preferences (dispatch mode, UI mode, onboarding state,
 * Auto-Turbo config, Meeting Shield, excluded adapters, app/port rules,
 * LAN gateway defaults, and floating speed pill preference) locally to
 * `<userData>/settings.json`.
 *
 * Security / safety note:
 *   systemProxyActive and wintunActive are intentionally NEVER persisted
 *   so NetFlo always launches in a clean, non-invasive state.
 */

import fs from 'fs';
import path from 'path';
import type { DispatchMode, AppRule, PortRule, AutoTurboConfig, UiMode } from '../../shared/types';

export interface PersistedSettings {
  mode: DispatchMode;
  uiMode: UiMode;
  onboardingDismissed: boolean;
  meetingShieldActive: boolean;
  miniPillEnabled: boolean;
  autoTurbo: AutoTurboConfig;
  appRules: AppRule[];
  portRules: PortRule[];
  excludedAdapterNames: string[];
  lanGateway: {
    enabled: boolean;
    allowedSubnetsOnly: boolean;
    socksPort: number;
    httpPort: number;
  };
}

export const DEFAULT_SETTINGS: PersistedSettings = {
  mode: 'round-robin',
  uiMode: 'simple',
  onboardingDismissed: false,
  meetingShieldActive: true,
  miniPillEnabled: false,
  autoTurbo: {
    enabled: false,
    active: false,
    highThroughputThresholdBps: 2 * 1024 * 1024,
    highLatencyThresholdMs: 150,
    secondaryAdapterIndex: null,
  },
  appRules: [
    { id: 'discord', processName: 'discord.exe', mode: 'gaming', pinnedAdapterIndex: null, enabled: true },
    { id: 'steam', processName: 'steam.exe', mode: 'weighted', pinnedAdapterIndex: null, enabled: true },
    { id: 'obs', processName: 'obs64.exe', mode: 'failover', pinnedAdapterIndex: null, enabled: false },
  ],
  portRules: [],
  excludedAdapterNames: [],
  lanGateway: {
    enabled: false,
    allowedSubnetsOnly: true,
    socksPort: 1080,
    httpPort: 8080,
  },
};

const VALID_MODES = new Set<DispatchMode>(['round-robin', 'weighted', 'failover', 'gaming']);

export class SettingsManager {
  private storagePath: string;
  private settings: PersistedSettings;

  constructor(customStorageDir?: string) {
    let storageDir = customStorageDir ?? '';
    if (!storageDir) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { app } = require('electron');
        storageDir = app?.getPath('userData') || process.cwd();
      } catch {
        storageDir = process.cwd();
      }
    }
    this.storagePath = path.join(storageDir, 'settings.json');
    this.settings = this.loadFromDisk();
  }

  public get(): PersistedSettings {
    return {
      ...this.settings,
      autoTurbo: { ...this.settings.autoTurbo, active: false },
      appRules: this.settings.appRules.map(r => ({ ...r })),
      portRules: this.settings.portRules.map(r => ({ ...r })),
      excludedAdapterNames: [...this.settings.excludedAdapterNames],
      lanGateway: { ...this.settings.lanGateway },
    };
  }

  public update(patch: Partial<PersistedSettings>): PersistedSettings {
    this.settings = {
      ...this.settings,
      ...patch,
      mode: patch.mode && VALID_MODES.has(patch.mode) ? patch.mode : this.settings.mode,
      uiMode: patch.uiMode === 'simple' || patch.uiMode === 'advanced' ? patch.uiMode : this.settings.uiMode,
      autoTurbo: patch.autoTurbo
        ? { ...this.settings.autoTurbo, ...patch.autoTurbo, active: false }
        : this.settings.autoTurbo,
      lanGateway: patch.lanGateway
        ? { ...this.settings.lanGateway, ...patch.lanGateway }
        : this.settings.lanGateway,
    };
    this.saveToDisk();
    return this.get();
  }

  private loadFromDisk(): PersistedSettings {
    try {
      if (!fs.existsSync(this.storagePath)) return structuredClone(DEFAULT_SETTINGS);
      const raw = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
      if (!raw || typeof raw !== 'object') return structuredClone(DEFAULT_SETTINGS);

      return {
        mode: VALID_MODES.has(raw.mode) ? raw.mode : DEFAULT_SETTINGS.mode,
        uiMode: raw.uiMode === 'advanced' ? 'advanced' : 'simple',
        onboardingDismissed: Boolean(raw.onboardingDismissed),
        meetingShieldActive: typeof raw.meetingShieldActive === 'boolean'
          ? raw.meetingShieldActive
          : DEFAULT_SETTINGS.meetingShieldActive,
        miniPillEnabled: Boolean(raw.miniPillEnabled),
        autoTurbo: {
          ...DEFAULT_SETTINGS.autoTurbo,
          ...(raw.autoTurbo && typeof raw.autoTurbo === 'object' ? raw.autoTurbo : {}),
          active: false,
        },
        appRules: Array.isArray(raw.appRules) ? raw.appRules : DEFAULT_SETTINGS.appRules,
        portRules: Array.isArray(raw.portRules) ? raw.portRules : DEFAULT_SETTINGS.portRules,
        excludedAdapterNames: Array.isArray(raw.excludedAdapterNames)
          ? raw.excludedAdapterNames.filter((x: unknown) => typeof x === 'string')
          : [],
        lanGateway: {
          ...DEFAULT_SETTINGS.lanGateway,
          ...(raw.lanGateway && typeof raw.lanGateway === 'object' ? raw.lanGateway : {}),
        },
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }

  public saveToDisk(): void {
    try {
      const dir = path.dirname(this.storagePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.storagePath, JSON.stringify(this.settings, null, 2), 'utf8');
    } catch (e) {
      console.warn(`[SettingsManager] Failed to save settings to ${this.storagePath}:`, e);
    }
  }
}
