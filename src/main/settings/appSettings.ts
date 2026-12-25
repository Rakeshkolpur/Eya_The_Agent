import { rootLogger } from '@main/logging/logger';
import { realIo } from '@main/privacy/communicationAccessStore';
import type { StoreIo } from '@main/privacy/communicationAccessStore';
import type { AppSettings } from '@shared/ipcContract';
import { parsePerformanceSetting } from '@shared/performance';
import { DEFAULT_LANGUAGE, isEyaLanguage } from '@shared/language';
import { DEFAULT_LOCAL_MODEL, isModelName } from '@shared/localAi';
import { countryContext, DEFAULT_COUNTRY } from '@main/chat/phoneNumbers';
import type { Point } from '@main/windows/geometry';

const log = rootLogger.child('settings');

export const DEFAULT_APP_SETTINGS: AppSettings = { showBubble: true, tapToTalk: true, talkWhileWorking: true, keepHistory: true, keepChats: true, autoScreenLook: true, multiLiveChats: true, ownCursor: true, autoShareScreen: true, floatingNotes: true, noteOpacity: 0.97, performance: 'auto', aiFirst: 'auto', localModel: DEFAULT_LOCAL_MODEL, language: DEFAULT_LANGUAGE, browser: 'eya', country: DEFAULT_COUNTRY.region };

/** Reads saved settings. Anything that is missing, the wrong type or not an object falls back to its default. */
export function parseAppSettings(raw: unknown): AppSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return DEFAULT_APP_SETTINGS;
  const r = raw as Record<string, unknown>;
  const flag = (key: 'showBubble' | 'tapToTalk' | 'talkWhileWorking' | 'keepHistory' | 'keepChats' | 'autoScreenLook' | 'multiLiveChats' | 'ownCursor' | 'autoShareScreen' | 'floatingNotes'): boolean => (typeof r[key] === 'boolean' ? (r[key] as boolean) : DEFAULT_APP_SETTINGS[key]);
  return {
    showBubble: flag('showBubble'),
    tapToTalk: flag('tapToTalk'),
    talkWhileWorking: flag('talkWhileWorking'),
    keepHistory: flag('keepHistory'),
    keepChats: flag('keepChats'),
    autoScreenLook: flag('autoScreenLook'),
    multiLiveChats: flag('multiLiveChats'),
    ownCursor: flag('ownCursor'),
    autoShareScreen: flag('autoShareScreen'),
    floatingNotes: flag('floatingNotes'),
    noteOpacity: typeof r['noteOpacity'] === 'number' && Number.isFinite(r['noteOpacity']) ? Math.max(0.4, Math.min(1, r['noteOpacity'])) : DEFAULT_APP_SETTINGS.noteOpacity,
    performance: parsePerformanceSetting(r['performance']),
    aiFirst: r['aiFirst'] === 'backup' || r['aiFirst'] === 'local' || r['aiFirst'] === 'local-only' ? r['aiFirst'] : 'auto',
    localModel: isModelName(r['localModel']) ? r['localModel'] : DEFAULT_LOCAL_MODEL,
    language: isEyaLanguage(r['language']) ? r['language'] : DEFAULT_LANGUAGE,
    browser: r['browser'] === 'mine' ? 'mine' : 'eya',
    country: countryContext(typeof r['country'] === 'string' ? r['country'] : undefined).region,
  };
}

/**
 * Eya's few app settings (is the bubble shown, does a click on it start a conversation, is a history of what she did kept): one small
 * file in her data folder. Not memory — nothing the user said or did is in it.
 */
export class AppSettingsStore {
  private settings: AppSettings = DEFAULT_APP_SETTINGS;
  private readonly listeners = new Set<(s: AppSettings) => void>();

  constructor(
    private readonly path: string,
    private readonly io: StoreIo = realIo,
  ) {}

  load(): AppSettings {
    const text = this.io.read(this.path);
    if (text === null) return (this.settings = DEFAULT_APP_SETTINGS);
    try {
      this.settings = parseAppSettings(JSON.parse(text));
    } catch {
      log.warn('settings file is not valid; using the defaults');
      this.settings = DEFAULT_APP_SETTINGS;
    }
    return this.settings;
  }

  get(): AppSettings {
    return this.settings;
  }

  /** Applies a change and saves it. If it cannot be saved it is still applied for this run (and logged). */
  update(patch: Partial<AppSettings>): AppSettings {
    const next = parseAppSettings({ ...this.settings, ...patch });
    this.settings = next;
    try {
      this.io.write(this.path, JSON.stringify(next, null, 2));
    } catch (err) {
      log.warn('could not save settings; the change lasts until Eya is closed', { err: String(err) });
    }
    for (const listener of this.listeners) listener(next);
    return next;
  }

  onChange(listener: (s: AppSettings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** Where the bubble was last left (its top-left corner on the desktop), so it is there again next time. */
export class WindowStateStore {
  private bubble: Point | null = null;
  /** Where the person dragged the bar (the middle of it and its top); null while it is in its first home. */
  private bar: { readonly cx: number; readonly top: number } | null = null;

  constructor(
    private readonly path: string,
    private readonly io: StoreIo = realIo,
  ) {}

  load(): Point | null {
    const text = this.io.read(this.path);
    this.bubble = null;
    this.bar = null;
    if (text === null) return null;
    try {
      const raw = JSON.parse(text.replace(/^\uFEFF/, '')) as { bubble?: { x?: unknown; y?: unknown }; bar?: { cx?: unknown; top?: unknown } };
      const { x, y } = raw.bubble ?? {};
      if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) this.bubble = { x: Math.round(x), y: Math.round(y) };
      const { cx, top } = raw.bar ?? {};
      if (typeof cx === 'number' && typeof top === 'number' && Number.isFinite(cx) && Number.isFinite(top)) this.bar = { cx: Math.round(cx), top: Math.round(top) };
    } catch {
      // A file that cannot be read means nothing was remembered.
    }
    return this.bubble;
  }

  get(): Point | null {
    return this.bubble;
  }

  /** Where the bar was left, or null for its first home. */
  loadBar(): { readonly cx: number; readonly top: number } | null {
    this.load();
    return this.bar;
  }

  saveBubble(at: Point): void {
    this.load();
    this.bubble = { x: Math.round(at.x), y: Math.round(at.y) };
    this.write();
  }

  saveBar(at: { readonly cx: number; readonly top: number } | null): void {
    this.load();
    this.bar = at === null ? null : { cx: Math.round(at.cx), top: Math.round(at.top) };
    this.write();
  }

  private write(): void {
    try {
      this.io.write(this.path, JSON.stringify({ ...(this.bubble !== null ? { bubble: this.bubble } : {}), ...(this.bar !== null ? { bar: this.bar } : {}) }, null, 2));
    } catch (err) {
      log.warn('could not remember where the window is', { err: String(err) });
    }
  }
}
