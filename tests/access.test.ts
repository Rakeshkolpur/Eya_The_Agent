import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }));

import { describeAIFailure } from '../src/main/agent/AgentEngine';
import { LocalCommands } from '../src/main/local/LocalCommands';
import { AccessStore, TOOL_AREAS } from '../src/main/privacy/accessStore';
import { ToolRegistry } from '../src/main/tools/ToolRegistry';
import { OllamaAIProvider, pickLocalModel } from '../src/main/providers/ai/OllamaAIProvider';
import { ALL_ALLOWED, parseAccessState, parseAllow } from '../src/shared/access';

function memoryIo(initial: string | null = null): { read: () => string | null; write: (path: string, text: string) => void; saved: () => string | null } {
  let text = initial;
  return { read: () => text, write: (_path, next) => void (text = next), saved: () => text };
}

const fakeTool = (name: string, ran: string[]) => ({
  schema: { name, description: name, args: {} },
  execute: async () => {
    ran.push(name);
    return { ok: true, summary: 'done' };
  },
});

describe('permissions', () => {
  it('every tool Eya has is listed under a permission', () => {
    const dir = join(__dirname, '..', 'src', 'main', 'tools', 'impl');
    const names = readdirSync(dir).flatMap((file) => [...readFileSync(join(dir, file), 'utf8').matchAll(/\bname: '([a-z]+(?:_[a-z]+)+|remember)',/g)].map((m) => m[1] as string));
    expect(names.length).toBeGreaterThan(100);
    expect([...new Set(names)].filter((n) => !(n in TOOL_AREAS))).toEqual([]);
  });

  it('allows nothing until the person has answered', async () => {
    const store = new AccessStore('access.json', memoryIo());
    store.load();
    expect(store.get().decided).toBe(false);
    for (const tool of ['open_website', 'open_application', 'find_file', 'describe_screen']) expect(store.blockFor(tool)?.reason).toContain('first-start question');
    expect(store.blockFor('remember')).toBeNull();
  });

  it('refuses and hides only what was turned off, and follows a change at once', async () => {
    const ran: string[] = [];
    const tools = new ToolRegistry();
    for (const name of ['open_website', 'find_file']) tools.register(fakeTool(name, ran));
    const store = new AccessStore('access.json', memoryIo());
    store.load();
    tools.setGuard({ blocked: (name) => store.blockFor(name) });

    store.set({ ...ALL_ALLOWED, files: false });
    expect((await tools.invoke('find_file', {})).error).toContain('Settings → Permissions');
    expect((await tools.invoke('open_website', {})).ok).toBe(true);
    expect(tools.toAISchema().map((t) => t.name)).toEqual(['open_website']);
    expect(store.summary()).toContain('Your files');

    store.set(ALL_ALLOWED);
    expect((await tools.invoke('find_file', {})).ok).toBe(true);
    expect(store.summary()).toBe('');
    expect(ran).toEqual(['open_website', 'find_file']);
  });

  it('refuses a tool nobody listed unless everything is allowed', () => {
    const store = new AccessStore('access.json', memoryIo());
    store.set({ ...ALL_ALLOWED, control: false });
    expect(store.blockFor('something_new')).not.toBeNull();
    store.set(ALL_ALLOWED);
    expect(store.blockFor('something_new')).toBeNull();
  });

  it('keeps the answer, and asks again when the file cannot be read', () => {
    const io = memoryIo();
    new AccessStore('access.json', io).set({ ...ALL_ALLOWED, mic: false });
    const again = new AccessStore('access.json', io);
    expect(again.load()).toEqual({ decided: true, allow: { ...ALL_ALLOWED, mic: false } });
    expect(new AccessStore('access.json', memoryIo('{broken')).load().decided).toBe(false);
  });

  it('counts only a plain yes as yes', () => {
    expect(parseAllow({ mic: 'true', screen: 1, control: true })).toEqual({ mic: false, screen: false, control: true, files: false, web: false });
    expect(parseAccessState({ allow: ALL_ALLOWED }).decided).toBe(false);
  });

  it('the testing switch allows everything and saves nothing', () => {
    const io = memoryIo();
    const store = new AccessStore('access.json', io, true);
    expect(store.load().decided).toBe(true);
    store.set({ ...ALL_ALLOWED, web: false });
    expect(io.saved()).toBeNull();
  });
});

describe('using whatever model the person has in Ollama', () => {
  const list = [
    { name: 'nomic-embed-text:latest', size: 300, capabilities: ['embedding'] },
    { name: 'gpt-oss:120b-cloud', size: 1, capabilities: ['completion', 'tools'] },
    { name: 'gemma3:4b', size: 4_000, capabilities: ['completion'] },
    { name: 'qwen3:8b', size: 8_000, capabilities: ['completion', 'tools'] },
    { name: 'qwen3:2b', size: 2_000, capabilities: ['completion', 'tools'] },
  ];

  it('picks a model on this PC that can talk, with tools if possible, the smallest of those', () => {
    expect(pickLocalModel(list)).toBe('qwen3:2b');
    expect(pickLocalModel([...list, { name: 'llama3.2:1b', size: 9_000, capabilities: ['completion'] }])).toBe('llama3.2:1b');
    expect(pickLocalModel(list.slice(0, 2))).toBeNull();
    expect(pickLocalModel([{ name: 'mistral:latest' }, { name: 'mxbai-embed-large' }])).toBe('mistral:latest');
  });

  const provider = (mayPickAnother: boolean) =>
    new OllamaAIProvider({
      model: () => 'llama3.2:1b',
      mayPickAnother: () => mayPickAnother,
      fetchFn: (async () => new Response(JSON.stringify({ models: list }))) as unknown as typeof fetch,
    });

  it('uses it when the chosen one is not installed, and says so', async () => {
    const ollama = provider(true);
    const status = await ollama.status();
    expect(status).toMatchObject({ state: 'connected', model: 'qwen3:2b' });
    expect(status.message).toContain('llama3.2:1b is not installed');
    expect(ollama.currentModel()).toBe('qwen3:2b');
    expect(ollama.isReady()).toBe(true);
  });

  it('does not when the environment fixes the model', async () => {
    const ollama = provider(false);
    expect(await ollama.status()).toMatchObject({ state: 'model-missing', model: 'llama3.2:1b' });
  });
});

describe('what is said when something is off, or only the local AI is there', () => {
  it('a quick command for something not allowed says which switch, and runs nothing', async () => {
    const called: string[] = [];
    const commands = new LocalCommands({
      tools: { invoke: async (name) => (called.push(name), { ok: true, summary: '' }) },
      index: { ready: false, search: () => ({ total: 0, hits: [] }) as never, searchFolders: () => [] },
      folders: {} as never,
      offFor: (area) => `${area} is off`,
    });
    expect(await commands.tryHandle('open youtube.com')).toMatchObject({ spoken: 'web is off', ok: false });
    expect(await commands.tryHandle('open my downloads folder')).toMatchObject({ spoken: 'files is off', ok: false });
    expect(called).toEqual([]);
  });

  const pageTools = [{ name: 'click_on_page', description: '', parameters: { type: 'object' as const, properties: {} } }];
  const withOnlyLocal = () => {
    const asked: string[] = [];
    const ollama = new OllamaAIProvider({
      hasCloudAI: () => false,
      fetchFn: (async (url: string) => (asked.push(url), new Response('{"message":{"content":"Done."},"done":true}\n'))) as unknown as typeof fetch,
    });
    return { ollama, asked };
  };

  it('with no cloud AI, a website task says a key is needed (and never mentions a cloud AI that is not there)', async () => {
    const { ollama, asked } = withOnlyLocal();
    const err = await ollama.complete([{ role: 'user', content: 'log in to flipkart and order a phone' }], pageTools).catch((e: unknown) => e);
    expect(describeAIFailure(err)).toContain('Add a key in Settings');
    expect(asked).toEqual([]);
  });

  it('with no cloud AI, the local one finishes a request it has started', async () => {
    const { ollama } = withOnlyLocal();
    const answer = await ollama.complete([{ role: 'user', content: 'what is the volume' }, { role: 'tool', name: 'get_volume', content: '40' }], [{ name: 'get_volume', description: '', parameters: { type: 'object', properties: {} } }]);
    expect(answer.text).toContain('Done.');
  });
});
