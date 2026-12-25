// The real helper program: the speakers' volume (put back as it was), and pressing a button by its name in a window of our own.
// Run with: EYA_LIVE_DESKTOP=1 npx vitest run tests/live/instantHelper.live.test.ts
import { spawn, execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INPUT_HELPER } from '../../src/main/screen/inputScript';
import { ReaderProcess } from '../../src/main/writing/ReaderProcess';

const RUN = process.env['EYA_LIVE_DESKTOP'] === '1';
const suite = RUN ? describe : describe.skip;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const FORM = String.raw`
param($dir)
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$f = New-Object System.Windows.Forms.Form
$f.Text = 'Eya button probe'
$f.Width = 340; $f.Height = 160; $f.TopMost = $true; $f.StartPosition = 'CenterScreen'
$b = New-Object System.Windows.Forms.Button
$b.Text = 'Skip ad'; $b.Left = 100; $b.Top = 40; $b.Width = 120; $b.Height = 36
$b.Add_Click({ [IO.File]::AppendAllText("$dir\clicked.txt", "x") })
$f.Controls.Add($b)
$f.Add_Shown({ $f.Activate(); [IO.File]::WriteAllText("$dir\handle.txt", [string]$f.Handle.ToInt64()) })
[System.Windows.Forms.Application]::Run($f)
`;

suite('volume and buttons, for real', () => {
  let work = '';
  let helper: ReaderProcess;
  let form: ChildProcess | undefined;
  let before: { level: number; muted: boolean } | null = null;

  const ask = async (cmd: Record<string, unknown>): Promise<string> => {
    const reply = (await helper.ask(cmd, 15_000)) as { ok?: boolean; r?: string; why?: string } | null;
    if (reply?.ok !== true) throw new Error(`helper: ${reply?.why ?? 'no answer'}`);
    return reply.r ?? '';
  };
  const volume = async (change: string): Promise<{ level: number; muted: boolean }> => {
    const [level, muted] = (await ask({ cmd: 'volume', s: change })).split(' ');
    return { level: Number(level), muted: muted === '1' };
  };

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'eya-instant-'));
    mkdirSync(join(work, 'scripts'));
    helper = new ReaderProcess(join(work, 'scripts'), undefined, 30_000, { fileName: 'input-helper.ps1', text: INPUT_HELPER });
    await ask({ cmd: 'ping' });
    before = await volume('get');
  }, 90_000);

  afterAll(async () => {
    if (before !== null) {
      await volume(`set ${before.level}`).catch(() => undefined);
      await volume(before.muted ? 'mute' : 'unmute').catch(() => undefined);
    }
    helper?.close();
    try {
      if (form?.pid !== undefined) execFileSync('taskkill', ['/PID', String(form.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      // gone
    }
    await sleep(500);
    rmSync(work, { recursive: true, force: true });
  });

  it('reads and sets the volume exactly (and puts it back)', async () => {
    expect(before!.level).toBeGreaterThanOrEqual(0);
    expect((await volume('set 23')).level).toBe(23);
    expect((await volume('get')).level).toBe(23);
    expect((await volume('change 10')).level).toBe(33);
    expect((await volume('change -10')).level).toBe(23);
    expect((await volume('mute')).muted).toBe(true);
    expect((await volume('mute')).muted).toBe(true);
    expect((await volume('unmute')).muted).toBe(false);
  }, 60_000);

  it('presses a button of the window in front by its name, without the mouse', async () => {
    writeFileSync(join(work, 'form.ps1'), `﻿${FORM}`, 'utf8');
    form = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', join(work, 'form.ps1'), work], { windowsHide: false, stdio: 'ignore' });
    for (let i = 0; i < 100 && !existsSync(join(work, 'handle.txt')); i += 1) await sleep(200);
    await sleep(600);
    await ask({ cmd: 'foreground', a: Number(readFileSync(join(work, 'handle.txt'), 'utf8')) }).catch(() => '');
    await sleep(300);
    const mouse = await ask({ cmd: 'where' });
    expect(await ask({ cmd: 'press', s: 'skip ad|skip\tSome other program' })).toBe('elsewhere');
    const started = Date.now();
    expect(await ask({ cmd: 'press', s: 'skip ad|skip\tbutton probe' })).toBe('pressed');
    console.log(`pressed in ${Date.now() - started}ms`);
    await sleep(500);
    expect(readFileSync(join(work, 'clicked.txt'), 'utf8')).toBe('x');
    expect(await ask({ cmd: 'where' })).toBe(mouse);
    expect(await ask({ cmd: 'press', s: 'no such button\t' })).toBe('none');
  }, 60_000);
});
