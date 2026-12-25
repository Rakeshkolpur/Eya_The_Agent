/**
 * Routines with blanks, with the REAL extension in a REAL Chrome, Eya's real browser tools, the real AgentEngine and a real SQLite file,
 * against the fixture shop page (a search box):
 *
 *   the model does "search shopsite for wireless headphones" ONCE (scripted; the browser is real) → Eya offers to save it, naming the
 *   words that become a blank → "yes" → a different search ("…for running shoes", politely, with capitals) is done by the routine
 *   with NO model call: the new words are really typed into the real page → same through a search address, with the words made safe
 *   for an address → it survives a restart → when the page changes under it the model finishes the job and the update keeps the blank.
 *
 * Opt-in: EYA_LIVE_BROWSER=1 npx vitest run tests/live/routineBlanks.live.test.ts
 * Not covered: a real shopping site, Edge, a real model (scripted, so the run repeats exactly).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentEngine } from '../../src/main/agent/AgentEngine';
import { IntentRouter } from '../../src/main/agent/IntentRouter';
import { ResponseComposer } from '../../src/main/agent/ResponseComposer';
import { ChromeBridge } from '../../src/main/chrome/ChromeBridge';
import type { SecretStore } from '../../src/main/chrome/ChromeBridge';
import { BrowserWorldTracker } from '../../src/main/chrome/browserWorld';
import { BrowserSessionManager } from '../../src/main/browser/BrowserSessionManager';
import type { BrowserLauncher } from '../../src/main/browser/BrowserSessionManager';
import type { BrowserAutomationService } from '../../src/main/browser/BrowserAutomationService';
import type { BrowserName } from '../../src/main/chrome/protocol';
import { ConversationContext } from '../../src/main/context/ConversationContext';
import { MemoryService } from '../../src/main/memory/MemoryService';
import type { AIChatMessage, AICompletion, AIProvider, AIToolCall } from '../../src/main/providers/ai/AIProvider';
import type { TTSProvider } from '../../src/main/providers/tts/TTSProvider';
import { LoopGuard } from '../../src/main/browser/loopGuard';
import { createBrowserTools } from '../../src/main/tools/impl/browserTools';
import { createMemoryTools } from '../../src/main/tools/impl/memoryTools';
import { ToolRegistry } from '../../src/main/tools/ToolRegistry';
import { startTestSite } from '../fixtures/chrome-test-site/server.mjs';
import { findBrowserExe, prepareExtensionCopy, sleep, startTestBrowser, userEval, userNavigate, waitFor } from './liveSupport';
import type { TestBrowser } from './liveSupport';

const live = process.env['EYA_LIVE_BROWSER'] === '1';
const BRIDGE_PORT = 47880;
const DEBUG_PORT = 9380;

class MemorySecrets implements SecretStore {
  hashes = new Map<BrowserName, string>();
  loadHash(b: BrowserName) {
    return this.hashes.get(b) ?? null;
  }
  saveHash(b: BrowserName, h: string) {
    this.hashes.set(b, h);
  }
  clear(b?: BrowserName) {
    if (b === undefined) this.hashes.clear();
    else this.hashes.delete(b);
  }
}

const forbiddenIsolatedBrowser = new Proxy(
  {},
  { get: (_t, prop) => (prop === 'close' ? async () => undefined : () => Promise.reject(new Error(`Eya's separate browser window must not be used (${String(prop)})`))) },
) as BrowserAutomationService;

const call = (name: string, args: Record<string, unknown> = {}): AIToolCall => ({ id: `id_${name}_${Math.random().toString(36).slice(2, 6)}`, name, args });
const step = (toolCalls: AIToolCall[], text = ''): AICompletion => ({ text, toolCalls });
const say = (text: string): AICompletion => ({ text, toolCalls: [] });

class ScriptedAI implements AIProvider {
  readonly name = 'scripted';
  readonly seen: AIChatMessage[][] = [];
  constructor(public script: Array<AICompletion | Error> = []) {}
  isReady(): boolean {
    return true;
  }
  async complete(messages: readonly AIChatMessage[]): Promise<AICompletion> {
    this.seen.push([...messages]);
    const next = this.script.shift();
    if (next === undefined) throw new Error('the model was called but the script is exhausted');
    if (next instanceof Error) throw next;
    return next;
  }
}

class FakeTTS implements TTSProvider {
  readonly name = 'fake';
  init = async (): Promise<void> => undefined;
  speak = async (): Promise<void> => undefined;
  stop = (): void => undefined;
  isReady = (): boolean => true;
  dispose = async (): Promise<void> => undefined;
}

const LABEL = 'Search for products, brands and more';

describe.skipIf(!live || findBrowserExe('chrome') === undefined)('routines with blanks: real extension, real Chrome, real browser tools, real SQLite', () => {
  let site: { server: Server; port: number };
  let bridge: ChromeBridge;
  let world: BrowserWorldTracker;
  let browser: TestBrowser;
  let ext: { dir: string; cleanup: () => void };
  let manager: BrowserSessionManager;
  let registry: ToolRegistry;
  let work = '';
  let dbPath = '';
  let svc: MemoryService;
  let engine: AgentEngine;
  let ai: ScriptedAI;
  const nowMs = Date.now();
  let guardMs = Date.now();

  const shop = () => `http://localhost:${site.port}/searchbox.html`;
  const inPage = (expression: string) => userEval(DEBUG_PORT, 'localhost', expression);
  const searched = () => inPage(`document.getElementById('out') ? document.getElementById('out').textContent : null`);
  const toBlank = async () => {
    await userNavigate(DEBUG_PORT, `http://localhost:${site.port}/noop.html`, 'localhost');
    await sleep(400);
  };
  const ask = (text: string) => {
    guardMs += 3 * 60_000; // (the loop guard allows a person's pace, not a script's)
    return engine.handle({ requestId: `r-${Math.random().toString(36).slice(2, 6)}`, text, source: 'text' }, () => undefined);
  };
  const startMemory = (): MemoryService => MemoryService.open(dbPath, { tools: registry, now: () => new Date(nowMs) });
  const makeEngine = (): AgentEngine => {
    ai = new ScriptedAI();
    return new AgentEngine({ router: new IntentRouter(), tools: registry, composer: new ResponseComposer(), tts: new FakeTTS(), context: new ConversationContext(), ai, memory: svc, now: () => new Date(nowMs) });
  };

  beforeAll(async () => {
    site = await startTestSite(0);
    ext = prepareExtensionCopy(BRIDGE_PORT);
    work = mkdtempSync(join(tmpdir(), 'eya-blanks-live-'));
    dbPath = join(work, 'data', 'eya_memory.db');

    bridge = new ChromeBridge({ secrets: new MemorySecrets(), port: BRIDGE_PORT });
    if (!(await bridge.start())) throw new Error(`port ${BRIDGE_PORT} is busy`);
    world = new BrowserWorldTracker();
    world.attach(bridge);
    bridge.openPairingWindow();
    browser = await startTestBrowser({ kind: 'chrome', extensionDir: ext.dir, debugPort: DEBUG_PORT });
    await waitFor(() => bridge.isConnected('chrome'), 45_000, 'the extension to connect and pair');

    const launcher: BrowserLauncher = { installed: async () => ['chrome'], running: async () => ['chrome'], launch: async () => false };
    manager = new BrowserSessionManager({ bridge, world, isolated: forbiddenIsolatedBrowser, launcher, mode: 'user_browser' });
    registry = new ToolRegistry();
    for (const tool of createBrowserTools(manager, new LoopGuard(() => guardMs), { tabs: manager, session: manager })) registry.register(tool);
    svc = startMemory();
    for (const tool of createMemoryTools(svc)) registry.register(tool);
    engine = makeEngine();
  }, 120_000);

  afterAll(async () => {
    svc?.close();
    browser?.kill();
    await bridge?.stop();
    site?.server.close();
    await sleep(1500);
    for (const cleanup of [() => browser?.cleanup(), () => ext?.cleanup(), () => (work !== '' ? rmSync(work, { recursive: true, force: true }) : undefined)]) {
      try {
        cleanup();
      } catch {
        // Windows may still hold a file for a moment; a leftover temp folder is not a test failure.
      }
    }
  }, 30_000);

  it('the model does a search ONCE; Eya offers to save it and names the words that become a blank', async () => {
    ai.script.push(
      step([call('open_website', { url: shop() })]),
      step([call('fill_on_page', { label: LABEL, value: 'wireless headphones', submit: true })]),
      say('Searched for wireless headphones.'),
    );
    const r = await ask('search shopsite for wireless headphones');
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(await searched()).toBe('Searched: wireless headphones');
    expect(r.spoken).toBe(
      "Searched for wireless headphones. That worked. Would you like me to save it as a routine? Next time you can put anything you like in place of “wireless headphones”, and I'll do it myself, without asking the AI.",
    );
  }, 120_000);

  it('"yes" saves it with the blank in the wording and in the typed step', async () => {
    const r = await ask('yes please');
    expect(r.spoken).toContain('Saved as "search shopsite for item"');
    const routine = svc.skills.listDetails()[0];
    expect(routine?.triggers).toEqual(['search shopsite for {item}']);
    expect(routine?.steps.map((s) => [s.action, s.target, s.value])).toEqual([
      ['open_url', shop(), ''],
      ['type_text', LABEL, '{{blank:item}}'],
    ]);
  }, 60_000);

  it('a DIFFERENT search is now done by the routine alone: the new words are really typed into the real page, and no model is called', async () => {
    await toBlank();
    const calls = ai.seen.length;
    const t0 = Date.now();
    const r = await ask('search shopsite for running shoes');
    const ms = Date.now() - t0;
    expect(ai.seen.length).toBe(calls);
    expect(r).toMatchObject({ ok: true, spoken: 'Done.' });
    expect(await searched()).toBe('Searched: running shoes');
    expect(svc.skills.listDetails()[0]).toMatchObject({ useCount: 1, successCount: 1, failureCount: 0 });
    console.info(`[live] a search with new words ran in the real browser in ${ms} ms with no model call`);
  }, 120_000);

  it('politeness and capitals around it do not matter, and the words keep their capitals and apostrophes', async () => {
    await toBlank();
    const calls = ai.seen.length;
    const r = await ask("Hey Eya, could you search ShopSite for Men's Sandals please?");
    expect(ai.seen.length).toBe(calls);
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, spoken: 'Done.' });
    expect(await searched()).toBe("Searched: Men's Sandals");
  }, 120_000);

  it('without any words for the blank it does nothing and the request goes to the model as before', async () => {
    await toBlank();
    ai.script.push(say('What should I search for?'));
    const calls = ai.seen.length;
    const r = await ask('search shopsite for');
    expect(ai.seen.length).toBe(calls + 1);
    expect(r.spoken).toBe('What should I search for?');
    expect(await searched()).toBeNull(); // the page was not even opened
  }, 60_000);

  it('words that look like a secret are never typed', async () => {
    await toBlank();
    ai.script.push(say('Which words should I search for?'));
    const calls = ai.seen.length;
    await ask('search shopsite for my otp 482913');
    expect(ai.seen.length).toBe(calls + 1);
    expect(await searched()).toBeNull();
  }, 60_000);

  it('a search address with the blank in it: the words are made safe for an address', async () => {
    const address = `http://localhost:${site.port}/searchbox.html?q=wireless+headphones`;
    ai.script.push(step([call('open_website', { url: address })]), say('Opened the results.'));
    const first = await ask('find wireless headphones on shopsite');
    expect(first.spoken).toContain('Would you like me to save it as a routine?');
    expect((await ask('yes')).spoken).toContain('Saved as');
    expect(svc.skills.listDetails().map((r) => r.triggers[0])).toContain('find {item} on shopsite');

    await toBlank();
    const calls = ai.seen.length;
    const r = await ask('find blue shoes & socks on shopsite');
    expect(ai.seen.length).toBe(calls);
    expect(r).toMatchObject({ ok: true, spoken: 'Done.' });
    expect(await inPage('location.search')).toBe('?q=blue%20shoes%20%26%20socks');
  }, 180_000);

  it('survives a restart: close the database, open the same file, and the blank still fills', async () => {
    svc.close();
    svc = startMemory();
    engine = makeEngine();
    expect(svc.skills.count()).toBe(2);
    await toBlank();
    const r = await ask('search shopsite for umbrellas');
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, spoken: 'Done.' });
    expect(await searched()).toBe('Searched: umbrellas');
    expect(ai.seen.length).toBe(0);
  }, 120_000);

  it('when the page changes under it, the model finishes the job with the SAME words, and the update keeps the blank', async () => {
    const id = svc.skills.listDetails().find((r) => r.triggers[0] === 'search shopsite for {item}')?.id ?? 0;
    // The site "renamed" its search box: the saved step now looks for a field that is not there.
    svc.skills.replaceSteps(
      id,
      svc.skills.stepsOf(id).map((s) => (s.action === 'type_text' ? { ...s, target: 'Find anything in the shop' } : s)),
    );
    await toBlank();
    ai.script.push(step([call('fill_on_page', { label: LABEL, value: 'kettles', submit: true })]), say('Searched for kettles.'));
    const r = await ask('search shopsite for kettles');
    expect(ai.seen[0]?.[0]?.content).toContain('stopped at step 2 of 2 (1 done)');
    expect(await searched()).toBe('Searched: kettles');
    expect(r.spoken).toContain('update the routine');
    expect((await ask('yes')).spoken).toContain('updated');

    const fixed = svc.skills.detail(id);
    expect(fixed?.triggers).toEqual(['search shopsite for {item}']);
    expect(fixed?.steps.map((s) => [s.action, s.target, s.value])).toEqual([
      ['open_url', shop(), ''],
      ['type_text', LABEL, '{{blank:item}}'],
    ]);

    await toBlank();
    const calls = ai.seen.length;
    expect((await ask('search shopsite for toasters')).spoken).toBe('Done.');
    expect(ai.seen.length).toBe(calls);
    expect(await searched()).toBe('Searched: toasters');
  }, 240_000);
});
