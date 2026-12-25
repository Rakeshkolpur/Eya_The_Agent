import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  alignTokens,
  blankNamesInSteps,
  blankProblem,
  cleanBlankValue,
  compilePattern,
  generalize,
  matchPattern,
  parseValues,
  patternProblem,
  showBlanks,
  triggerNorm,
} from '../src/main/memory/blanks';
import { MemoryService, describeSteps } from '../src/main/memory/MemoryService';
import type { MemoryEvent } from '../src/main/memory/MemoryService';
import { expandPlaceholders, PlaceholderError } from '../src/main/memory/placeholders';
import type { ToolInvoker } from '../src/main/memory/skillExecutor';
import { SkillRejected } from '../src/main/memory/SkillStore';
import type { NewStep } from '../src/main/memory/types';
import { createMemoryTools } from '../src/main/tools/impl/memoryTools';
import type { ToolArgs, ToolResult } from '../src/main/tools/types';

const step = (over: Partial<NewStep> & Pick<NewStep, 'action'>): NewStep => ({ target: '', value: '', submit: false, verifyKind: 'none', verifyText: '', ...over });

const said = (text: string) => alignTokens(text) as NonNullable<ReturnType<typeof alignTokens>>;
const match = (pattern: string, text: string) => matchPattern(compilePattern(pattern) as NonNullable<ReturnType<typeof compilePattern>>, said(text));

describe('the plain form of a wording with blanks', () => {
  it('drops politeness and keeps the blank', () => {
    expect(triggerNorm('Please search Flipkart for {item}')).toBe('search flipkart for {item}');
    expect(triggerNorm('could you search flipkart for {Item} please')).toBe('search flipkart for {item}');
    expect(triggerNorm('send {file} to {Place} folder')).toBe('send {file} to {place} folder');
  });
});

describe('which wordings may have blanks', () => {
  it('accepts a wording with enough fixed words', () => {
    expect(patternProblem('search flipkart for {item}')).toBeNull();
    expect(patternProblem('upload {file} to {place} folder')).toBeNull();
  });
  it('refuses one so loose it would run on almost anything the user says', () => {
    expect(patternProblem('go to {place}')).toMatch(/fixed words/);
    expect(patternProblem('search {item}')).toMatch(/fixed words/);
    expect(patternProblem('{anything}')).toMatch(/fixed words/);
  });
  it('refuses blanks side by side, too many blanks, and a name used twice', () => {
    expect(patternProblem('search shoplite for {a} {b}')).toMatch(/next to each other/);
    expect(patternProblem('search shoplite for {a} and {b} and {c} and {d}')).toMatch(/at most 3/);
    expect(patternProblem('search shoplite for {a} and {a}')).toMatch(/own name/);
  });
  it('is fine with a wording that has no blanks at all', () => {
    expect(patternProblem("check today's cause list")).toBeNull();
    expect(compilePattern("check today's cause list")).toBeNull();
  });
});

describe('recognising a wording with blanks', () => {
  it('takes what was said in the blank as it was typed, ignoring politeness around it', () => {
    expect(match('search flipkart for {item}', "Hey Eya, could you search Flipkart for Men's Shoes please?")?.values).toEqual({ item: "Men's Shoes" });
  });
  it('keeps a small word inside the blank but not the article before it', () => {
    expect(match('search flipkart for {item}', 'search flipkart for The Lord of the Rings')?.values).toEqual({ item: 'Lord of the Rings' });
  });
  it('needs something in the blank, and not an essay', () => {
    expect(match('search flipkart for {item}', 'search flipkart for')).toBeNull();
    expect(match('search flipkart for {item}', 'search flipkart for one two three four five six seven eight nine')).toBeNull();
    expect(match('search flipkart for {item}', 'search flipkart for one two three four five six seven eight')?.values['item']).toBe('one two three four five six seven eight');
  });
  it('does not match when a fixed word is different', () => {
    expect(match('search flipkart for {item}', 'search amazon for shoes')).toBeNull();
    expect(match('search flipkart for {item}', 'look up flipkart for shoes')).toBeNull();
  });
  it('matches a fixed word with a slip of the fingers, but says it was not exact', () => {
    const m = match('search flipkart for {item}', 'search flipkrat for shoes');
    expect(m?.values).toEqual({ item: 'shoes' });
    expect(m?.exact).toBe(false);
    expect(match('search flipkart for {item}', 'search flipkart for shoes')?.exact).toBe(true);
  });
  it('fills several blanks, with fixed words between and after them', () => {
    expect(match('upload {file} to {place} folder', 'upload budget sheet to Drive folder')?.values).toEqual({ file: 'budget sheet', place: 'Drive' });
  });
  it('never takes something that looks like a secret', () => {
    expect(match('search flipkart for {item}', 'search flipkart for my password hunter2')).toBeNull();
    expect(match('search flipkart for {item}', 'search flipkart for 4111 1111 1111 1111')).toBeNull();
  });
  it('lines up what was said with its plain form', () => {
    const a = said("Hey Eya, could you search Flipkart for Men's Shoes please?");
    expect(a.tokens.map((t) => t.plain)).toEqual(['search', 'flipkart', 'for', 'mens', 'shoes']);
  });
});

describe('words for a blank', () => {
  it('cleans them, and refuses secrets, nothing, and too much', () => {
    expect(cleanBlankValue('  blue \n shoes ')).toBe('blue shoes');
    expect(cleanBlankValue('{{today}} x')).toBe('today x');
    expect(cleanBlankValue('')).toBeNull();
    expect(cleanBlankValue('x'.repeat(121))).toBeNull();
    expect(cleanBlankValue('my otp is 123456')).toBeNull();
  });
  it('reads what a model writes: "item=shoes; city=Pune"', () => {
    expect(parseValues('item=shoes; city: Pune')).toEqual({ item: 'shoes', city: 'Pune' });
    expect(parseValues('{item}=boots')).toEqual({ item: 'boots' });
    expect(parseValues('')).toEqual({});
  });
  it('fills a blank in a step, and makes it safe inside a web address', () => {
    const ctx = { now: new Date(2026, 11, 22), blanks: { item: 'running shoes & socks' } };
    expect(expandPlaceholders('{{blank:item}}', ctx)).toBe('running shoes & socks');
    expect(expandPlaceholders('https://s.example/search?q={{blank:item:url}}', ctx)).toBe('https://s.example/search?q=running%20shoes%20%26%20socks');
    expect(() => expandPlaceholders('{{blank:city}}', ctx)).toThrow(PlaceholderError);
    expect(() => expandPlaceholders('{{blank:item}}', { now: ctx.now })).toThrow(/needs a value/);
  });
  it('shows a blank as [item]', () => {
    expect(showBlanks('type {{blank:item}} in {{blank:city:url}}')).toBe('type [item] in [city]');
  });
});

describe('finding the blanks in something that just worked', () => {
  const shop = step({ action: 'open_url', target: 'https://shoplite.example/', verifyKind: 'url_contains', verifyText: 'shoplite.example' });
  const typed = (value: string, label = 'Search for products') => step({ action: 'type_text', target: label, value, submit: true });

  it('turns the words typed into a search box into a blank, and the request into a wording', () => {
    const g = generalize('search shoplite for wireless headphones', [shop, typed('wireless headphones')]);
    expect(g?.pattern).toBe('search shoplite for {item}');
    expect(g?.blanks).toEqual([{ name: 'item', example: 'wireless headphones' }]);
    expect(g?.steps[1]?.value).toBe('{{blank:item}}');
    expect(g?.steps[0]).toEqual(shop);
  });

  it('turns the words in a search address into a blank, kept safe for an address', () => {
    const url = step({ action: 'open_url', target: 'https://shoplite.example/search?q=wireless+headphones&sort=price', verifyKind: 'url_contains', verifyText: 'shoplite.example' });
    const g = generalize('find wireless headphones on shoplite', [url]);
    expect(g?.pattern).toBe('find {item} on shoplite');
    expect(g?.steps[0]?.target).toBe('https://shoplite.example/search?q={{blank:item:url}}&sort=price');
  });

  it('uses one blank for the same words used twice, and one for each different thing', () => {
    const same = generalize('search shoplite for wireless headphones', [step({ action: 'open_url', target: 'https://shoplite.example/s?q=wireless+headphones' }), typed('wireless headphones')]);
    expect(same?.blanks).toHaveLength(1);
    const two = generalize('search shoplite for running shoes in Pune', [shop, typed('running shoes'), typed('Pune', 'City')]);
    expect(two?.pattern).toBe('search shoplite for {item} in {city}');
    expect(two?.blanks.map((b) => b.name)).toEqual(['item', 'city']);
  });

  it('keeps the names a routine already has when it is run again', () => {
    const g = generalize('search shoplite for sandals', [shop, typed('sandals', 'Find stuff')], { product: 'sandals' });
    expect(g?.pattern).toBe('search shoplite for {product}');
    expect(g?.steps[1]?.value).toBe('{{blank:product}}');
  });

  it('does nothing when too little of the request would stay fixed, or the words did not come from the request', () => {
    expect(generalize('search shoes', [shop, typed('shoes')])).toBeNull();
    expect(generalize('search for shoes', [shop, typed('shoes')])).toBeNull();
    expect(generalize('open shoplite and look around', [shop, typed('shoes')])).toBeNull();
    expect(generalize('search shoplite for shoes', [shop])).toBeNull();
  });

  it('never makes which site is opened a blank', () => {
    const g = generalize('open wireless and search shoplite for wireless', [step({ action: 'open_url', target: 'https://wireless.example/' }), typed('wireless')]);
    expect(g?.steps[0]?.target).toBe('https://wireless.example/');
  });

  it('leaves buttons and links to click as they are', () => {
    const click = step({ action: 'click_text', target: 'headphones' });
    expect(generalize('search shoplite for headphones', [shop, click])).toBeNull();
  });
});

describe('keeping a routine honest', () => {
  const typing = step({ action: 'type_text', target: 'Search', value: '{{blank:item}}' });
  const open = step({ action: 'open_url', target: 'https://shoplite.example/' });

  it('accepts matching wordings and steps', () => {
    expect(blankProblem(['search shoplite for {item}'], [open, typing])).toBeNull();
    expect(blankProblem(["check today's cause list"], [open])).toBeNull();
  });
  it('needs every wording to supply every blank, and every blank to be used', () => {
    expect(blankProblem(['search shoplite for {item}', 'look at shoplite'], [open, typing])).toMatch(/must contain \{item\}/);
    expect(blankProblem(['search shoplite for {item}'], [open])).toMatch(/not used by any step/);
    expect(blankProblem(['search shoplite for {item}'], [open, { ...typing, value: '{{blank:other}}' }])).toMatch(/must contain \{other\}/);
  });
  it('allows a blank only where nothing dangerous can change', () => {
    expect(blankProblem(['open {site} app now'], [step({ action: 'open_app', target: '{{blank:site}}' })])).toMatch(/only go in the text typed/);
    expect(blankProblem(['search shoplite for {item}'], [step({ action: 'click_text', target: '{{blank:item}}' })])).toMatch(/only go in the text typed/);
    expect(blankProblem(['search shoplite for {item}'], [step({ action: 'open_url', target: 'https://{{blank:item}}.example/' })])).toMatch(/never in which site/);
    expect(blankProblem(['search shoplite for {item}'], [step({ action: 'open_url', target: 'https://shoplite.example/{{blank:item}}' })])).toMatch(/after the "\?"/);
    expect(blankProblem(['search shoplite for {item}'], [open, { ...typing, verifyKind: 'page_contains', verifyText: '{{blank:item}}' }])).toMatch(/check cannot/);
  });
});

// ------------------------------------------------------------------------------------------------- the whole thing, with a real database

const dirs: string[] = [];
const services: MemoryService[] = [];

const ok = (data: Record<string, unknown> = {}): ToolResult => ({ ok: true, summary: 'ok', data });
const shopPage = (url = 'https://shoplite.example/'): ToolResult => ok({ currentPage: { url, title: 'ShopLite', headings: ['ShopLite'], links: [], buttons: [], inputs: [] } });

class FakeTools implements ToolInvoker {
  calls: Array<{ name: string; args: ToolArgs }> = [];
  responder: (name: string, args: ToolArgs) => ToolResult = () => shopPage();
  async invoke(name: string, args: ToolArgs): Promise<ToolResult> {
    this.calls.push({ name, args });
    return this.responder(name, args);
  }
}

function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'eya-blank-'));
  dirs.push(dir);
  const tools = new FakeTools();
  const events: MemoryEvent[] = [];
  const svc = MemoryService.open(join(dir, 'data', 'eya_memory.db'), { tools, now: () => new Date(2026, 11, 22, 9, 0), sleep: async () => undefined, notify: (e) => events.push(e) });
  services.push(svc);
  return { svc, tools, events };
}

afterEach(() => {
  for (const s of services.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Call = [name: string, args: ToolArgs, result?: ToolResult];
function task(svc: MemoryService, request: string, calls: Call[], succeeded = true): string | null {
  svc.beginTask(request);
  for (const [name, args, result] of calls) svc.observeTool(name, args, result ?? shopPage());
  return svc.finishTask(succeeded);
}

const searchTask = (words: string, label = 'Search for products'): Call[] => [
  ['web_search', { query: 'shoplite' }, ok({ answer: 'shoplite.example' })],
  ['open_website', { url: 'https://shoplite.example/' }, shopPage()],
  ['fill_on_page', { label, value: words, submit: true }, shopPage('https://shoplite.example/s?q=x')],
];

const OFFER = 'That worked. Would you like me to save it as a routine? Next time you can put anything you like in place of “wireless headphones”, and I\'ll do it myself, without asking the AI.';

describe('a routine with blanks, from the first success to a free repeat', () => {
  it('offers to save after the FIRST success, naming the words that become a blank', () => {
    const { svc, events } = rig();
    expect(task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'))).toBe(OFFER);
    expect(events).toContainEqual({ type: 'suggestion', text: OFFER });
  });

  it('does not offer after one run of an ordinary task with nothing to blank (that still takes three)', () => {
    const { svc } = rig();
    expect(task(svc, 'open the shoplite home page', [['open_website', { url: 'https://shoplite.example/' }, shopPage()], ['click_on_page', { text: 'Offers' }, shopPage()]])).toBeNull();
  });

  it('saves it with a wording that has the blank, and the steps with the blank', () => {
    const { svc } = rig();
    task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'));
    const saved = svc.acceptSuggestion();
    expect(saved.spoken).toContain('Saved as "search shoplite for item"');
    expect(saved.spoken).toContain('“wireless headphones”');
    const routine = svc.skills.detailByName('search_shoplite_for_item');
    expect(routine?.triggers).toEqual(['search shoplite for {item}']);
    expect(routine?.steps.map((s) => s.action)).toEqual(['open_url', 'type_text']);
    expect(routine?.steps[1]?.value).toBe('{{blank:item}}');
    expect(describeSteps(routine?.steps ?? [])).toContain('type "[item]" into "Search for products" and press Enter');
  });

  it('then does a different search with no AI at all: only the page tools run', async () => {
    const { svc, tools } = rig();
    task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'));
    svc.acceptSuggestion();
    tools.calls.length = 0;
    const out = await svc.tryHandle("Hey Eya, could you search ShopLite for Men's running shoes please");
    expect(out).toEqual({ kind: 'answered', spoken: 'Done.', ok: true, routine: 'search_shoplite_for_item' });
    expect(tools.calls.map((c) => c.name)).toEqual(['open_website', 'fill_on_page']);
    expect(tools.calls[1]?.args).toEqual({ label: 'Search for products', value: "Men's running shoes", submit: true });
    expect(svc.skills.getByName('search_shoplite_for_item')).toMatchObject({ useCount: 1, successCount: 1, failureCount: 0 });
  });

  it('works through a search address too', async () => {
    const { svc, tools } = rig();
    const calls: Call[] = [['open_website', { url: 'https://shoplite.example/search?q=wireless+headphones' }, shopPage('https://shoplite.example/search?q=wireless+headphones')]];
    expect(task(svc, 'find wireless headphones on shoplite', calls)).toBe(OFFER);
    svc.acceptSuggestion();
    tools.calls.length = 0;
    expect((await svc.tryHandle('find blue shoes & socks on shoplite'))?.kind).toBe('answered');
    expect(tools.calls[0]).toEqual({ name: 'open_website', args: { url: 'https://shoplite.example/search?q=blue%20shoes%20%26%20socks' } });
  });

  it('does not run without the blank, and does not count that against the routine', async () => {
    const { svc, tools } = rig();
    task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'));
    svc.acceptSuggestion();
    tools.calls.length = 0;
    expect(await svc.tryHandle('search shoplite for')).toBeNull();
    const skill = svc.skills.getByName('search_shoplite_for_item');
    const out = await svc.runSkill(skill as NonNullable<typeof skill>);
    expect(out).toMatchObject({ kind: 'answered', ok: false });
    expect((out as { spoken: string }).spoken).toBe('That routine needs the item. Say it like “search shoplite for something”.');
    expect(tools.calls).toEqual([]);
    expect(svc.skills.getByName('search_shoplite_for_item')).toMatchObject({ useCount: 0, failureCount: 0 });
  });

  it('does not run on words that look like a secret', async () => {
    const { svc, tools } = rig();
    task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'));
    svc.acceptSuggestion();
    tools.calls.length = 0;
    expect(await svc.tryHandle('search shoplite for my otp 123456')).toBeNull();
    expect(tools.calls).toEqual([]);
  });

  it('is turned down for good by one "no"', () => {
    const { svc } = rig();
    task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'));
    expect(svc.declineSuggestion().ok).toBe(true);
    expect(task(svc, 'search shoplite for sandals', searchTask('sandals'))).toBeNull();
    expect(task(svc, 'search shoplite for socks', searchTask('socks'))).toBeNull();
  });

  it('does not offer again once it is saved, whatever is searched', () => {
    const { svc } = rig();
    task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'));
    svc.acceptSuggestion();
    expect(task(svc, 'search shoplite for kettles', searchTask('kettles'))).toBeNull();
  });

  it('"save this as a routine" saves the version with the blank', async () => {
    const { svc } = rig();
    task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'));
    const out = await svc.tryHandle('save this as a routine');
    expect(out).toMatchObject({ kind: 'answered', ok: true });
    expect(svc.skills.listDetails()[0]?.triggers).toEqual(['search shoplite for {item}']);
  });

  it('a wording that names the same words exactly still runs the plain routine first', async () => {
    const { svc, tools } = rig();
    task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'));
    svc.acceptSuggestion();
    svc.skills.create({
      name: 'my_shoes',
      triggers: ['search shoplite for shoes'],
      steps: [step({ action: 'open_url', target: 'https://shoplite.example/shoes', verifyKind: 'url_contains', verifyText: 'shoplite.example' })],
    });
    tools.calls.length = 0;
    expect(svc.match('search shoplite for shoes')?.via).toBe('exact');
    await svc.tryHandle('search shoplite for shoes');
    expect(tools.calls[0]?.args).toEqual({ url: 'https://shoplite.example/shoes' });
    expect(svc.match('search shoplite for boots')?.via).toBe('pattern');
  });

  it('does not guess between two routines that fit equally well', () => {
    const { svc } = rig();
    const typing = (n: string) => [step({ action: 'open_url', target: 'https://shoplite.example/' }), step({ action: 'type_text', target: 'Search', value: `{{blank:${n}}}` })];
    svc.skills.create({ name: 'one', triggers: ['search shoplite for {item}'], steps: typing('item') });
    svc.skills.create({ name: 'two', triggers: ['search shoplite for {thing}'], steps: typing('thing') });
    expect(svc.match('search shoplite for shoes')).toBeNull();
  });

  it('prefers the wording with more fixed words', () => {
    const { svc } = rig();
    const typing = (n: string) => [step({ action: 'open_url', target: 'https://shoplite.example/' }), step({ action: 'type_text', target: 'Search', value: `{{blank:${n}}}` })];
    svc.skills.create({ name: 'general', triggers: ['search shoplite for {item}'], steps: typing('item') });
    svc.skills.create({ name: 'cheap', triggers: ['search shoplite for cheap {thing}'], steps: typing('thing') });
    expect(svc.match('search shoplite for cheap shoes')?.skill.name).toBe('cheap');
    expect(svc.match('search shoplite for shoes')?.skill.name).toBe('general');
  });

  it('only suggests (never runs alone) when a fixed word was a slip of the fingers', async () => {
    const { svc, tools } = rig();
    task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'));
    svc.acceptSuggestion();
    tools.calls.length = 0;
    expect(svc.match('search shoplyte for shoes')).toBeNull(); // a different word, not a slip
    const slip = svc.match('search shoplitte for shoes');
    expect(slip).toMatchObject({ via: 'pattern', strong: false, values: { item: 'shoes' } });
    expect(await svc.tryHandle('search shoplitte for shoes')).toBeNull();
    expect(svc.possibleRoutineHint('search shoplitte for shoes')).toContain('item=shoes');
  });
});

describe('when a routine with blanks stops halfway', () => {
  async function savedAndBroken() {
    const { svc, tools } = rig();
    task(svc, 'search shoplite for wireless headphones', searchTask('wireless headphones'));
    svc.acceptSuggestion();
    tools.responder = (name) => (name === 'fill_on_page' ? { ok: false, summary: 'not found', error: 'No field matching "Search for products"' } : shopPage());
    const out = await svc.tryHandle('search shoplite for sandals');
    return { svc, tools, out };
  }

  it('hands over with the words said, and records the failure honestly', async () => {
    const { svc, out } = await savedAndBroken();
    expect(out).toMatchObject({ kind: 'handoff', values: { item: 'sandals' }, routine: 'search_shoplite_for_item' });
    expect(svc.skills.getByName('search_shoplite_for_item')).toMatchObject({ failureCount: 1 });
  });

  it('offers to update it with how the agent finished, KEEPING the blank', async () => {
    const { svc, out } = await savedAndBroken();
    const hand = out as Extract<typeof out, { kind: 'handoff' }>;
    svc.beginTask('search shoplite for sandals', { replacing: hand.replacing as NonNullable<typeof hand.replacing>, prefix: hand.prefix ?? [], ...(hand.values !== undefined ? { values: hand.values } : {}) });
    svc.observeTool('fill_on_page', { label: 'Find products', value: 'sandals', submit: true }, shopPage());
    const offer = svc.finishTask(true);
    expect(offer).toContain('update the routine');
    expect(svc.acceptSuggestion().spoken).toContain('updated');
    const routine = svc.skills.detailByName('search_shoplite_for_item');
    expect(routine?.triggers).toEqual(['search shoplite for {item}']);
    expect(routine?.steps.map((s) => [s.action, s.target, s.value])).toEqual([
      ['open_url', 'https://shoplite.example/', ''],
      ['type_text', 'Find products', '{{blank:item}}'],
    ]);
  });

  it('then the next search with other words uses the repaired steps', async () => {
    const { svc, tools, out } = await savedAndBroken();
    const hand = out as Extract<typeof out, { kind: 'handoff' }>;
    svc.beginTask('search shoplite for sandals', { replacing: hand.replacing as NonNullable<typeof hand.replacing>, prefix: hand.prefix ?? [], ...(hand.values !== undefined ? { values: hand.values } : {}) });
    svc.observeTool('fill_on_page', { label: 'Find products', value: 'sandals', submit: true }, shopPage());
    svc.finishTask(true);
    svc.acceptSuggestion();
    tools.responder = () => shopPage();
    tools.calls.length = 0;
    await svc.tryHandle('search shoplite for umbrellas');
    expect(tools.calls[1]?.args).toEqual({ label: 'Find products', value: 'umbrellas', submit: true });
  });

  it('makes no offer when the agent finished a way that no longer uses the blank (it would break the routine)', async () => {
    const { svc, out } = await savedAndBroken();
    const hand = out as Extract<typeof out, { kind: 'handoff' }>;
    svc.beginTask('search shoplite for sandals', { replacing: hand.replacing as NonNullable<typeof hand.replacing>, prefix: [], ...(hand.values !== undefined ? { values: hand.values } : {}) });
    svc.observeTool('click_on_page', { text: 'Sandals' }, shopPage());
    expect(svc.finishTask(true)).toBeNull();
  });
});

describe('what a routine with blanks will not accept', () => {
  const typing = [step({ action: 'open_url', target: 'https://shoplite.example/' }), step({ action: 'type_text', target: 'Search', value: '{{blank:item}}' })];

  it('refuses mismatched wordings and steps when saved', () => {
    const { svc } = rig();
    expect(() => svc.skills.create({ name: 'a', triggers: ['search shoplite for shoes'], steps: typing })).toThrow(SkillRejected);
    expect(() => svc.skills.create({ name: 'b', triggers: ['search shoplite for {item}'], steps: [typing[0] as NewStep] })).toThrow(/not used by any step/);
    expect(() => svc.skills.create({ name: 'c', triggers: ['go to {item}'], steps: typing })).toThrow(/fixed words/);
  });

  it('refuses changes that would leave a hole in it', () => {
    const { svc } = rig();
    const made = svc.skills.create({ name: 'search', triggers: ['search shoplite for {item}'], steps: typing });
    expect(() => svc.skills.addTrigger(made.id, 'look at shoplite')).toThrow(/must contain \{item\}/);
    expect(() => svc.skills.replaceSteps(made.id, [typing[0] as NewStep])).toThrow(/not used by any step/);
    svc.skills.addTrigger(made.id, 'look up {item} on shoplite');
    expect(svc.skills.triggersOf(made.id)).toEqual(['search shoplite for {item}', 'look up {item} on shoplite']);
  });

  it('does not let a wording with a blank take the place of a plain one', () => {
    const { svc } = rig();
    svc.skills.create({ name: 'plain', triggers: ['search shoplite for item'], steps: [typing[0] as NewStep] });
    svc.skills.create({ name: 'blank', triggers: ['search shoplite for {item}'], steps: typing });
    expect(svc.match('search shoplite for item')?.skill.name).toBe('plain');
    expect(svc.match('search shoplite for boots')?.skill.name).toBe('blank');
  });
});

describe('what the model sees and can do', () => {
  const typing = [step({ action: 'open_url', target: 'https://shoplite.example/', verifyKind: 'url_contains', verifyText: 'shoplite.example' }), step({ action: 'type_text', target: 'Search', value: '{{blank:item}}' })];

  it('is told which part of the phrase is the blank', () => {
    const { svc } = rig();
    svc.skills.create({ name: 'search', triggers: ['search shoplite for {item}'], steps: typing });
    const block = svc.promptBlock('anything');
    expect(block).toContain('"search shoplite for {item}"');
    expect(block).toContain('item=shoes');
  });

  it('run_routine takes the user\'s own words, or the name with values', async () => {
    const { svc, tools } = rig();
    svc.skills.create({ name: 'search', triggers: ['search shoplite for {item}'], steps: typing });
    const run = createMemoryTools(svc).find((t) => t.schema.name === 'run_routine');
    expect(run?.schema.args['values']).toBeDefined();

    const byWords = await run?.execute({ routine: 'search shoplite for kettles' });
    expect(byWords).toMatchObject({ ok: true, summary: 'routine done' });
    expect(tools.calls[1]?.args).toMatchObject({ value: 'kettles' });

    tools.calls.length = 0;
    const byName = await run?.execute({ routine: 'search', values: 'item=toasters' });
    expect(byName?.ok).toBe(true);
    expect(tools.calls[1]?.args).toMatchObject({ value: 'toasters' });

    tools.calls.length = 0;
    const missing = await run?.execute({ routine: 'search' });
    expect(missing).toMatchObject({ ok: false });
    expect(missing?.error).toContain('needs the item');
    expect(tools.calls).toEqual([]);
  });

  it('lists the routine with its blank shown as [item]', async () => {
    const { svc } = rig();
    svc.skills.create({ name: 'search', triggers: ['search shoplite for {item}'], steps: typing });
    const list = await createMemoryTools(svc).find((t) => t.schema.name === 'list_routines')?.execute({});
    expect(JSON.stringify(list?.data)).toContain('type \\"[item]\\" into \\"Search\\"');
    expect(blankNamesInSteps(typing)).toEqual(['item']);
  });
});
