import { describe, expect, it } from 'vitest';
import { InstantCommands, parseInstant } from '../src/main/agent/computer/instant';
import type { Instant, InstantDeps } from '../src/main/agent/computer/instant';

describe('what is done without any AI', () => {
  const is = (words: string, command: Instant): void => expect(parseInstant(words), words).toEqual(command);

  it('knows the sound, however it is said', () => {
    for (const w of ['Increase the volume.', 'volume up', 'Can you turn it up please', 'louder', 'Hey Eya, turn the volume up', 'raise the sound']) is(w, { kind: 'volume', by: 10 });
    for (const w of ['decrease the volume', 'turn it down', 'quieter', 'too loud', 'lower the volume']) is(w, { kind: 'volume', by: -10 });
    is('turn it up a bit', { kind: 'volume', by: 4 });
    is('volume down a lot', { kind: 'volume', by: -20 });
    is('set the volume to 40%', { kind: 'volume_set', percent: 40 });
    is('volume 75 percent', { kind: 'volume_set', percent: 75 });
    is('full volume', { kind: 'volume_set', percent: 100 });
    is('mute', { kind: 'mute', on: true });
    is('unmute it', { kind: 'mute', on: false });
  });

  it('knows the player and follow-ups', () => {
    for (const w of ['pause', 'Pause the video.', 'stop the song', 'pause it']) is(w, { kind: 'media', action: 'pause' });
    for (const w of ['play', 'resume the video', 'unpause']) is(w, { kind: 'media', action: 'resume' });
    for (const w of ['play the next one', 'Next.', 'next song', 'play another one', 'skip this song']) is(w, { kind: 'media', action: 'next' });
    for (const w of ['previous', 'play the previous one', 'go back to the last song']) is(w, { kind: 'media', action: 'previous' });
    for (const w of ['skip the ad', 'skip ad', 'skip the adds', 'skip']) is(w, { kind: 'skip_ad' });
    is('again', { kind: 'again' });
    is('a bit more', { kind: 'again' });
  });

  it('knows the keys', () => {
    expect(parseInstant('scroll down')).toMatchObject({ kind: 'keys', keys: 'pagedown' });
    expect(parseInstant('go back')).toMatchObject({ kind: 'keys', keys: 'alt+left', where: 'browser' });
    expect(parseInstant('close this tab')).toMatchObject({ kind: 'keys', keys: 'ctrl+w' });
    expect(parseInstant('copy this')).toMatchObject({ kind: 'keys', keys: 'ctrl+c' });
    is('full screen', { kind: 'fullscreen', on: true });
    is('type Hello World', { kind: 'type', text: 'Hello World' });
  });

  it('knows what to play', () => {
    is('play Tum Hi Ho', { kind: 'play', query: 'tum hi ho' });
    is('Open YouTube and play a song.', { kind: 'play', query: 'latest hit songs' });
    is('play some music', { kind: 'play', query: 'latest hit songs' });
    is('play despacito on youtube', { kind: 'play', query: 'despacito' });
    is('play something by Arijit Singh', { kind: 'play', query: 'arijit singh songs' });
  });

  it('leaves everything else to the AI', () => {
    for (const w of ['open Chrome', 'send hi to Ravi', 'type a letter to my boss', 'play the video in my downloads folder', 'play my recording', 'turn up the heat in the room', 'go back to the form and fix my name', 'next week remind me', 'stop', 'continue', 'resume', 'yes', 'what is the volume of a sphere', 'download this song', 'play the game']) {
      expect(parseInstant(w), w).toBeNull();
    }
  });
});

function fake(front: { process: string; title: string } | null = null, buttons: string[] = []) {
  const log: string[] = [];
  let level = 50;
  let muted = false;
  let clock = 1000;
  const deps: InstantDeps = {
    volume: async (change) => {
      log.push(`volume ${change}`);
      const [verb, n] = change.split(' ');
      if (verb === 'change') level = Math.max(0, Math.min(100, level + Number(n)));
      if (verb === 'set') level = Number(n);
      muted = verb === 'mute' ? true : verb === 'get' ? muted : false;
      return { level, muted };
    },
    keys: async (k) => (log.push(`keys ${k}`), true),
    type: async (t) => (log.push(`type ${t}`), true),
    press: async (names, title) => {
      log.push(`press ${names[0]}`);
      return title !== 'nothing' && names.some((n) => buttons.includes(n));
    },
    front: async () => front,
    play: async (q) => (log.push(`play ${q}`), { ok: true, spoken: `Playing ${q}.` }),
    sleep: () => new Promise<void>(() => undefined),
    now: () => clock,
  };
  return { log, instant: new InstantCommands(deps), later: (ms: number) => (clock += ms) };
}

describe('doing them', () => {
  it('changes the volume, and "again" does it once more', async () => {
    const t = fake();
    expect((await t.instant.run(parseInstant('volume up')!))?.spoken).toBe('Volume 60%.');
    expect((await t.instant.run(parseInstant('a bit more')!))?.spoken).toBe('Volume 70%.');
    expect((await t.instant.run(parseInstant('mute')!))?.spoken).toBe('Muted.');
    t.later(10 * 60_000);
    expect(await t.instant.run(parseInstant('again')!)).toBeNull();
  });

  it('uses the player on YouTube, and the media keys elsewhere', async () => {
    const yt = fake({ process: 'chrome', title: 'Song - YouTube - Google Chrome' }, ['pause (k)', 'skip']);
    await yt.instant.run(parseInstant('pause')!);
    await yt.instant.run(parseInstant('next one')!);
    await yt.instant.run(parseInstant('previous')!);
    await yt.instant.run(parseInstant('skip the ad')!);
    await yt.instant.run(parseInstant('full screen')!);
    expect(yt.log.filter((l) => l.startsWith('keys'))).toEqual(['keys medianext', 'keys alt+left', 'keys f']);
    expect(yt.log).toContain('press pause (k)');
    yt.instant.stop();
    const other = fake({ process: 'notepad', title: 'notes' });
    await other.instant.run(parseInstant('pause')!);
    expect(other.log).toEqual(['keys mediaplaypause']);
    // (no "Skip" is pressed in a program that is not YouTube, and browser keys are not sent into a text editor)
    expect(await other.instant.run(parseInstant('skip')!)).toBeNull();
    expect(await other.instant.run(parseInstant('close this tab')!)).toBeNull();
  });

  it('says where a thing is, aloud; leaves it to the AI when the screen has nothing clearly so named', async () => {
    const t = fake();
    expect(await t.instant.run(parseInstant('where is the send button')!)).toBeNull();
    const asked: string[] = [];
    const shows = new InstantCommands({ point: async (wish: { words: string }) => (asked.push(wish.words), { spoken: 'Here is Send. I marked it.' }) } as unknown as InstantDeps);
    expect(await shows.run(parseInstant('where is the send button')!)).toEqual({ ok: true, spoken: 'Here is Send. I marked it.', quiet: false });
    expect(asked).toEqual(['send']);
    expect(await shows.run(parseInstant('where is the send button')!, { busy: true })).toBeNull();
  });

  it('while a task works the screen, only the sound and the player', async () => {
    const t = fake();
    expect(await t.instant.run(parseInstant('scroll down')!, { busy: true })).toBeNull();
    expect(await t.instant.run(parseInstant('mute')!, { busy: true })).not.toBeNull();
  });
});
