/**
 * Jobs on a file (change its type, make it a certain size, join, split…). They are done on a website in the browser, as a person would do them.
 * The instructions say so; these rules also give the AI the file's whole path to choose it with, and stop the two wrong turns it took in real
 * use: PowerShell to shrink a file, Word to convert a PDF.
 */

const CHANGE = /\b(?:convert\w*|compress\w*|resiz\w+|re-size|reduc\w+|shrink\w*|enlarge\w*|merg\w+|combin\w+|join|split\w*|separat\w+|extract\w*|rotat\w+|crop\w*|watermark\w*|unlock\w*|remove (?:the )?(?:background|password|watermark)|change (?:the )?(?:size|format))\b/i;
const A_FILE = /\b(?:pdfs?|docx?|word|excel|xlsx?|pptx?|powerpoint|images?|photos?|pictures?|pics?|jpe?gs?|png|webp|videos?|audio|mp3|mp4|files?|documents?|pages?|scan)\b/i;
const A_SIZE = /\b\d+(?:\.\d+)?\s*(?:kb|mb)\b/i;
/** "this pdf in word", "these photos to pdf". */
const INTO = /\b(?:pdfs?|images?|photos?|pictures?|jpe?g|png|docx?|word|excel|files?|documents?|pages?)\b[^.?!]{0,40}?\b(?:to|into|in|as)\s+(?:an?\s+)?(?:pdf|word|docx?|excel|jpe?g|png|mp3|mp4|text)\b/i;

export function isFileJob(task: string): boolean {
  if (CHANGE.test(task) && A_FILE.test(task)) return true;
  if (A_SIZE.test(task) && (A_FILE.test(task) || /\b(?:make|want|need)\b/i.test(task))) return true;
  return INTO.test(task);
}

const GIVING = /\b(?:send|share|post|forward|mail|put)\b/i;
const SOMETHING_TO_GIVE = /\b(?:pdfs?|docx?|excel|xlsx?|pptx?|images?|photos?|pictures?|pics?|videos?|audio|files?|documents?|scan|resume|cv|certificates?|invoice|report|receipt|screenshot)\b/i;

/** A job she needs the file's path for: changing it, putting it on a website, or sending it to somebody. */
export function needsFiles(task: string): boolean {
  return isFileJob(task) || /\b(?:upload|attach)\w*\b/i.test(task) || (GIVING.test(task) && SOMETHING_TO_GIVE.test(task));
}

/** Words of the request that a file is likely to be called by ("my resume"), to look for in file names. */
export function namesIn(task: string): readonly string[] {
  return [...new Set(task.toLowerCase().match(/\b(?:resume|cv|certificate|invoice|receipt|report)\b/g) ?? [])];
}

const KINDS: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/\bpdfs?\b/i, ['pdf']],
  [/\b(?:images?|photos?|pictures?|pics?|jpe?gs?|png|webp|scan)\b/i, ['jpg', 'jpeg', 'png', 'webp']],
  [/\b(?:word|docx?)\b/i, ['docx', 'doc']],
  [/\b(?:excel|xlsx?)\b/i, ['xlsx', 'xls', 'csv']],
  [/\b(?:powerpoint|pptx?)\b/i, ['pptx', 'ppt']],
  [/\bvideos?\b|\bmp4\b/i, ['mp4', 'mkv', 'mov']],
  [/\baudio\b|\bmp3\b/i, ['mp3', 'wav', 'm4a']],
];
const ANY_KIND = KINDS.flatMap(([, extensions]) => extensions);

/** The kinds of file the request is about (all the usual kinds when it names none). */
export function kindsIn(task: string): readonly string[] {
  const found = KINDS.filter(([word]) => word.test(task)).flatMap(([, extensions]) => extensions);
  return found.length > 0 ? found : ANY_KIND;
}

/** The file a window's title names ("bill.pdf - Google Chrome"), or null. */
export function fileNameIn(title: string): string | null {
  const match = /[^\\/:*?"<>|]+?\.(?:pdf|docx?|xlsx?|pptx?|jpe?g|png|webp|mp4|mkv|mp3)\b/i.exec(title);
  return match === null ? null : match[0].trim();
}

const TERMINAL_PROCESS = /^(?:powershell|pwsh|cmd|windowsterminal)$/i;
const TERMINAL_APP = /powershell|command prompt|\bcmd\b|terminal/i;
const TERMINAL_ASKED = /\b(?:powershell|command prompt|cmd|terminal|script)\b/i;
const PROGRAMS: ReadonlyArray<{ readonly name: string; readonly app: RegExp; readonly asked: RegExp }> = [
  // (naming the FORMAT is not asking for the program: "this pdf in word")
  { name: 'Word', app: /\b(?:word|winword)\b/i, asked: /\b(?:ms|microsoft)\s*word\b|\b(?:open|use|using|with)\s+(?:the\s+)?word\b/i },
  { name: 'Excel', app: /\bexcel\b/i, asked: /\b(?:ms|microsoft)\s*excel\b|\b(?:open|use|using|with)\s+(?:the\s+)?excel\b/i },
  { name: 'PowerPoint', app: /\bpowerpoint\b/i, asked: /\b(?:ms|microsoft)\s*powerpoint\b|\b(?:open|use|using|with)\s+(?:the\s+)?powerpoint\b/i },
  { name: 'Paint', app: /\bpaint\b/i, asked: /\bpaint\b/i },
];

/** Why this step is the wrong way to do a job on a file, or null when it may go ahead. */
export function wrongWay(task: string, step: { readonly do: string; readonly app?: string; readonly text?: string }, frontProcess: string): string | null {
  if (!isFileJob(task)) return null;
  const instead = 'a job on a file is done on a website in the browser (goto search words for it)';
  if (!TERMINAL_ASKED.test(task)) {
    if (step.do === 'open' && TERMINAL_APP.test(step.app ?? '')) return `NOT opened: ${instead}, not with ${step.app}`;
    if (step.do === 'type' && (TERMINAL_PROCESS.test(frontProcess) || /^\s*(?:powershell|pwsh|cmd(?:\.exe)?)\b/i.test(step.text ?? ''))) return `NOT typed: ${instead}, not with a command`;
  }
  if (step.do !== 'open') return null;
  const program = PROGRAMS.find((p) => p.app.test(step.app ?? '') && !p.asked.test(task));
  return program === undefined ? null : `NOT opened: ${instead}, not in ${program.name}, which the person did not ask for`;
}
