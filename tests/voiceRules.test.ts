import { describe, expect, it } from 'vitest';
import { isFromSpeakers, isHerOwnVoice, isNoise, isStopWords, isTyping, withoutName } from '../src/renderer/voiceRules';

describe('what counts as a spoken request', () => {
  it('throws away what the recognizer makes of noise', () => {
    for (const t of ['', ' you ', 'Thank you.', 'Thanks for watching!', '[Music]', '(applause)', 'Hmm.', 'no no no no', 'Bye-bye.', '♪ music ♪']) expect(isNoise(t), t).toBe(true);
  });
  it('keeps short commands', () => {
    for (const t of ['Pause.', 'Next', 'Mute', 'Stop.', 'Volume up', 'Open Chrome', 'No.', 'Yes.', 'Go back']) expect(isNoise(t), t).toBe(false);
  });
  it('knows stop however it is said, and only stop', () => {
    for (const t of ['Stop.', 'stop it', 'Wait, stop.', 'Okay stop please', 'cancel that', 'Never mind']) expect(isStopWords(t), t).toBe(true);
    for (const t of ['stop the video', 'cancel my subscription', 'wait for the page', 'open the stop watch']) expect(isStopWords(t), t).toBe(false);
  });
  it('takes her name off the front', () => {
    expect(withoutName('Hey Eya, open Chrome.')).toBe('open Chrome.');
    expect(withoutName('Eya volume up')).toBe('volume up');
    expect(withoutName('Hey Eya')).toBe('');
    expect(withoutName('open the eye chart')).toBe('open the eye chart');
  });
  it('knows her own voice coming back', () => {
    const said = ['I opened YouTube and it is playing now.', 'Volume up.'];
    expect(isHerOwnVoice('opened YouTube and is playing now', said)).toBe(true);
    expect(isHerOwnVoice('Volume up', said)).toBe(true);
    expect(isHerOwnVoice('play the next one', said)).toBe(false);
    expect(isHerOwnVoice('stop', ['Say stop and I will stop.'])).toBe(false);
  });
  it('knows the words of a video that leaked through', () => {
    const video = 'Heavy rain is expected on Friday, and the fields may flood if the drains are not cleared in time.';
    expect(isFromSpeakers('And the fields we plug into dreams are not clear.', video)).toBe(true);
    expect(isFromSpeakers('Open YouTube and play a song', video)).toBe(false);
    expect(isFromSpeakers('the drains', video)).toBe(false);
  });
  it('holds voice back while the person types', () => {
    expect(isTyping('send a mes', 0, 100_000)).toBe(true);
    expect(isTyping('', 99_000, 100_000)).toBe(true);
    expect(isTyping('', 90_000, 100_000)).toBe(false);
  });
});
