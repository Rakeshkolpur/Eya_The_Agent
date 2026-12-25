import { describe, expect, it } from 'vitest';
import { ComputerAgent } from '../src/main/agent/computer/computerAgent';
import type { ComputerDeps, ScreenShot } from '../src/main/agent/computer/computerAgent';
import { fileNameIn, isFileJob, kindsIn, needsFiles, wrongWay } from '../src/main/agent/computer/fileJobs';
import type { AIChatMessage, AICompletion } from '../src/main/providers/ai/AIProvider';

const steps = (list: unknown[]): AICompletion => ({ text: '', toolCalls: [{ id: 'c', name: 'computer', args: { say: 'Working', steps: list } }] });
const words = (text: string): AICompletion => ({ text, toolCalls: [] });

/** An agent looking at an open PDF, whose AI answers from a script. */
function make(script: AICompletion[], front = { process: 'chrome', title: 'Ikigai.pdf - Google Chrome' }, over: Partial<ComputerDeps> = {}) {
  const asked: (readonly AIChatMessage[])[] = [];
  const ran: { name: string; args: Record<string, unknown> }[] = [];
  const looked: { task: string; title: string }[] = [];
  let looks = 0;
  const agent = new ComputerAgent({
    ask: async (messages) => {
      asked.push(messages);
      return script.shift() ?? words('done');
    },
    look: async (): Promise<ScreenShot> => ({ image: { mime: 'image/jpeg', base64: `shot${(looks += 1)}` }, box: { left: 0, top: 0, width: 2000, height: 1000 } }),
    elements: async () => ({ ...front, box: { left: 0, top: 0, right: 2000, bottom: 1000 }, items: [] }) as never,
    invoke: async (name, args) => {
      ran.push({ name, args });
      return { ok: true, summary: 'done' };
    },
    files: async (task, title) => {
      looked.push({ task, title });
      return ['C:\\Users\\a\\Downloads\\Ikigai.pdf (840 KB)'];
    },
    sleep: async () => undefined,
    ...over,
  });
  const run = (text: string) => agent.run({ text, report: () => undefined });
  const userText = (turn: number): string => asked[turn]?.find((m) => m.role === 'user')?.content ?? '';
  return { asked, ran, looked, run, userText };
}

describe('what counts as a job on a file', () => {
  it('takes conversions and size changes, in the words people use', () => {
    for (const task of ['i want this pdf in word', 'convert this to pdf', 'make this pdf 10kb', 'compress this file', 'I want separate PDF, this 52 page.', 'resize this photo to 50 kb', 'i need it in 100kb make it', 'these photos into pdf', 'remove the background from this picture']) {
      expect(isFileJob(task), task).toBe(true);
    }
  });

  it('leaves other requests alone', () => {
    for (const task of ['open word', 'write a letter in word', 'open this pdf', 'what is in this document', 'search high court', 'join the meeting', 'open powershell']) {
      expect(isFileJob(task), task).toBe(false);
    }
  });

  it('knows which kind of file is meant, and finds the name in a window title', () => {
    expect(kindsIn('make this pdf 10kb')).toEqual(['pdf']);
    expect(kindsIn('compress it')).toContain('pdf');
    expect(fileNameIn('Ikigai - 52.pdf - Google Chrome')).toBe('Ikigai - 52.pdf');
    expect(fileNameIn('Google - Google Chrome')).toBeNull();
    expect(needsFiles('upload my resume')).toBe(true);
    expect(needsFiles('open chrome')).toBe(false);
  });
});

describe('the wrong ways of doing a job on a file', () => {
  it('does not use PowerShell or an office program unless the person asks for it', () => {
    expect(wrongWay('make this pdf 10kb', { do: 'open', app: 'Windows PowerShell' }, 'chrome')).toContain('NOT opened');
    expect(wrongWay('make this pdf 10kb', { do: 'type', text: 'powershell -c x' }, 'explorer')).toContain('NOT typed');
    expect(wrongWay('make this pdf 10kb', { do: 'type', text: 'Get-Item a.pdf' }, 'powershell')).toContain('NOT typed');
    expect(wrongWay('i want this pdf in word', { do: 'open', app: 'Microsoft Word' }, 'chrome')).toContain('which the person did not ask for');
    expect(wrongWay('open this pdf in ms word and convert it', { do: 'open', app: 'Word' }, 'chrome')).toBeNull();
    expect(wrongWay('compress this photo using paint', { do: 'open', app: 'Paint' }, 'chrome')).toBeNull();
    expect(wrongWay('make this pdf 10kb', { do: 'open', app: 'Google Chrome' }, 'explorer')).toBeNull();
    expect(wrongWay('make this pdf 10kb', { do: 'type', text: 'compress pdf to 10kb' }, 'chrome')).toBeNull();
    expect(wrongWay('open word', { do: 'open', app: 'Word' }, 'explorer')).toBeNull();
  });

  it('refuses the step and tells the AI why, so it goes to the browser', async () => {
    const t = make([steps([{ do: 'open', app: 'Word' }]), steps([{ do: 'goto', text: 'pdf to word converter' }]), words('Saved in Downloads.')]);
    await t.run('i want this pdf in word');
    expect(t.ran.filter((r) => r.name === 'open_application')).toEqual([]);
    expect(t.userText(1)).toContain('NOT opened: a job on a file is done on a website in the browser');
    expect(t.ran.filter((r) => r.name === 'desktop_keys').map((r) => r.args)).toContainEqual({ text: 'pdf to word converter' });
  });
});

describe('what the AI is given for a file job', () => {
  it('says to use a website, and gives the whole path of the file, looked up once', async () => {
    const t = make([steps([{ do: 'goto', text: 'compress pdf to 10kb' }]), words('Done.')]);
    await t.run('make this pdf 10kb');
    expect(t.asked[0]?.[0]?.content).toContain('done on a website in the browser');
    expect(t.userText(0)).toContain('C:\\Users\\a\\Downloads\\Ikigai.pdf (840 KB)');
    expect(t.userText(1)).toContain('C:\\Users\\a\\Downloads\\Ikigai.pdf (840 KB)');
    expect(t.looked).toEqual([{ task: 'make this pdf 10kb', title: 'Ikigai.pdf - Google Chrome' }]);
  });

  it('sends no file names for anything else', async () => {
    const t = make([words('Chrome is open.')]);
    await t.run('is chrome open');
    expect(t.looked).toEqual([]);
    expect(t.userText(0)).not.toContain('Files on this PC');
  });
});
