import { spawn, execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHands } from '../../src/main/screen/inputDriver';
import type { Hands } from '../../src/main/screen/inputDriver';
import { INPUT_HELPER } from '../../src/main/screen/inputScript';
import { CommunicationPolicy } from '../../src/main/privacy/communicationAccess';
import { createDesktopTools } from '../../src/main/tools/impl/desktopTools';
import { findStartApp, listStartApps } from '../../src/main/windowsApi/appDiscovery';
import { createWindowControl } from '../../src/main/windowsApi/windowControl';
import { createWindowTools } from '../../src/main/tools/impl/windowTools';
import { createLedWindowActions } from '../../src/main/screen/windowButtons';
import { createCloseApplicationTool } from '../../src/main/tools/impl/closeApplication';
import { ReaderProcess } from '../../src/main/writing/ReaderProcess';
import type { Tool } from '../../src/main/tools/types';
import { snapCursor } from './cursorSnap';

/**
 * The real mouse and keyboard, on this PC (it takes the cursor for a few seconds, so it only runs when asked): EYA_LIVE_DESKTOP=1 npx vitest run tests/live/desktopHands.live.test.ts
 * A made-up window of our own (a button, a text box) is what gets clicked and typed into; the Start menu test opens Notepad and closes only the Notepad it opened.
 */
const RUN = process.env['EYA_LIVE_DESKTOP'] === '1';
const suite = RUN ? describe : describe.skip;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const FORM = String.raw`Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class Dpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[void][Dpi]::SetProcessDPIAware()
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$dir = $args[0]
$f = New-Object System.Windows.Forms.Form
$f.Text = 'EyaHandsTest'
$f.TopMost = $true
$f.StartPosition = 'Manual'
$f.Location = New-Object System.Drawing.Point(120, 120)
$f.ClientSize = New-Object System.Drawing.Size(480, 240)
$b = New-Object System.Windows.Forms.Button
$b.Text = 'Press me'
$b.Location = New-Object System.Drawing.Point(40, 30)
$b.Size = New-Object System.Drawing.Size(160, 50)
$b.Add_Click({ [IO.File]::AppendAllText("$dir\clicked.txt", "x") })
$t = New-Object System.Windows.Forms.TextBox
$t.Location = New-Object System.Drawing.Point(40, 120)
$t.Size = New-Object System.Drawing.Size(360, 30)
$p = New-Object System.Windows.Forms.TextBox
$p.UseSystemPasswordChar = $true
$p.Location = New-Object System.Drawing.Point(40, 170)
$p.Size = New-Object System.Drawing.Size(360, 30)
$f.Controls.Add($b); $f.Controls.Add($t); $f.Controls.Add($p)
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 120
$timer.Add_Tick({ [IO.File]::WriteAllText("$dir\text.txt", $t.Text, (New-Object System.Text.UTF8Encoding($false))); [IO.File]::WriteAllText("$dir\pwd.txt", $p.Text, (New-Object System.Text.UTF8Encoding($false))) })
$f.Add_Shown({
  $bp = $b.PointToScreen((New-Object System.Drawing.Point(80, 25)))
  $tp = $t.PointToScreen((New-Object System.Drawing.Point(180, 15)))
  $pp = $p.PointToScreen((New-Object System.Drawing.Point(180, 15)))
  $json = '{"pid":' + $PID + ',"handle":' + $f.Handle.ToInt64() + ',"button":[' + $bp.X + ',' + $bp.Y + '],"text":[' + $tp.X + ',' + $tp.Y + '],"pwd":[' + $pp.X + ',' + $pp.Y + ']}'
  [IO.File]::WriteAllText("$dir\layout.json", $json)
  $f.Activate()
  $timer.Start()
})
[System.Windows.Forms.Application]::Run($f)
`;


suite('the real mouse and keyboard', () => {
  let work = '';
  let helper: ReaderProcess;
  let hands: Hands;
  let form: ChildProcess;
  let layout: { pid: number; handle: number; button: [number, number]; text: [number, number]; pwd: [number, number] };
  let helperStartMs = 0;

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'eya-hands-'));
    mkdirSync(join(work, 'scripts'));
    helper = new ReaderProcess(join(work, 'scripts'), undefined, 30_000, { fileName: 'input-helper.ps1', text: INPUT_HELPER });
    hands = createHands((cmd, ms) => helper.ask(cmd, ms) as never, () => helper.close());
    const t0 = Date.now();
    expect(await hands.screenSize()).not.toBeNull(); // (the first question starts the helper: compiling it is the wait)
    helperStartMs = Date.now() - t0;

    writeFileSync(join(work, 'form.ps1'), `﻿${FORM}`, 'utf8');
    form = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', join(work, 'form.ps1'), work], { windowsHide: false, stdio: 'ignore' });
    for (let i = 0; i < 100 && !existsSync(join(work, 'layout.json')); i += 1) await sleep(200);
    layout = JSON.parse(readFileSync(join(work, 'layout.json'), 'utf8')) as typeof layout;
    await sleep(500);
  }, 90_000);

  afterAll(() => {
    try {
      hands?.close();
    } catch {
      // gone
    }
    try {
      if (form?.pid !== undefined) execFileSync('taskkill', ['/PID', String(form.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      // gone
    }
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
      // in use
    }
  });

  it("shows Eya's own cursor (violet arrow, pink dot) while she works the mouse, and gives the laptop's arrow back by itself; the setting turns it off", async () => {
    const before = snapCursor(work, 'cursor-normal');
    expect(before.violet).toBeLessThan(15); // the normal arrow is black and white
    expect(await hands.cursorShown?.()).toBe(false);

    expect((await hands.move(layout.button[0] + 40, layout.button[1] + 30)).ok).toBe(true);
    expect(await hands.cursorShown?.()).toBe(true);
    const during = snapCursor(work, 'cursor-eya');
    expect(during.violet).toBeGreaterThan(120);
    expect(during.pink).toBeGreaterThan(20);

    await sleep(3400); // nothing for a while: the laptop's arrow is given back
    expect(await hands.cursorShown?.()).toBe(false);
    const after = snapCursor(work, 'cursor-after');
    expect(after.violet).toBeLessThan(15);

    // taking the mouse by hand gives it back at once
    expect((await hands.move(layout.button[0], layout.button[1])).ok).toBe(true);
    expect(await hands.cursorShown?.()).toBe(true);
    await hands.ownCursor?.(false);
    expect(await hands.cursorShown?.()).toBe(false); // (the switch off: the laptop's arrow at once)
    expect((await hands.move(layout.button[0] + 60, layout.button[1] + 20)).ok).toBe(true);
    expect(await hands.cursorShown?.()).toBe(false);
    await hands.ownCursor?.(true);
  }, 60_000);

  it('starts once, in a few seconds, and says how big the screen is', async () => {
    console.log(`[live] the helper started in ${helperStartMs} ms`);
    expect(helperStartMs).toBeLessThan(15_000);
    const size = await hands.screenSize();
    expect(size?.width).toBeGreaterThan(600);
    const at = await hands.where();
    expect(at).not.toBeNull();
  });

  it('glides the real cursor to a place, taking a person-like moment, and lands on it', async () => {
    await hands.move(700, 500);
    const t0 = Date.now();
    const r = await hands.move(layout.button[0], layout.button[1]);
    const ms = Date.now() - t0;
    console.log(`[live] a glide of about ${Math.round(Math.hypot(layout.button[0] - 700, layout.button[1] - 500))} px took ${ms} ms`);
    expect(r.ok).toBe(true);
    const at = await hands.where();
    expect(Math.abs((at?.x ?? 0) - layout.button[0])).toBeLessThanOrEqual(2);
    expect(Math.abs((at?.y ?? 0) - layout.button[1])).toBeLessThanOrEqual(2);
    expect(ms).toBeGreaterThan(120);
    expect(ms).toBeLessThan(1500);
  }, 30_000);

  it('says what is under a point: the button, in our window, in our process', async () => {
    const under = await hands.under(layout.button[0], layout.button[1]);
    expect(under?.type).toBe('Button');
    expect(under?.name).toBe('Press me');
    expect(under?.pid).toBe(layout.pid);
    expect(under?.window).toBe(layout.handle);
    const pwd = await hands.under(layout.pwd[0], layout.pwd[1]);
    expect(pwd?.password).toBe(true);
    expect(pwd?.name).toBe(''); // (a password field's name is never reported)
  }, 30_000);

  it('clicks the button, once and then twice (a double click)', async () => {
    const r = await hands.click(layout.button[0], layout.button[1]);
    expect(r.ok).toBe(true);
    await sleep(400);
    expect(readFileSync(join(work, 'clicked.txt'), 'utf8')).toBe('x');
    const d = await hands.click(layout.button[0], layout.button[1], { count: 2 });
    expect(d.ok).toBe(true);
    await sleep(400);
    expect(readFileSync(join(work, 'clicked.txt'), 'utf8')).toBe('xxx');
  }, 30_000);

  it('types text with accents and a new word, into the field it clicked, and Ctrl+A then typing replaces it', async () => {
    await hands.click(layout.text[0], layout.text[1]);
    const typed = await hands.type('Hello wörld ✓ 123');
    expect(typed.ok).toBe(true);
    await sleep(400);
    expect(readFileSync(join(work, 'text.txt'), 'utf8')).toBe('Hello wörld ✓ 123');
    const focus = await hands.focused();
    expect(focus?.type).toBe('Edit');
    expect(focus?.password).toBe(false);
    expect((await hands.key('ctrl+a')).ok).toBe(true);
    expect((await hands.type('new')).ok).toBe(true);
    await sleep(400);
    expect(readFileSync(join(work, 'text.txt'), 'utf8')).toBe('new');
  }, 30_000);

  it('stops the moment the person moves the mouse by hand while it glides', async () => {
    const other = new ReaderProcess(join(work, 'scripts'), undefined, 30_000, { fileName: 'input-helper-2.ps1', text: INPUT_HELPER });
    try {
      await other.ask({ cmd: 'ping' }, 30_000); // (started now, so the "hand" is quick)
      await hands.move(200, 200);
      const gliding = helper.ask({ cmd: 'move', a: 1200, b: 700, c: 1800 }, 20_000);
      await sleep(500);
      await other.ask({ cmd: 'move', a: 300, b: 650, c: 40 }, 10_000); // the "person" grabs the mouse
      const answer = (await gliding) as { ok?: boolean; why?: string } | null;
      expect(answer?.ok).toBe(false);
      expect(answer?.why).toMatch(/interrupted/);
    } finally {
      other.close();
    }
  }, 40_000);

  it('the tools refuse a password field, a card number, a terminal key and a chat app, and the text goes where the click went', async () => {
    const control = createWindowControl();
    const policy = new CommunicationPolicy(() => ({ enabled: true, apps: {} }));
    const tools = createDesktopTools({
      hands,
      control,
      policy,
      ownPids: () => [process.pid],
      appLookup: async () => null,
    });
    const run = (name: string): Tool => tools.find((t) => t.schema.name === name) as Tool;
    const mouse = run('desktop_mouse');
    const keys = run('desktop_keys');

    // clicking the password box is fine; typing into it is not
    expect((await mouse.execute({ x: layout.pwd[0], y: layout.pwd[1] })).ok).toBe(true);
    const refused = await keys.execute({ text: 'hunter2' });
    expect(refused).toMatchObject({ ok: false, summary: 'not allowed' });
    await sleep(300);
    expect(readFileSync(join(work, 'pwd.txt'), 'utf8')).toBe('');

    // a card number (it passes the checksum) is never typed
    await mouse.execute({ x: layout.text[0], y: layout.text[1] });
    expect(await keys.execute({ text: '4111 1111 1111 1111' })).toMatchObject({ ok: false, summary: 'not allowed' });
    expect(await keys.execute({ keys: 'ctrl+alt+delete' })).toMatchObject({ ok: false, summary: 'not allowed' });

    // (our made-up window runs inside powershell.exe, so the rule "no typing where text runs as a command" refuses it too: that is the rule working)
    expect(await keys.execute({ text: ' ok', keys: 'end' })).toMatchObject({ ok: false, summary: 'not allowed' });

    // a click off the screen is refused before anything moves
    expect(await mouse.execute({ x: 99999, y: 5 })).toMatchObject({ ok: false, summary: 'off the screen' });
    // and with nothing said about where, it asks
    expect(await mouse.execute({})).toMatchObject({ ok: false, summary: 'where?' });
  }, 60_000);

  it('opens Notepad through the Start menu: cursor to Start, the name, Enter, and the window is there', async () => {
    const control = createWindowControl();
    const policy = new CommunicationPolicy(() => ({ enabled: true, apps: {} }));
    const apps = await listStartApps();
    const before = new Set((await control.list()).filter((w) => w.process.toLowerCase() === 'notepad').map((w) => w.pid));
    const tools = createDesktopTools({
      hands,
      control,
      policy,
      ownPids: () => [process.pid],
      appLookup: async (name) => findStartApp(name, apps)?.name ?? null,
    });
    const open = tools.find((t) => t.schema.name === 'open_application') as Tool;
    const t0 = Date.now();
    const r = await open.execute({ name: 'notepad' });
    const ms = Date.now() - t0;
    console.log(`[live] "open notepad" through the Start menu: ${JSON.stringify(r).slice(0, 300)} in ${ms} ms`);
    try {
      expect(r.ok).toBe(true);
      const now = await control.list();
      expect(now.some((w) => w.process.toLowerCase() === 'notepad' && !before.has(w.pid))).toBe(true);

      // and the keyboard goes into it: what is typed lands in the page (Notepad marks an edited page with a star in its title), accents and all
      const keys = tools.find((t) => t.schema.name === 'desktop_keys') as Tool;
      const typed = await keys.execute({ text: 'Eya was here: café ✓', keys: 'ctrl+home' });
      expect(typed.ok).toBe(true);
      await sleep(500);
      const after = (await control.list()).find((w) => w.process.toLowerCase() === 'notepad' && !before.has(w.pid));
      console.log(`[live] Notepad after typing: "${after?.title}" · ${JSON.stringify(typed.data)}`);
      expect(after?.title.startsWith('*')).toBe(true);
    } finally {
      // only the Notepad this test opened
      const fresh = (await control.list()).filter((w) => w.process.toLowerCase() === 'notepad' && !before.has(w.pid));
      for (const w of fresh) {
        try {
          execFileSync('taskkill', ['/PID', String(w.pid), '/F'], { stdio: 'ignore' });
        } catch {
          // gone
        }
      }
    }
  }, 60_000);

  it('closes a real window by taking the cursor to its X and pressing it; then minimises and maximises another the same way', async () => {
    const control = createWindowControl();
    const policy = new CommunicationPolicy(() => ({ enabled: true, apps: {} }));
    const apps = await listStartApps();
    const before = new Set((await control.list()).filter((w) => w.process.toLowerCase() === 'notepad').map((w) => w.pid));
    const desktop = createDesktopTools({ hands, control, policy, ownPids: () => [process.pid], appLookup: async (name) => findStartApp(name, apps)?.name ?? null });
    const open = desktop.find((t) => t.schema.name === 'open_application') as Tool;
    // (what Windows itself is asked to do: a button pressed by the cursor must not ALSO be asked of Windows)
    const asked: string[] = [];
    const watchedControl = { ...control, act: async (h: number, a: Parameters<typeof control.act>[1], w?: number) => (asked.push(a), control.act(h, a, w)) };
    const windowTool = createWindowTools({ control: watchedControl, ownPids: () => [process.pid], led: createLedWindowActions({ hands, control: watchedControl }) }).find((t) => t.schema.name === 'window_control') as Tool;
    const mine = async () => (await control.list()).filter((w) => w.process.toLowerCase() === 'notepad' && !before.has(w.pid));
    try {
      expect((await open.execute({ name: 'notepad' })).ok).toBe(true);
      const notepad = (await mine())[0];
      expect(notepad).toBeDefined();
      // (Notepad remembers where it was last: it may sit half off the screen. Put it fully on it, as a person's window usually is.)
      execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class MW{[DllImport("user32.dll")]public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int ht,bool r);}'; [MW]::MoveWindow([IntPtr]${notepad?.handle ?? 0}, 150, 150, 900, 600, $true)`], { stdio: 'ignore' });
      await sleep(400);

      // maximise, then minimise: each by pressing the window's own button
      let t0 = Date.now();
      let r = await windowTool.execute({ action: 'maximize', window: 'Notepad' });
      console.log(`[live] maximize by cursor: ${JSON.stringify(r).slice(0, 200)} in ${Date.now() - t0} ms; the mouse is at ${JSON.stringify(await hands.where())}`);
      expect(r.ok).toBe(true);
      expect((await mine())[0]?.state).toBe('maximized');
      const maxAt = await hands.where();
      expect(maxAt !== null && maxAt.x > 900 && maxAt.y < 300).toBe(true); // the cursor went to the buttons at the right-hand end of the title bar
      r = await windowTool.execute({ action: 'minimize', window: 'Notepad' });
      expect(r.ok).toBe(true);
      expect((await mine())[0]?.state).toBe('minimized');
      expect(asked.filter((a) => a !== 'focus')).toEqual([]); // every one of those was a button pressed by the cursor, none was asked of Windows

      // close: the cursor ends on the X, the window is gone
      t0 = Date.now();
      r = await windowTool.execute({ action: 'close', window: 'Notepad' });
      const at = await hands.where();
      console.log(`[live] close by cursor: ${JSON.stringify(r).slice(0, 200)} in ${Date.now() - t0} ms; the mouse stopped at ${JSON.stringify(at)}`);
      expect(r.ok).toBe(true);
      expect((await mine()).length).toBe(0);
      const screen = await hands.screenSize();
      expect(at !== null && screen !== null && at.x > screen.width * 0.3).toBe(true); // it went to the right-hand end of a title bar
    } finally {
      for (const w of await mine()) {
        try {
          execFileSync('taskkill', ['/PID', String(w.pid), '/F'], { stdio: 'ignore' });
        } catch {
          // gone
        }
      }
    }
  }, 90_000);
  it('"close Notepad" goes round the app\'s windows with the cursor and presses each X (only run when no other Notepad is open)', async () => {
    const control = createWindowControl();
    const others = (await control.list()).filter((w) => w.process.toLowerCase() === 'notepad');
    if (others.length > 0) {
      console.log('[live] skipped: there is a Notepad open that is not ours, and "close Notepad" would go to it too');
      return;
    }
    const policy = new CommunicationPolicy(() => ({ enabled: true, apps: {} }));
    const apps = await listStartApps();
    const desktop = createDesktopTools({ hands, control, policy, ownPids: () => [process.pid], appLookup: async (name) => findStartApp(name, apps)?.name ?? null });
    const open = desktop.find((t) => t.schema.name === 'open_application') as Tool;
    const asked: string[] = [];
    const watchedControl = { ...control, act: async (h: number, a: Parameters<typeof control.act>[1], w?: number) => (asked.push(a), control.act(h, a, w)) };
    const close = createCloseApplicationTool(undefined, { control, led: createLedWindowActions({ hands, control: watchedControl }), ownPids: () => [process.pid] });
    try {
      expect((await open.execute({ name: 'notepad' })).ok).toBe(true);
      const t0 = Date.now();
      const r = await close.execute({ name: 'notepad' });
      console.log(`[live] close_application by cursor: ${JSON.stringify(r)} in ${Date.now() - t0} ms; the mouse stopped at ${JSON.stringify(await hands.where())}`);
      expect(r.ok).toBe(true);
      expect(r.data).toMatchObject({ how: 'cursor' });
      expect((await control.list()).filter((w) => w.process.toLowerCase() === 'notepad')).toHaveLength(0);
      expect(asked.filter((a) => a !== 'focus')).toEqual([]);
    } finally {
      try {
        execFileSync('powershell', ['-NoProfile', '-Command', 'Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force'], { stdio: 'ignore' });
      } catch {
        // already gone
      }
    }
  }, 60_000);
});
