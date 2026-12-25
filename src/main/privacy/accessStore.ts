import { ipcMain } from 'electron';
import { rootLogger } from '@main/logging/logger';
import { realIo } from '@main/privacy/communicationAccessStore';
import type { StoreIo } from '@main/privacy/communicationAccessStore';
import { ACCESS_AREAS, ACCESS_TEXT, ALL_ALLOWED, parseAccessState, parseAllow, UNDECIDED } from '@shared/access';
import type { AccessAllow, AccessArea, AccessState } from '@shared/access';
import { IpcChannels } from '@shared/ipcContract';

const log = rootLogger.child('access');

/**
 * Which permission each tool needs ('free': none, because it only touches Eya's own notes). Every tool Eya registers must be listed here:
 * a tool that is not is refused until everything is allowed, and tests/access.test.ts fails.
 */
export const TOOL_AREAS: Readonly<Record<string, AccessArea | 'free'>> = {
  // Eya's own notes and routines (a routine's steps go through the tools again, so each step is checked on its own)
  answer_routine_suggestion: 'free', communication_access_status: 'free', forget_memory: 'free', list_memories: 'free', list_routines: 'free',
  remember: 'free', save_routine: 'free', update_routine: 'free', delete_routine: 'free', run_routine: 'free', browser_status: 'free', stop_screen_share: 'free',

  // websites
  attach_file: 'web', click_on_page: 'web', close_browser_tab: 'web', connect_chrome: 'web', deep_research: 'web', download_file: 'web', download_from_site: 'web',
  fill_on_page: 'web', find_and_open_website: 'web', find_chat: 'web', find_chat_files: 'web', find_on_page: 'web', inspect_page: 'web', learn_chat_names: 'web',
  list_browser_tabs: 'web', live_chat: 'web', open_url: 'web', open_website: 'web', play_on_youtube: 'web', read_page: 'web', scroll_page: 'web',
  share_file_to_chat: 'web', wait_on_page: 'web', skip_ads: 'web', social_attach_image: 'web', social_compose: 'web', social_draft: 'web', social_make_image: 'web',
  social_profile: 'web', switch_browser_tab: 'web', verify_sent: 'web', wait_for_user_in_browser: 'web', web_search: 'web', go_back: 'web', go_forward: 'web', reload_page: 'web',

  // looking at the screen
  describe_screen: 'screen', screen_elements: 'screen', start_screen_share: 'screen', take_screenshot: 'screen',

  // the computer itself: apps, windows, sound and power, Office, and the PC fixer
  check_microphone: 'control', clear_temp_files: 'control', clipboard_clear: 'control', clipboard_read: 'control', clipboard_write: 'control', close_application: 'control',
  edit_user_path: 'control', excel_work: 'control', find_program: 'control', fix_microphone: 'control', flush_dns: 'control', get_brightness: 'control', get_volume: 'control',
  install_program: 'control', list_background_apps: 'control', list_pc_changes: 'control', list_startup_apps: 'control', list_windows: 'control', lock_screen: 'control',
  mute_volume: 'control', notepad_write: 'control', open_application: 'control', open_settings_page: 'control', open_windows_settings: 'control', pc_check: 'control',
  powerpoint_work: 'control', remove_environment_variable: 'control', rename_pc: 'control', restart_computer: 'control', restart_explorer: 'control',
  restart_windows_service: 'control', run_windows_command: 'control', screen_click: 'control', desktop_mouse: 'control', desktop_keys: 'control', set_brightness: 'control', set_environment_variable: 'control',
  set_startup_apps: 'control', set_volume: 'control', shutdown_computer: 'control', speed_up_pc: 'control', start_stopped_apps: 'control', stop_background_apps: 'control',
  undo_pc_change: 'control', uninstall_program: 'control', unmute_volume: 'control', window_control: 'control', word_edit: 'control', word_format: 'control',
  word_from_image: 'control', word_read: 'control', word_reference: 'control', word_status: 'control', word_structure: 'control', word_write: 'control',

  // the person's files
  analyze_document: 'files', close_file: 'files', copy_file: 'files', create_folder: 'files', delete_file: 'files', delete_folder: 'files', empty_recycle_bin: 'files',
  find_file: 'files', find_folder: 'files', find_recycle_bin_item: 'files', get_recycle_bin_count: 'files', get_recycle_bin_items: 'files', move_file: 'files',
  open_file: 'files', open_folder: 'files', permanently_delete_recycle_bin_item: 'files', read_file: 'files', rename_file: 'files', restore_all_recycle_bin_items: 'files',
  restore_recycle_bin_item: 'files', zip_folder: 'files',
  // (it reads a file of the person's and sends it to a website, so it needs the files permission as well as the web one the page itself needs)
  upload_file_to_page: 'files',
};

/** What is said when a permission is off: which one, and where the person turns it on. */
export function offMessage(area: AccessArea, decided: boolean): string {
  return decided
    ? `“${ACCESS_TEXT[area].name}” is turned off for Eya. You can turn it on in Settings → Permissions.`
    : 'Eya has not been given permission yet. Open Eya and answer the first-start question.';
}

/** The person's permissions, kept in one small file in Eya's data folder. */
export class AccessStore {
  private state: AccessState = UNDECIDED;
  private readonly listeners = new Set<(s: AccessState) => void>();

  constructor(
    private readonly path: string,
    private readonly io: StoreIo = realIo,
    /** Only for testing a copy run from source: everything allowed, nothing asked, nothing saved. */
    private readonly forceAll = false,
  ) {}

  load(): AccessState {
    if (this.forceAll) return (this.state = { decided: true, allow: ALL_ALLOWED });
    const text = this.io.read(this.path);
    if (text === null) return (this.state = UNDECIDED);
    try {
      this.state = parseAccessState(JSON.parse(text));
    } catch {
      log.warn('permissions file is not valid; the person is asked again');
      this.state = UNDECIDED;
    }
    return this.state;
  }

  get(): AccessState {
    return this.state;
  }

  allows(area: AccessArea): boolean {
    return this.state.allow[area];
  }

  /** The person's answer (the first one, or a change in Settings). */
  set(allow: unknown): AccessState {
    this.state = { decided: true, allow: parseAllow(allow) };
    if (!this.forceAll) {
      try {
        this.io.write(this.path, JSON.stringify(this.state, null, 2));
      } catch (err) {
        log.warn('could not save the permissions; they last until Eya is closed', { err: String(err) });
      }
    }
    log.info('permissions set', { ...this.state.allow });
    for (const listener of this.listeners) listener(this.state);
    return this.state;
  }

  onChange(listener: (s: AccessState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** For the tool registry: why this tool may not run, or null. */
  blockFor(tool: string): { readonly plugin: string; readonly reason: string } | null {
    const area = TOOL_AREAS[tool];
    if (area === 'free') return null;
    if (area === undefined) {
      const off = ACCESS_AREAS.find((a) => !this.state.allow[a]);
      return off === undefined ? null : { plugin: 'permissions', reason: offMessage(off, this.state.decided) };
    }
    return this.state.allow[area] ? null : { plugin: 'permissions', reason: offMessage(area, this.state.decided) };
  }

  /** A line for the AI's context, so it can say why it cannot do something instead of pretending it has no such ability. */
  summary(): string {
    const off = ACCESS_AREAS.filter((a) => !this.state.allow[a]);
    if (off.length === 0) return '';
    return `The person has not allowed: ${off.map((a) => ACCESS_TEXT[a].name).join(', ')}. If a request needs one of these, say it is turned off and that they can turn it on in Settings → Permissions.`;
  }
}

export function registerAccessIpc(store: AccessStore, send: (channel: string, payload: unknown) => void): void {
  ipcMain.handle(IpcChannels.accessGet, () => store.get());
  ipcMain.handle(IpcChannels.accessSet, (_evt, allow: unknown) => store.set(allow));
  store.onChange((s) => send(IpcChannels.accessChanged, s));
}
