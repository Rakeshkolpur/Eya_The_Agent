import { describe, expect, it } from 'vitest';
import { backgroundHandsOn } from '../src/main/screen/handsMode';

// The owner's choice: Eya uses the real, visible mouse and keyboard unless background mode is asked for on purpose.
describe('how Eya works the desktop', () => {
  it('uses the real mouse and keyboard unless told otherwise', () => {
    expect(backgroundHandsOn({})).toBe(false);
    expect(backgroundHandsOn({ EYA_BACKGROUND_HANDS: '0' })).toBe(false);
  });
  it('has a background mode that is asked for by name', () => {
    expect(backgroundHandsOn({ EYA_BACKGROUND_HANDS: '1' })).toBe(true);
  });
});
