// Run from the project folder, after `npx electron-vite build`:  node tests/live/voice-e2e.mjs
// Voice, typing, the two switches, the floating notes and the instant commands in the REAL app, with a pretend OpenAI. NO real microphone: the
// page's microphone and "what the PC is playing" are made inside the app from Windows-voice clips (the person: Zira; a video: David).
// It changes the speakers' volume and puts it back. It does not use the mouse or send any keys.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, createWriteStream, writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startFakeOpenAi, textAnswer, toolAnswer } from '../helpers/fakeOpenAi.mjs';
import { speak, writeWav, RATE } from '../helpers/voiceWav.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9342;
const work = mkdtempSync(join(tmpdir(), 'eya-voice-'));
const userData = join(work, 'data');
const logPath = join(OUT, `voice-${Date.now()}.log`);
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 600)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logText = () => { try { return readFileSync(logPath, 'utf8'); } catch { return ''; } };
const heardLines = () => logText().split('\n').filter((l) => /heard on this PC|heard only the speakers|her own voice/.test(l));
/** How many requests reached her at all, with or without the AI. */
const requests = () => logText().split('text request').length - 1;

// ------------------------------------------------------------------ the clips
const loudness = (s) => Math.sqrt(s.reduce((a, v) => a + (Math.abs(v) > 0.01 ? v * v : 0), 0) / Math.max(1, s.filter((v) => Math.abs(v) > 0.01).length));
const level = (s, to = 0.09) => { const gain = to / loudness(s); return s.map((v) => v * gain); };
const b64 = (s) => { const b = Buffer.alloc(s.length * 2); for (let i = 0; i < s.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s[i] * 32767))), i * 2); return b.toString('base64'); };
const words = { volup: 'Volume up.', voldown: 'Turn the volume down.', mute: 'Mute.', stop: 'Stop.' };
const spoken = speak(Object.values(words), { voice: 'Microsoft Zira Desktop' });
const [video] = speak(['So today we are going to look at how the weather changed over the week, and what that means for farmers in the north. Heavy rain is expected on Friday, and the fields may flood if the drains are not cleared in time. Stay with us for the full report after the break.'], { voice: 'Microsoft David Desktop' });
const clips = Object.fromEntries(Object.keys(words).map((k, i) => [k, b64(level(spoken[i]))]));
clips.video = b64(level(video));
const clipSeconds = Object.fromEntries(Object.keys(words).map((k, i) => [k, spoken[i].length / RATE]));
writeWav(join(work, 'silence.wav'), new Float32Array(RATE * 5));
console.log('clips made');

// ------------------------------------------------------------------ the speakers' volume, read and put back by the same helper program Eya uses
const require = createRequire(join(PROJECT, 'package.json'));
require('esbuild').buildSync({ entryPoints: [join(PROJECT, 'src/main/screen/inputScript.ts')], outfile: join(work, 'inputScript.mjs'), format: 'esm', bundle: true, platform: 'node', packages: 'external', alias: { '@main': join(PROJECT, 'src/main'), '@shared': join(PROJECT, 'src/shared') }, logLevel: 'silent' });
const { INPUT_HELPER } = await import(pathToFileURL(join(work, 'inputScript.mjs')));
writeFileSync(join(work, 'helper.ps1'), '﻿' + INPUT_HELPER, 'utf8');
const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(work, 'helper.ps1')], { stdio: ['pipe', 'pipe', 'inherit'] });
let helperOut = '';
helper.stdout.on('data', (d) => (helperOut += d));
let helperId = 0;
async function volume(change) {
  const id = ++helperId;
  helper.stdin.write(JSON.stringify({ id, cmd: 'volume', s: change }) + '\n');
  for (let i = 0; i < 600; i++) {
    const line = helperOut.split('\n').find((l) => l.includes(`"id":${id},`) || l.includes(`"id":${id}}`));
    if (line !== undefined) {
      const [level, muted] = JSON.parse(line).r.split(' ');
      return { level: Number(level), muted: muted === '1' };
    }
    await sleep(100);
  }
  throw new Error('the volume helper did not answer');
}
// (what the volume was is kept in a file while the test runs: a run that is killed is put right by the next one)
const saved = join(tmpdir(), 'eya-voice-e2e-volume.json');
const volumeBefore = existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : await volume('get');
writeFileSync(saved, JSON.stringify(volumeBefore));
console.log(`your volume now: ${volumeBefore.level}%${volumeBefore.muted ? ', muted' : ''} (put back at the end)`);
// (low, because her test story is read aloud through the real speakers; the checks go by the change, so the person may move the volume meanwhile)
await volume('set 16');

// The page's microphone and the PC's sound, made inside the page: the video goes to the "speakers" and, through a pretend room, into the microphone.
const LAB = `(async () => {
  const ctx = new AudioContext({ sampleRate: 48000 }); await ctx.resume();
  const mic = ctx.createMediaStreamDestination(), spk = ctx.createMediaStreamDestination();
  const video = ctx.createGain(); video.connect(spk);
  for (const [seconds, gain] of [[0.045, 0.8], [0.09, 0.25]]) { const d = ctx.createDelay(0.5); d.delayTime.value = seconds; const g = ctx.createGain(); g.gain.value = gain; video.connect(d); d.connect(g); g.connect(mic); }
  const voice = ctx.createGain(); voice.connect(mic);
  const buffers = {}; const calls = []; const given = []; let playing = null;
  navigator.mediaDevices.getUserMedia = async (c) => {
    const speakers = !!(c && c.audio && c.audio.mandatory);
    calls.push(speakers ? 'speakers' : 'mic');
    const stream = (speakers ? spk : mic).stream.clone();
    given.push({ speakers, track: stream.getAudioTracks()[0] });
    return stream;
  };
  window.__lab = {
    add: (name, text) => { const bin = atob(text); const b = ctx.createBuffer(1, bin.length / 2, 16000); const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); d[i] = (v >= 32768 ? v - 65536 : v) / 32768; } buffers[name] = b; },
    say: (name) => new Promise((done) => { const s = ctx.createBufferSource(); s.buffer = buffers[name]; s.connect(voice); s.onended = () => done(true); s.start(); }),
    video: (on) => { if (playing) { playing.stop(); playing = null; } if (on) { playing = ctx.createBufferSource(); playing.buffer = buffers.video; playing.loop = true; playing.connect(video); playing.start(); } },
    live: () => ({ mic: given.filter((g) => !g.speakers && g.track.readyState === 'live').length, speakers: given.filter((g) => g.speakers && g.track.readyState === 'live').length }),
    calls: () => calls.slice(),
  };
  return ctx.state;
})()`;

// ------------------------------------------------------------------ the pretend AI and the app
const openai = await startFakeOpenAi();
let turns = [];
openai.state.answer = () => (turns.shift() ?? (() => textAnswer('Nothing more to do.')))();
const asked = () => openai.state.responses.length;

async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let id = 1;
  const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data.toString()); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((resolve) => { const n = id++; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  const evalIn = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 120000 });
    if (r.result?.exceptionDetails) throw new Error('page error: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  return { send, evalIn, close: () => ws.close() };
}

const env = {
  ...process.env,
  EYA_CHATGPT_TEST_BASE: openai.base,
  EYA_GEMINI_BASE_URL: 'http://127.0.0.1:1/v1beta',
  EYA_BRIDGE_PORT: '47839',
  EYA_NO_BROWSER_LAUNCH: '1',
  EYA_OLLAMA_URL: 'http://127.0.0.1:1',
  EYA_ACCESS: 'all',
};
for (const k of ['EYA_BACKUP_AI_KEY', 'EYA_CLASSIC_UI', 'EYA_NO_MIC', 'EYA_GEMINI_API_KEY']) delete env[k];

let app = null;
const log = createWriteStream(logPath);
const launch = () => {
  app = spawn('cmd.exe', ['/c', 'npx', 'electron-vite', 'preview', '--', `--remote-debugging-port=${CDP}`, `--user-data-dir=${userData}`, ...(process.env.EYA_TEST_MUTE === '1' ? ['--mute-audio'] : []), '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${join(work, 'silence.wav')}`], { cwd: PROJECT, env });
  app.stdout.pipe(log, { end: false });
  app.stderr.pipe(log, { end: false });
};
const quit = () => { if (app !== null) { try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } app = null; } };
process.on('exit', quit);

const targets = () => fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json()).catch(() => []);
async function mainPage() {
  for (let i = 0; i < 120; i++) {
    for (const t of (await targets()).filter((x) => x.type === 'page' && !x.url.startsWith('data:'))) {
      const a = await attach(t.webSocketDebuggerUrl);
      if (await a.evalIn('typeof window.eya !== "undefined" && typeof window.eya.setBarShape === "function" && document.querySelector(".eb-root") !== null').catch(() => false)) return a;
      a.close();
    }
    await sleep(1000);
  }
  throw new Error('the window never appeared');
}
let notePage = null;
async function notes() {
  if (notePage === null) {
    const t = (await targets()).find((x) => x.type === 'page' && x.url.startsWith('data:') && /eyaNotes/.test(decodeURIComponent(x.url)));
    if (t === undefined) return '';
    notePage = await attach(t.webSocketDebuggerUrl);
  }
  return (await notePage.evalIn('document.visibilityState === "visible" ? document.getElementById("root").innerText : ""').catch(() => '')) ?? '';
}
const until = async (fn, ms = 20000, step = 150) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(step); }
  return false;
};

try {
  launch();
  console.log('app starting, log: ' + logPath);
  let c = await mainPage();
  console.log('window up');
  const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
  const exists = (s) => c.evalIn(`${q(s)} !== null`);
  const press = (s) => c.evalIn(`(() => { const el = ${q(s)}; if (!el) return false; el.click(); return true; })()`);
  const pressed = (s) => c.evalIn(`${q(s)}?.getAttribute("aria-pressed")`);
  const small = () => c.evalIn('[...document.querySelectorAll(".eb-heard")].map((e) => e.textContent).join(" | ")');
  const box = () => c.evalIn(`${q('.eb-input')}?.value ?? null`);
  const state = () => c.evalIn(`${q('.eb-root')}?.dataset.state`);
  const key = async (k, code, vk) => { for (const type of ['keyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk }); };
  const typeIn = async (text, enter = true) => {
    await until(() => exists('.eb-input'));
    await c.evalIn(`${q('.eb-input')}.focus()`);
    await c.send('Input.insertText', { text });
    await sleep(150);
    if (enter) await key('Enter', 'Enter', 13);
  };
  const clearBox = async () => { await c.evalIn(`(() => { const i = ${q('.eb-input')}; i.focus(); i.select(); })()`); await key('Delete', 'Delete', 46); await sleep(200); };

  // sign in to the pretend ChatGPT, so there is an AI that can see
  if (!(await exists('.eb-menu'))) await press('.eb-icon[aria-label="Sign in and permissions"]');
  await until(() => exists('.eb-primary'));
  await c.evalIn('[...document.querySelectorAll(".eb-primary")].find((b) => /Continue with ChatGPT/.test(b.textContent))?.click()');
  check('signed in to the pretend ChatGPT', await until(() => c.evalIn('/person@example\\.com/.test(document.body.innerText)'), 30000));
  await press('.eb-icon[aria-label="Sign in and permissions"]');
  check('the microphone is off to begin with, her voice on', (await pressed('.is-mic')) === 'false' && (await pressed('.is-voice')) === 'true', [await pressed('.is-mic'), await pressed('.is-voice')]);
  await c.evalIn(LAB);
  for (const [name, data] of Object.entries(clips)) await c.evalIn(`window.__lab.add(${JSON.stringify(name)}, ${JSON.stringify(data)})`);

  // ------------------------------------------------------------------ 1. microphone off, typing
  await c.evalIn('window.__lab.video(true)');
  await c.evalIn(`${q('.eb-input')}.focus()`);
  const sentence = 'this is a long message that I am typing slowly while a video is playing and the microphone is switched off ';
  let states = new Set();
  let taken = 0;
  const typedStart = Date.now();
  let typed = '';
  for (let i = 0; Date.now() - typedStart < 20000; i++) {
    const ch = sentence[i % sentence.length];
    await c.send('Input.insertText', { text: ch });
    typed += ch;
    if (i % 10 === 0) { states.add(await state()); if (!(await exists('.eb-input'))) taken++; }
    await sleep(90);
  }
  // ('speaking' is her greeting as she starts; what must never happen is listening, thinking or working)
  check('1. mic off: typing for 20 s is never interrupted, nothing is transcribed, no AI is asked', (await box()) === typed && taken === 0 && [...states].every((s) => s === 'idle' || s === 'speaking') && heardLines().length === 0 && asked() === 0, { states: [...states], taken, heard: heardLines().length, asked: asked() });
  check('1. mic off: the microphone and the speakers are not even opened', (await c.evalIn('window.__lab.calls().length')) === 0, await c.evalIn('window.__lab.calls()'));
  await c.evalIn('window.__lab.video(false)');
  await clearBox();

  // ------------------------------------------------------------------ 2. a command while a video plays
  await press('.is-mic');
  check('the mic button switches the microphone on', await until(async () => (await pressed('.is-mic')) === 'true'));
  check('speech recognition loads', await until(() => /speech model: ready/.test(logText()), 120000, 500));
  await until(async () => (await c.evalIn('window.__lab.live().mic')) === 1, 15000);
  await c.evalIn('window.__lab.video(true)');
  const before = asked();
  const requestsBefore = requests();
  await sleep(16000);
  check('2. the video alone asks for nothing', asked() === before && requests() === requestsBefore && !['thinking', 'working'].includes(await state()), { asked: asked() - before, heard: heardLines().slice(-3) });

  const latency = {};
  const spokenCommand = async (clip, done, label) => {
    await c.evalIn(`window.__lab.say(${JSON.stringify(clip)})`);
    const end = Date.now();
    const ok = await until(done, 15000, 100);
    if (ok) latency[label] = Date.now() - end;
    return ok;
  };
  await sleep(1000);
  let level = (await volume('get')).level;
  check('2. "Volume up" is heard over the video and done', await spokenCommand('volup', async () => (await volume('get')).level >= level + 9, 'volume up, over a video'), { heard: heardLines().slice(-4), was: level, now: await volume('get') });
  check('2. and shown in the small popup', await until(async () => /Volume \d+%/.test(await small()), 5000), await small());
  await sleep(2500);
  level = (await volume('get')).level;
  check('5. then "turn the volume down"', await spokenCommand('voldown', async () => (await volume('get')).level <= level - 9, 'volume down, over a video'), { heard: heardLines().slice(-4), was: level, now: await volume('get') });
  await sleep(2500);
  await c.evalIn('window.__lab.video(false)');
  await sleep(1500);
  check('5. then "mute"', await spokenCommand('mute', async () => (await volume('get')).muted, 'mute, quiet room'), { heard: heardLines().slice(-4), now: await volume('get') });
  await volume('unmute');
  check('9. none of those asked any AI', asked() === before, asked() - before);
  await sleep(2000);

  // ------------------------------------------------------------------ typing with the microphone on
  await typeIn('remind me to', false);
  await c.evalIn('window.__lab.say("mute")');
  await sleep(6000);
  check('1. words said while something is typed are not acted on, and the text stays', !(await volume('get')).muted && (await box()) === 'remind me to' && /not acted on while you are typing/.test(logText()), { box: await box(), now: await volume('get'), heard: heardLines().slice(-3) });
  await clearBox();
  await sleep(3500);

  // ------------------------------------------------------------------ 3. interrupting her, 4. switching her voice off
  const story = 'Here is a long answer. ' + 'The quick brown fox jumps over the lazy dog near the quiet river bank, and then it walks home slowly. '.repeat(5);
  // (she can only be talked over once she is heard: making her voice takes some seconds first)
  const heardSoFar = () => logText().split('voice: first audio').length;
  let soFar = heardSoFar();
  turns = [() => textAnswer(story)];
  await typeIn('tell me a long story');
  check('she reads the answer aloud', await until(async () => heardSoFar() > soFar, 60000), await state());
  await sleep(1500);
  const stopSaid = Date.now();
  void c.evalIn('window.__lab.say("stop")');
  check('3. talking over her stops her', await until(async () => (await state()) !== 'speaking', 6000, 80) && (await c.evalIn('speechSynthesis.speaking')) === false, { state: await state(), heard: heardLines().slice(-3) });
  latency['from the first word of "stop" until she is silent'] = Date.now() - stopSaid;
  check('3. it was the talk-over that did it', /talked over/.test(logText()));
  for (const n of [2, 3]) {
    await sleep(4000);
    soFar = heardSoFar();
    turns = [() => textAnswer(story)];
    await typeIn('tell me story number ' + n);
    await until(async () => heardSoFar() > soFar, 60000);
    await sleep(1500);
    void c.evalIn('window.__lab.say("stop")');
    check(`3. and again (${n} of 3)`, await until(async () => (await state()) !== 'speaking', 6000, 80), { state: await state(), heard: heardLines().slice(-3) });
  }
  await sleep(4000);
  turns = [() => textAnswer(story)];
  await typeIn('tell me another long story');
  check('she reads again', await until(async () => (await state()) === 'speaking', 20000), await state());
  await sleep(1500);
  await press('.is-voice');
  const off = Date.now();
  check('4. switching her voice off silences her at once', await until(async () => (await state()) !== 'speaking' && (await c.evalIn('speechSynthesis.speaking')) === false, 2000, 50), await state());
  latency['silent after the speaker button'] = Date.now() - off;
  check('4. the microphone is still on', (await pressed('.is-mic')) === 'true' && (await c.evalIn('window.__lab.live().mic')) === 1);

  // ------------------------------------------------------------------ 6. closing a note while a task runs, and one more command meanwhile
  await sleep(1000);
  turns = [() => toolAnswer('computer', { say: 'Waiting for the page', steps: [{ do: 'wait', amount: 9000 }] }), () => textAnswer('Task completed successfully.')];
  await typeIn('wait for the page to load');
  check('a task is running', await until(async () => (await state()) === 'working' || (await exists('.eb-working')), 15000));
  check('4. both switches stay within reach while she works', await until(async () => (await exists('.eb-bar .is-mic')) && (await exists('.eb-bar .is-voice')), 5000));
  level = (await volume('get')).level;
  await typeIn('volume up');
  check('5. a second command is done while the task runs', await until(async () => (await volume('get')).level >= level + 9 && /Volume \d+%/.test(await small()), 8000), { small: await small(), was: level, now: await volume('get') });
  check('6. and the task carries on to the end', await until(async () => /Task completed successfully/.test(await small()), 30000), { small: await small(), state: await state() });

  // ------------------------------------------------------------------ a question that waits, in the small popup
  turns = [() => textAnswer('Shall I send it to them?'), () => textAnswer('Sent.')];
  await typeIn('send the message');
  check('7. a question shows with Yes and No', await until(async () => /Shall I send it/.test(await small()) && /Yes/.test(await small()), 15000), await small());
  check('7. and it is not in a black box as well', !/Shall I send it/.test(await notes()), await notes());
  await sleep(14000);
  check('7. the question is still there much later', /Shall I send it/.test(await small()), await small());
  const askedBefore = asked();
  await press('.eb-heard .eb-actions .is-primary');
  const lastAsked = () => JSON.stringify(openai.state.responses.at(-1)?.input ?? '', (k, v) => (typeof v === 'string' && v.startsWith('data:') ? 'image' : v));
  check('7. Yes on it answers her', await until(() => asked() === askedBefore + 1 && /\byes\b/i.test(lastAsked()), 10000), { asked: asked() - askedBefore, sent: lastAsked().slice(-500) });
  await sleep(2000);

  // ------------------------------------------------------------------ stop by voice
  turns = [() => toolAnswer('computer', { say: 'Waiting', steps: [{ do: 'wait', amount: 20000 }] }), () => textAnswer('I should never get to say this.')];
  await typeIn('wait a long time');
  await until(async () => (await exists('.eb-working')), 10000);
  await sleep(2000);
  await c.evalIn('window.__lab.say("stop")');
  check('"Stop" said aloud ends a running task', await until(async () => !(await exists('.eb-working')), 9000), await state());
  await sleep(2000);

  // ------------------------------------------------------------------ 7. switching back and forth
  for (let i = 0; i < 9; i++) { await press('.is-mic'); await sleep(120); }
  await sleep(2500);
  const afterOdd = { pressed: await pressed('.is-mic'), live: await c.evalIn('window.__lab.live()') };
  check('7. after many quick switches, off means nothing is left open', afterOdd.pressed === 'false' && afterOdd.live.mic === 0 && afterOdd.live.speakers === 0, afterOdd);
  await press('.is-mic');
  await sleep(2500);
  const afterOn = await c.evalIn('window.__lab.live()');
  check('7. and on means exactly one microphone', afterOn.mic === 1 && afterOn.speakers === 1, afterOn);

  // what she costs this PC while listening and doing nothing (all her processes; the processor as a share of all cores, over 5 s)
  await sleep(4000);
  const cost = execFileSync('powershell.exe', ['-NoProfile', '-Command', `$f={ Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.CommandLine -like '*${userData.split('\\').join('?')}*' -or $_.CommandLine -like '*${work.split('\\').pop()}*' } | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } }; $a=& $f; $c=($a | Measure-Object CPU -Sum).Sum; Start-Sleep 5; $b=& $f; '{0} {1} {2}' -f [math]::Round((($b | Measure-Object CPU -Sum).Sum - $c)/5/[Environment]::ProcessorCount*100,1), [math]::Round(($b | Measure-Object WorkingSet64 -Sum).Sum/1MB), $b.Count`]).toString().trim();
  console.log('MEASURED idle with the microphone on: processor %, memory MB, processes: ' + cost);

  // the graphics chip is set up only in a quiet spell: left alone, it still happens
  check('speed: left quiet, the graphics chip is tried', await until(() => /graphics chip/.test(logText()), 120000, 1000), logText().split('\n').filter((l) => /speech model: ready,/.test(l)).slice(-2));
  console.log('MEASURED ' + (logText().match(/speech model: ready, loaded in \d+ms, using [^"]*/g) ?? []).filter((l) => /graphics/.test(l)).join(' | '));

  // ------------------------------------------------------------------ 10. restart
  await c.evalIn('window.eya.setSettings({ noteOpacity: 0.8 })');
  await sleep(1500);
  quit();
  notePage = null;
  await sleep(3000);
  launch();
  c = await mainPage();
  await sleep(3000);
  const kept = { mic: await pressed('.is-mic'), voice: await pressed('.is-voice'), opacity: (await c.evalIn('window.eya.getSettings()')).settings.noteOpacity };
  check('10. after a restart: the microphone on, her voice off, the notes as set', kept.mic === 'true' && kept.voice === 'false' && kept.opacity === 0.8, kept);

  console.log('MEASURED from the end of the spoken words (or the click) to done, in ms: ' + JSON.stringify(latency));
} catch (err) {
  check('the run finished', false, String(err?.stack ?? err));
} finally {
  quit();
  try {
    await volume(`set ${volumeBefore.level}`);
    await volume(volumeBefore.muted ? 'mute' : 'unmute');
    rmSync(saved, { force: true });
    console.log(`volume put back to ${volumeBefore.level}%`);
  } finally {
    helper.stdin.end();
    openai.close?.();
    await sleep(1000);
    try { rmSync(work, { recursive: true, force: true }); } catch { /* in use */ }
  }
  console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`, ' log:', logPath);
  process.exit(failures === 0 ? 0 : 1);
}
