import type { ScreenShare } from './screenShare';

const visualActions = new Set([
  'open_application','window_control','close_application','desktop_mouse','desktop_keys',
  'screen_click','screen_elements','open_url','open_website','find_and_open_website',
  'click_on_page','fill_on_page','inspect_page','scroll_page','wait_on_page','switch_browser_tab',
  'go_back','go_forward','reload_page','find_on_page','read_page','press_key_on_page',
]);

/** Runs after permission and argument checks, regardless of which UI started the command. */
export function observeActions(share:ScreenShare, enabled:()=>boolean) {
  return async (name:string)=>{
    if(!visualActions.has(name)||!enabled())return;
    const status=share.status();
    if(!status.active && status.stopped==='user')return;
    if(!status.active)share.start(true);
    share.touch();
    if(!await share.freshFrame() || !enabled()) {
      const paused=share.status().paused;
      throw Error(paused ? 'Screen paused while '+paused.app+' is visible.' : 'No current desktop frame. Action paused.');
    }
  };
}
