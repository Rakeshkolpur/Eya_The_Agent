/**
 * What the model is told while the person is sharing their screen with Eya (the Live Screen page): that the screen is for DOING the work with, not only for
 * describing. Without this line a request typed on that page was answered with a description of the picture and nothing was done.
 */
export function screenSharingLine(): string {
  return [
    'The person has the Live Screen page open and is sharing their screen with you right now.',
    'Do the work yourself with your tools (open sites, click and type like a person, files, windows, documents): do not only describe the screen and do not tell them to do it.',
    'When what they ask depends on what is on their screen, call describe_screen first (it needs no permission, never ask for it), then act on what you saw.',
    'Never read out a password, a card number or a one-time code you can see: say "a password field" instead.',
  ].join(' ');
}
