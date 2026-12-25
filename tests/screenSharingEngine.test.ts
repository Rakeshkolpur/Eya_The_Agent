import { describe, expect, it } from 'vitest';
import { AgentEngine } from '../src/main/agent/AgentEngine';
import { IntentRouter } from '../src/main/agent/IntentRouter';
import { ResponseComposer } from '../src/main/agent/ResponseComposer';
import { screenSharingLine } from '../src/main/agent/screenSharing';
import { ConversationContext } from '../src/main/context/ConversationContext';
import type { AIChatMessage, AICompletion, AIProvider, AIToolSpec } from '../src/main/providers/ai/AIProvider';
import type { TTSProvider } from '../src/main/providers/tts/TTSProvider';
import { ToolRegistry } from '../src/main/tools/ToolRegistry';
import type { Tool, ToolResult } from '../src/main/tools/types';
import type { AgentRequest, AgentResult } from '../src/shared/types';

/**
 * Sharing the screen on the Live Screen page is for DOING the work: while it is on, the model is told so (and is offered the tools that look at the screen and
 * work it, whatever the words of the request were); while it is off nothing changes.
 */

class Recording implements AIProvider {
  readonly name = 'recording';
  readonly systems: string[] = [];
  readonly tools: string[][] = [];
  isReady(): boolean {
    return true;
  }
  async complete(messages: readonly AIChatMessage[], tools: readonly AIToolSpec[]): Promise<AICompletion> {
    this.systems.push(String(messages[0]?.content ?? ''));
    this.tools.push(tools.map((t) => t.name));
    return { text: 'Done.', toolCalls: [] };
  }
}

const quietTTS: TTSProvider = { name: 'quiet', init: async () => undefined, speak: async () => undefined, prefetch: () => undefined, stop: () => undefined, isReady: () => true, dispose: async () => undefined };

const tool = (name: string): Tool => ({
  schema: { name, description: name, args: {}, status: `${name}…` },
  execute: async (): Promise<ToolResult> => ({ ok: true, summary: `${name} done` }),
});

function setup(sharing: (() => string) | undefined): { engine: AgentEngine; ai: Recording } {
  const ai = new Recording();
  const tools = new ToolRegistry();
  for (const n of ['describe_screen', 'desktop_mouse', 'open_application', 'web_search', 'open_website', 'find_and_open_website', 'click_on_page', 'inspect_page']) tools.register(tool(n));
  const engine = new AgentEngine({
    router: new IntentRouter(),
    tools,
    composer: new ResponseComposer(),
    tts: quietTTS,
    context: new ConversationContext(),
    ai,
    now: () => new Date('2026-12-22T10:00:00Z'),
    ...(sharing !== undefined ? { screenSharing: sharing } : {}),
  });
  return { engine, ai };
}

const send = (e: AgentEngine, text: string): Promise<AgentResult> => e.handle({ requestId: `r${Math.random().toString(36).slice(2, 6)}`, text, source: 'text', mode: 'agent' } as AgentRequest, () => undefined);

describe('the Live Screen page: sharing the screen is for doing the work', () => {
  it('tells the model the screen is shared and that it must do the work, and offers the screen tools for a request that never says "screen"', async () => {
    const s = setup(() => screenSharingLine());
    await send(s.engine, 'Open the Northland High Court site and find today\'s cause list.');
    expect(s.ai.systems[0]).toContain('sharing their screen with you right now');
    expect(s.ai.systems[0]).toMatch(/Do the work yourself/);
    expect(s.ai.systems[0]).toMatch(/describe_screen first/);
    expect(s.ai.tools[0]).toContain('describe_screen');
    expect(s.ai.tools[0]).toContain('desktop_mouse');
  });

  it('says nothing about it when the screen is not shared (an empty line), and when no such setting is given at all', async () => {
    for (const sharing of [() => '', undefined]) {
      const s = setup(sharing);
      await send(s.engine, 'Open the Northland High Court site and find today\'s cause list.');
      expect(s.ai.systems[0]).not.toContain('sharing their screen with you');
      expect(s.ai.tools[0]).not.toContain('desktop_mouse');
    }
  });

  it('the line keeps the rule about secrets and never asks the person to do the work', () => {
    const line = screenSharingLine();
    expect(line).toMatch(/password/i);
    expect(line).toMatch(/do not tell them to do it/i);
    expect(line).not.toMatch(/please share/i);
  });
});
