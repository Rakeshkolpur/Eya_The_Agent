/**
 * How Eya works the desktop.
 *
 * Normal (the default, the owner's choice): the REAL mouse and keyboard, seen moving like a person's hand. While she works she uses the
 * laptop's pointer and shares it: the person may move it meanwhile (she waits for their hand, then puts it back). Esc stops her.
 *
 * Background ("do not disturb my mouse"): a painted pointer and messages sent straight to native controls. It leaves the person's mouse alone,
 * but cannot work web pages, the Start menu or the taskbar. Switched on with EYA_BACKGROUND_HANDS=1.
 */
export const backgroundHandsOn = (env: Readonly<Record<string, string | undefined>> = process.env): boolean => env['EYA_BACKGROUND_HANDS'] === '1';
