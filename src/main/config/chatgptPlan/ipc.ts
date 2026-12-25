import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { app, ipcMain, net, safeStorage, shell } from 'electron';
import { IpcChannels } from '@shared/ipcContract';
import { CHATGPT_USAGE_URL } from '@shared/chatgptPlan';
import type { ChatGptPlanChange, ChatGptPlanStatus } from '@shared/chatgptPlan';
import { CHATGPT_PROVIDER, ChatGptPlanProvider } from '@main/providers/ai/ChatGptPlanProvider';
import type { SwitchableAIProvider } from '@main/providers/ai/SwitchableAIProvider';
import { ChatGptPlanService } from './service';
import { OPENAI_ENDPOINTS, localEndpoints } from './oauth';
import { PlanStore } from './store';

/** Electron's own fetch follows the system's proxy and certificates, as a browser would. */
const netFetch = ((url: unknown, init?: unknown) => net.fetch(url as string, init as RequestInit)) as typeof fetch;

/** A pretend OpenAI on this PC: only for testing a copy run from source, and only ever a loopback address. */
function testServer(): string | null {
  const base = process.env['EYA_CHATGPT_TEST_BASE']?.trim() ?? '';
  return !app.isPackaged && /^http:\/\/127\.0\.0\.1:\d+$/.test(base) ? base : null;
}

/**
 * Wires "Continue with ChatGPT" to Windows: the sign-in is encrypted for this user (safeStorage), approved in the person's own browser,
 * and put to work in `slot` (first in the chain of AIs) while it is signed in and switched on.
 */
export function createChatGptPlan(filePath: string, slot: SwitchableAIProvider, onChange: () => void): ChatGptPlanService {
  const test = testServer();
  const endpoints = test !== null ? localEndpoints(test) : OPENAI_ENDPOINTS;
  const store = new PlanStore(
    filePath,
    {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptString(text),
      decrypt: (data) => safeStorage.decryptString(data),
    },
    {
      read: (path) => {
        try {
          return readFileSync(path);
        } catch {
          return null;
        }
      },
      write: (path, data) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, data);
      },
    },
  );
  const provider: ChatGptPlanProvider = new ChatGptPlanProvider({
    apiBase: endpoints.apiBase,
    model: () => service.model(),
    token: (force) => service.accessToken(force),
    fetchFn: netFetch,
  });
  const service: ChatGptPlanService = new ChatGptPlanService({
    store,
    endpoints,
    fetchFn: netFetch,
    // (with the pretend server there is nothing to approve: its answer is followed straight back to Eya, and no browser is opened)
    openBrowser: test !== null ? async (url) => void (await netFetch(url)) : (url) => shell.openExternal(url),
    apply: (active) => slot.set(active ? provider : null),
    onChange,
  });
  return service;
}

export function registerChatGptPlanIpc(
  service: ChatGptPlanService,
  send: (channel: string, status: ChatGptPlanStatus) => void,
  /** The model or the sign-in changed: whatever was being left alone is worth asking again. */
  freshStart: (provider: string) => void,
): void {
  ipcMain.handle(IpcChannels.chatgptPlanGet, () => service.status());
  ipcMain.handle(IpcChannels.chatgptPlanConnect, async () => {
    const result = await service.connect();
    if (result.ok) freshStart(CHATGPT_PROVIDER);
    send(IpcChannels.chatgptPlanChanged, service.status());
    return result;
  });
  ipcMain.handle(IpcChannels.chatgptPlanCancel, () => service.cancel());
  ipcMain.handle(IpcChannels.chatgptPlanDisconnect, () => service.disconnect());
  ipcMain.handle(IpcChannels.chatgptPlanSet, async (_evt, raw: unknown) => {
    const change = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<ChatGptPlanChange> & { model?: unknown; on?: unknown };
    if (change.kind === 'welcome-seen') return service.welcomeSeen();
    if (change.kind === 'use' && typeof change.on === 'boolean') return service.setUse(change.on);
    if (change.kind === 'model' && typeof change.model === 'string') {
      const result = service.setModel(change.model);
      if (result.ok) freshStart(CHATGPT_PROVIDER);
      return result;
    }
    await service.loadModels();
    return { ok: true, message: '', status: service.status() };
  });
  ipcMain.handle(IpcChannels.chatgptPlanUsage, () => shell.openExternal(CHATGPT_USAGE_URL));
}
