import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OrbState, AgentResult } from '../shared/types';
import type { AiRouteStatus } from '../shared/aiRoute';
import type { TaskBoardAction, TaskBoardSnapshot } from '../shared/taskBoard';
import type { TaskAction, TasksSnapshot } from '../shared/tasks';
import type { PluginChange, PluginChangeResult, PluginsSnapshot } from '../shared/plugins';
import type { LiveChatRequest, LiveChatResult, LiveChatView } from '../shared/liveChat';
import { keepTalkOpen, TOGETHER_RULES, togetherListening, togetherNote } from './liveTogether';
import { blockerNote, isTypedGoal, LIVE_ASSIST_RULES, liveNote, shouldStartLiveAssist, TYPED_LONG_WINDOW_MS, typedTaskNote } from './liveAssist';
import type {
  ActivityAction,
  ActivitySnapshot,
  CommunicationAccessChange,
  CommunicationAccessState,
  AiUsageStatus,
  BackupAiInput,
  BackupAiStatus,
  GeminiKeyStatus,
  MemoryAction,
  MemorySnapshot,
  ScreenAskRequest,
  ScreenFrame,
  ScreenShareStatus,
  SettingsPatch,
  WritingPatch,
  WritingState,
  SettingsSnapshot,
  StatusMessage,
  WindowMode,
  WindowModeState,
} from '../shared/ipcContract';
import { AppShell } from './AppShell';
import { SetupScreen } from './pages/SetupScreen';
import type { AccessAllow, AccessState } from '../shared/access';
import { getAutoSplit } from './ui/prefs';
import type { PageRequest } from './AppShell';
import { AssistantPanel } from './AssistantPanel';
import { EyaBar } from './bar/EyaBar';
import { Bubble } from './Bubble';
import { APP_PAGES, IDLE_SCREEN_ASK } from './control';
import type { AiChoice, AppPage, EyaControl, ScreenAskState } from './control';
import type { LocalAiStatus } from '../shared/localAi';
import type { ChatGptPlanChange, ChatGptPlanStatus } from '../shared/chatgptPlan';
import type { AttachmentRef } from '../shared/attachments';
import { addMessage, emptyThread, liveEnded, liveHeard, liveSaid } from './thread';
import { useChatHistory } from './chatHistory';
import type { ThreadState } from './thread';
import { statusLine } from './ui/format';
import { DEFAULT_VOICE, DEFAULT_VOICE_PICK, VOICE_OPTIONS, voicePick } from '../shared/constants';
import type { VoicePickId } from '../shared/constants';
import { CuePicker } from '../shared/humanCues';
import { carryOnLine, shouldCarryOn, talkWay } from '../shared/liveFallback';
import { liveRetryAllowed } from '../shared/geminiKeys';
import type { GeminiKeysInput, GeminiKeysResult, GeminiKeysStatus } from '../shared/geminiKeys';
import type { BrowserPanelAction, BrowserPanelResult, BrowserPanelState, BrowserViewBounds } from '../shared/browserPanel';
import type { LiveStop } from '../shared/liveFallback';
import { answered, freshQuiet, nextQuiet, personSpoke } from './talkIdle';
import type { QuietState } from './talkIdle';
import { initRendererTTS, previewCloudVoice, recentlySpoken, setOfflineVoiceAllowed, setTTSEngine, setTTSMuted, setTTSPick, speakPreview, stopSpeaking, watchWaiting } from './tts';
import { DEFAULT_OPENAI_VOICE, isOpenAIVoice } from '../shared/openaiVoice';
import { createLiveListener } from './liveListener';
import { isFromSpeakers, isHerOwnVoice, isNoise, isStopWords, isTyping, withoutName } from './voiceRules';
import { setMotionRate, useMotion } from './motion';
import type { LiveAudio } from './liveListener';
import { LocalStt } from './localStt';
import type { SttState } from './localStt';
import { TARGET_RATE, bytesToBase64, encodeWavPcm16 } from './wav';
import { LiveConversation } from './liveConversation';
import type { ConversationEnd, ConversationPhase } from './liveConversation';
import { LiveSession } from './liveSession';
import type { SocketLike } from './liveSession';
import { createPcmPlayback } from './pcmPlayer';
import { isConversationTrigger } from '../shared/wake';
import { WakeWordUplink } from './wakeWord';

const VOICE_STORAGE_KEY = 'eya.voice';
const VOICE_NAME_STORAGE_KEY = 'eya.voiceName';
const OPENAI_VOICE_STORAGE_KEY = 'eya.openaiVoice';
const VOICE_PICK_STORAGE_KEY = 'eya.voicePick';
/** A hands-free conversation with ChatGPT ends after this long with nothing said (longer while Eya is keeping a task). */
/** What ends a conversation when it is all that is said. */
const END_TALK_WORDS = /^(?:ok(?:ay)?[, ]+)?(?:stop|bye|good ?bye|that'?s all|that is all|thank you|thanks|never ?mind|enough)[\s.!]*$/i;
const LIVE_BAD_MODELS_KEY = 'eya.liveBadModels';
const INTERRUPT_STORAGE_KEY = 'eya.interrupt';
const AGENT_MODE_STORAGE_KEY = 'eya.agentMode';

/** Agent mode starts off: Eya talks until the person switches the Agent button on (and the choice is remembered). */
function readAgentMode(): boolean {
  try {
    return window.localStorage.getItem(AGENT_MODE_STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

/** Talking over Eya is on by default (echo cancellation kept her voice out of the mic in testing); the pill turns it off. */
function readInterruptPreference(): boolean {
  try {
    return window.localStorage.getItem(INTERRUPT_STORAGE_KEY) !== 'off';
  } catch {
    return false;
  }
}

function readVoicePreference(): boolean {
  try {
    return window.localStorage.getItem(VOICE_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** The microphone switch as the person last left it; null when they have never used it. */
function readMicPreference(): boolean | null {
  try {
    const saved = window.localStorage.getItem('eya.mic');
    return saved === 'on' ? true : saved === 'off' ? false : null;
  } catch {
    return null;
  }
}

function keep(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
    window.eya.flushStorage?.();
  } catch {
    // The choice still applies until Eya is closed.
  }
}

/**
 * Which speech engine to start: the one this PC was measured to be faster with (measured again after two weeks, as drivers change), else measure.
 * Escape hatch: localStorage['eya.sttBackend'] = 'wasm' keeps speech recognition on the processor.
 */
function readSttBackend(): 'auto' | 'wasm' | 'webgpu' {
  try {
    if (window.localStorage.getItem('eya.sttBackend') === 'wasm') return 'wasm';
    const [backend, at] = (window.localStorage.getItem('eya.sttVerdict') ?? '').split(' ');
    return (backend === 'wasm' || backend === 'webgpu') && Date.now() - Number(at) < 14 * 24 * 60 * 60 * 1000 ? backend : 'auto';
  } catch {
    return 'auto';
  }
}

function readOpenaiVoice(): string {
  try {
    const saved = window.localStorage.getItem(OPENAI_VOICE_STORAGE_KEY);
    if (isOpenAIVoice(saved)) return saved;
  } catch {
    // Fall through to the default.
  }
  return DEFAULT_OPENAI_VOICE;
}

/** The voice the person picked in her menu; null while they have not. */
function readVoicePick(): VoicePickId | null {
  try {
    const saved = window.localStorage.getItem(VOICE_PICK_STORAGE_KEY);
    return saved === null ? null : voicePick(saved).id;
  } catch {
    return null;
  }
}

function readVoiceName(): string {
  try {
    const saved = window.localStorage.getItem(VOICE_NAME_STORAGE_KEY);
    if (saved !== null && VOICE_OPTIONS.some((v) => v.id === saved)) return saved;
  } catch {
    // Fall through to the default.
  }
  return DEFAULT_VOICE;
}

const PHASE_TO_ORB: Record<ConversationPhase, OrbState> = {
  connecting: 'thinking',
  listening: 'listening',
  thinking: 'thinking',
  working: 'working',
  speaking: 'speaking',
};

function endedMessage(reason: ConversationEnd, detail: string | undefined): string {
  switch (reason) {
    case 'user':
      return '';
    case 'idle':
      return 'Conversation ended after a quiet moment. Say "Hey Eya" to talk again.';
    case 'closed':
      return `Live voice disconnected${detail !== undefined && detail.length > 0 ? ` (${detail})` : ''}.`;
    case 'error':
      return 'Live voice hit a problem.';
  }
}

function randomId(): string {
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function OrbApp(): JSX.Element {
  const [state, setState] = useState<OrbState>('idle');
  const [transcript, setTranscript] = useState<string>('');
  // The answer so far, while the local AI is still writing it (shown growing in the conversation and the quick panel).
  const [streaming, setStreaming] = useState('');
  // Whether a request is being worked on with tools, and the step she is on: from her own updates only (the orb's state also follows the voice).
  const [agent, setAgent] = useState<{ working: boolean; message: string }>({ working: false, message: '' });
  /** The request the tools are working for: an "idle" or "speaking" update of an earlier request (its voice finishing) must not end this one. */
  const agentRequest = useRef('');
  // (what the state is right now, for a timer that checks it later)
  const stateNow = useRef<OrbState>('idle');
  stateNow.current = state;
  /** Stop, for a spoken "stop" (defined further down). */
  const stopAllRef = useRef<() => void>(() => undefined);
  // Eya's one window is a bubble, the quick assistant that grows out of it, or the full app. The main process owns which (and where).
  const [win, setWin] = useState<WindowModeState>({ mode: 'bubble', anchor: 'bottom-right', maximized: false });
  const [pageRequest, setPageRequest] = useState<PageRequest | null>(null);
  // Goes up each time the bar at the top is asked for (the shortcut, the tray), so its box takes the keyboard.
  const [barFocus, setBarFocus] = useState(0);
  // Whether Eya is the bar at the top (what is said to her there is carried out on the screen).
  const barRef = useRef(false);
  const [thread, setThread] = useState<ThreadState>(emptyThread);
  const [agentMode, setAgentModeState] = useState<boolean>(readAgentMode);
  const agentModeRef = useRef(agentMode);
  agentModeRef.current = agentMode;
  const setAgentMode = useCallback((on: boolean) => {
    setAgentModeState(on);
    agentModeRef.current = on;
    try {
      window.localStorage.setItem(AGENT_MODE_STORAGE_KEY, on ? 'on' : 'off');
    } catch {
      // blocked storage: the choice lasts until the window closes
    }
  }, []);
  // What was said so far, for a live conversation that has to start again (it ended, or the connection was cut): it is told, so it does not
  // begin knowing nothing and ask the user to explain it all again.
  const threadRef = useRef(thread);
  threadRef.current = thread;
  /** When the last Live conversation ended: for a while after it, what is said next is sent with the conversation so far. */
  const liveEndedAt = useRef(0);
  const canHearRef = useRef(false);
  /** Live voice stopped and the chat carries on in the other way of talking: the voice follows the AI that can answer, not only the chosen one. */
  const [liveFallback, setLiveFallback] = useState(false);
  const carryOnRef = useRef<(stop: LiveStop) => void>(() => undefined);
  /** When the live voice was last started again on another Gemini key (so a broken connection cannot loop), and the way to do it. */
  const liveRetries = useRef<number[]>([]);
  const restartLiveRef = useRef<() => void>(() => undefined);
  /**
   * The conversation so far, to send along with what is said next while a chat is being carried from one way of talking to another (a
   * hands-free chat is going, or a Live conversation ended a few minutes ago): the AI that answers carries on instead of starting blank.
   * Nothing is sent for an ordinary request, which keeps the usual small size.
   */
  const historyFor = (currentText: string): { history: Array<{ who: 'user' | 'eya'; text: string }> } | Record<string, never> => {
    if (!(gptTalkRef.current || Date.now() - liveEndedAt.current < 10 * 60_000)) return {};
    const lines = threadRef.current.messages
      .filter((m) => m.text !== currentText)
      .slice(-12)
      .map((m) => ({ who: m.role, text: m.text }));
    return lines.length > 0 ? { history: lines } : {};
  };
  const [settings, setSettings] = useState<SettingsSnapshot | null>(null);
  const [activity, setActivity] = useState<ActivitySnapshot | null>(null);
  // Screen sharing: whether Eya is looking, the newest picture of the screen, and the latest question asked about it.
  const [share, setShare] = useState<ScreenShareStatus>({ active: false, paused: null, startedAt: null, frames: 0 });
  const [frame, setFrame] = useState<ScreenFrame | null>(null);
  const [screenAsk, setScreenAsk] = useState<ScreenAskState>(IDLE_SCREEN_ASK);
  const [providerStatus, setProviderStatus] = useState<StatusMessage | null>(null);
  // Two separate switches: whether she speaks aloud (voiceOn), and whether the microphone is captured at all (micOn, below).
  const [voiceOn, setVoiceOn] = useState<boolean>(readVoicePreference);
  const [micPref, setMicPref] = useState<boolean | null>(readMicPreference);
  const [modeKnown, setModeKnown] = useState(false);
  /** Goes up every time the microphone is switched off: what was still being recognised from before is then thrown away. */
  const micEpoch = useRef(0);
  /** What the person has in the box and when they last pressed a key: voice does not act over their typing. */
  const typing = useRef({ draft: '', at: 0 });
  /** Whether she is speaking right now, for callbacks. */
  const ttsBusyRef = useRef(false);
  /** What she last answered, to know whether "cancel" is a reply to a question. */
  const lastReply = useRef('');
  /** How many requests are being answered right now. */
  const [pending, setPending] = useState(0);
  // (said while she was working: waiting their turn)
  const [queued, setQueued] = useState<readonly string[]>([]);
  useEffect(() => window.eya.onWaitingJobs?.((jobs) => setQueued(jobs)), []);
  const [choices, setChoices] = useState<EyaControl['choices']>(null);
  const inFlight = useRef(new Set<string>());
  const latestRequest = useRef('');
  // What the person allows Eya to do: asked once on first start. Until the answer is known and yes, the microphone is not touched.
  const [access, setAccess] = useState<AccessState | null>(null);
  useEffect(() => {
    void window.eya.getAccess().then(setAccess).catch(() => undefined);
    return window.eya.onAccessChanged(setAccess);
  }, []);
  const changeAccess = useCallback(async (allow: AccessAllow) => {
    setAccess(await window.eya.setAccess(allow));
  }, []);
  const micAllowed = access?.allow.mic === true;
  const micAllowedRef = useRef(micAllowed);
  micAllowedRef.current = micAllowed;
  const [listening, setListening] = useState(false);
  const [level, setLevel] = useState(0);
  const [interruptOn, setInterruptOn] = useState<boolean>(readInterruptPreference);
  const levelLog = useRef<Array<[number, number]>>([]); // dev only: recent microphone levels
  const [wakeAvailable, setWakeAvailable] = useState<boolean>(false);
  const wakeUplink = useMemo(() => new WakeWordUplink((samples16k) => window.eya.sendWakeAudio(samples16k)), []);
  const [ttsBusy, setTtsBusy] = useState(false);
  /** She has something to say that cannot be heard yet. */
  const [voiceComing, setVoiceComing] = useState(false);
  useEffect(() => watchWaiting(setVoiceComing), []);
  ttsBusyRef.current = ttsBusy;
  const [voiceName, setVoiceName] = useState<string>(readVoiceName);
  const [pickedVoice, setPickedVoice] = useState<VoicePickId | null>(readVoicePick);
  const [openaiVoiceName, setOpenaiVoiceName] = useState<string>(readOpenaiVoice);
  /** A hands-free conversation with ChatGPT (heard on this PC, answered by ChatGPT, spoken in its voice). The Gemini Live one is `talk`. */
  const [gptTalk, setGptTalk] = useState(false);
  const [sttState, setSttState] = useState<SttState>('idle');
  const [talk, setTalk] = useState<'off' | 'connecting' | 'on'>('off');
  // Communication Access: the user's switch for whether Eya may look at or use chat apps. OFF until they turn it on here.
  const [comm, setComm] = useState<CommunicationAccessState | null>(null);
  const [plugins, setPlugins] = useState<PluginsSnapshot | null>(null);
  const [liveChat, setLiveChat] = useState<LiveChatView | null>(null);
  const [geminiKey, setGeminiKey] = useState<GeminiKeyStatus | null>(null);
  useEffect(() => {
    void window.eya.getGeminiKey().then(setGeminiKey).catch(() => undefined);
  }, []);
  // The extra Gemini keys (family, friends), used one after another: how each stands, kept up to date as they are used up and come back.
  const [geminiKeys, setGeminiKeys] = useState<GeminiKeysStatus | null>(null);
  useEffect(() => {
    void window.eya.getGeminiKeys().then(setGeminiKeys).catch(() => undefined);
    return window.eya.onGeminiKeys(setGeminiKeys);
  }, []);
  const addGeminiKeys = useCallback(async (input: GeminiKeysInput): Promise<GeminiKeysResult> => {
    const result = await window.eya.addGeminiKeys(input);
    setGeminiKeys(result.status);
    return result;
  }, []);
  const removeGeminiKeyEntry = useCallback(async (id: string): Promise<GeminiKeysResult> => {
    const result = await window.eya.removeGeminiKeyEntry(id);
    setGeminiKeys(result.status);
    return result;
  }, []);
  const testGeminiKeyEntry = useCallback(async (id: string): Promise<GeminiKeysResult> => {
    const result = await window.eya.testGeminiKeyEntry(id);
    setGeminiKeys(result.status);
    return result;
  }, []);
  // The Browser page: where the task works, what it is doing and the controls over it (the live pictures go straight to that page, not through here).
  const [browserPanel, setBrowserPanel] = useState<BrowserPanelState | null>(null);
  useEffect(() => {
    void window.eya.getBrowserPanel().then(setBrowserPanel).catch(() => undefined);
    return window.eya.onBrowserPanel(setBrowserPanel);
  }, []);
  const browserAct = useCallback(async (action: BrowserPanelAction): Promise<BrowserPanelResult> => {
    const result = await window.eya.actOnBrowserPanel(action);
    setBrowserPanel(result.state);
    return result;
  }, []);
  const setBrowserView = useCallback((bounds: BrowserViewBounds | null) => window.eya.setBrowserView(bounds), []);
  // When a task starts working on a website in Eya Browser, the app opens with the browser beside Eya (the way an agent is watched in Manus or
  // Gemini's agent), once per task. The switch for it is on the workspace itself.
  const splitGoal = useRef('');
  // The last task the person typed (and when): the browser's goal is matched to it, so the live voice is started for what they typed, not for what they said or what Eya was asked to do for a chat.
  const lastTyped = useRef({ text: '', at: 0 });
  useEffect(() => {
    const p = browserPanel;
    if (p === null) return;
    const active = p.status === 'working' || p.status === 'waiting_you';
    // (the same words asked a second time are a new task: once the first is over, the browser opens beside Eya for this one too)
    if (p.status === 'done' || p.status === 'idle') splitGoal.current = '';
    if (!active || p.where !== 'eya' || p.goal === '' || p.goal === splitGoal.current) return;
    splitGoal.current = p.goal;
    if (!getAutoSplit()) return;
    // (opened by itself: on the Tasks page, where several tasks are watched side by side, it does not move the person away)
    setPageRequest((prev) => ({ page: 'browser', n: (prev?.n ?? 0) + 1, auto: true }));
    window.eya.setWindowMode('app');
  }, [browserPanel]);
  const saveGeminiKey = useCallback(async (key: string) => {
    const result = await window.eya.setGeminiKey(key);
    setGeminiKey(result.status);
    return result;
  }, []);
  const removeGeminiKey = useCallback(async () => {
    const result = await window.eya.clearGeminiKey();
    setGeminiKey(result.status);
    return result;
  }, []);
  // The tasks Eya is keeping, kept up to date as they change. While any is open a quiet live conversation is not ended (see below).
  const [tasks, setTasks] = useState<TasksSnapshot | null>(null);
  const tasksOpenRef = useRef(0);
  tasksOpenRef.current = tasks?.open ?? 0;
  // A request she is carrying out counts as work too, even when the orb has gone back to "idle" after saying she is on it: the person may be silent for
  // minutes meanwhile (busy with their own work), and she must not go off.
  const agentWorkingRef = useRef(false);
  agentWorkingRef.current = agent.working;
  // Together with Eya in a live chat: the microphone stays on and she is never "quiet" while it lasts (see liveTogether.ts).
  const togetherNow = togetherListening(liveChat);
  const togetherRef = useRef(false);
  togetherRef.current = togetherNow;
  useEffect(() => {
    void window.eya.getTasks().then(setTasks).catch(() => undefined);
    return window.eya.onTasksChanged(setTasks);
  }, []);
  const actOnTasks = useCallback((action: TaskAction) => {
    void window.eya.actOnTasks(action).then(setTasks).catch(() => undefined);
  }, []);
  // The Tasks page: everything Eya is on, side by side, kept up to date as it changes.
  const [taskBoard, setTaskBoard] = useState<TaskBoardSnapshot | null>(null);
  useEffect(() => {
    void window.eya.getTaskBoard().then(setTaskBoard).catch(() => undefined);
    return window.eya.onTaskBoardChanged(setTaskBoard);
  }, []);
  const actOnTaskBoard = useCallback((action: TaskBoardAction) => {
    void window.eya.actOnTaskBoard(action).then(setTaskBoard).catch(() => undefined);
  }, []);
  const [backupAi, setBackupAi] = useState<BackupAiStatus | null>(null);
  const [aiRoute, setAiRoute] = useState<AiRouteStatus | null>(null);
  useEffect(() => {
    void window.eya.getAiRoute().then(setAiRoute).catch(() => undefined);
    return window.eya.onAiRoute(setAiRoute);
  }, []);
  // Nothing announces the moment Gemini's rest ends, so look again then: the badge goes back to "Gemini connected" by itself.
  const geminiBackAt = aiRoute?.geminiBackAt ?? null;
  useEffect(() => {
    if (geminiBackAt === null) return undefined;
    const t = window.setTimeout(() => void window.eya.getAiRoute().then(setAiRoute).catch(() => undefined), Math.max(1000, geminiBackAt - Date.now() + 1000));
    return () => window.clearTimeout(t);
  }, [geminiBackAt]);
  const [aiUsage, setAiUsage] = useState<AiUsageStatus | null>(null);
  const refreshAiUsage = useCallback(() => {
    void window.eya.getAiUsage().then(setAiUsage).catch(() => undefined);
  }, []);
  useEffect(() => {
    void window.eya.getBackupAi().then(setBackupAi).catch(() => undefined);
    refreshAiUsage();
  }, [refreshAiUsage]);
  // "Continue with ChatGPT": the person's own plan as the AI.
  const [chatgptPlan, setChatgptPlan] = useState<ChatGptPlanStatus | null>(null);
  useEffect(() => {
    void window.eya.getChatGptPlan().then(setChatgptPlan).catch(() => undefined);
    return window.eya.onChatGptPlan(setChatgptPlan);
  }, []);
  const connectChatGpt = useCallback(async () => {
    let result = await window.eya.connectChatGpt();
    setChatgptPlan(result.status);
    if (result.ok) {
      // Signing in is asking to use it: it becomes the AI asked first, unless the person said no cloud AI at all.
      const current = await window.eya.getSettings().catch(() => null);
      if (current?.settings.aiFirst === 'local-only') {
        result = { ...result, message: `${result.message} You have chosen "Local AI only", so it is not used until you change that in the AI list.` };
      } else {
        const snapshot = await window.eya.setSettings({ aiFirst: 'auto' }).catch(() => null);
        if (snapshot !== null) setSettings(snapshot);
      }
    }
    void window.eya.getAiRoute().then(setAiRoute).catch(() => undefined);
    return result;
  }, []);
  const cancelChatGpt = useCallback(() => {
    void window.eya.cancelChatGpt().then((r) => setChatgptPlan(r.status)).catch(() => undefined);
  }, []);
  const disconnectChatGpt = useCallback(async () => {
    const result = await window.eya.disconnectChatGpt();
    setChatgptPlan(result.status);
    void window.eya.getAiRoute().then(setAiRoute).catch(() => undefined);
    return result;
  }, []);
  const changeChatGptPlan = useCallback(async (change: ChatGptPlanChange | { readonly kind: 'refresh' }) => {
    const result = await window.eya.changeChatGptPlan(change);
    setChatgptPlan(result.status);
    void window.eya.getAiRoute().then(setAiRoute).catch(() => undefined);
    return result;
  }, []);
  const openChatGptUsage = useCallback(() => {
    void window.eya.openChatGptUsage().catch(() => undefined);
  }, []);
  // The local AI (Ollama): looked at on start and whenever the page asks.
  const [localAi, setLocalAi] = useState<LocalAiStatus | null>(null);
  // As the bar the microphone is off until the person switches it on; the older screens listen as before until they say otherwise.
  const micOn = micPref ?? (modeKnown && win.mode !== 'bar' && voiceOn);
  const micOnRef = useRef(micOn);
  micOnRef.current = micOn;
  const refreshLocalAi = useCallback(async () => {
    const s = await window.eya.getLocalAi();
    setLocalAi(s);
    return s;
  }, []);
  useEffect(() => {
    void refreshLocalAi().catch(() => undefined);
  }, [refreshLocalAi]);
  const setLocalModel = useCallback(async (model: string) => {
    setLocalAi(await window.eya.setLocalModel(model));
    void window.eya.getAiRoute().then(setAiRoute).catch(() => undefined);
  }, []);
  const chooseAi = useCallback(async (choice: AiChoice) => {
    const backup = typeof choice === 'object' ? choice : null;
    if (backup !== null) {
      const r = await window.eya.setBackupAiModel(backup.model, backup.id).catch(() => null);
      if (r !== null) setBackupAi(r.status);
      if (r === null || !r.ok) return;
    }
    const snapshot = await window.eya.setSettings({ aiFirst: typeof choice === 'object' ? 'backup' : choice }).catch(() => null);
    if (snapshot !== null) setSettings(snapshot);
    void window.eya.getAiRoute().then(setAiRoute).catch(() => undefined);
    if (choice === 'local' || choice === 'local-only') {
      // Find out at once whether the local AI can answer, and say what to do if it cannot, instead of leaving the person to wonder.
      void refreshLocalAi()
        .then((s) => {
          if (s.state !== 'connected') setTranscript(`${s.message} ${s.fix ?? ''}`.trim());
        })
        .catch(() => undefined);
    }
    if (backup !== null) {
      // Find out at once whether the one just chosen can answer, and say so, instead of leaving the person to wonder why another AI
      // keeps answering (its account may be empty, its key refused).
      void window.eya
        .testBackupAi(backup.id)
        .then((t) => {
          setBackupAi(t.status);
          void window.eya.getAiRoute().then(setAiRoute).catch(() => undefined);
          setTranscript(t.message);
        })
        .catch(() => undefined);
    }
  }, [refreshLocalAi]);
  const saveBackupAi = useCallback(
    async (input: BackupAiInput) => {
      const result = await window.eya.setBackupAi(input);
      setBackupAi(result.status);
      // The OpenAI key is for using ChatGPT: it becomes the AI Eya asks first (and speaks with), until the person picks another.
      if (result.ok && input.provider === 'openai') {
        const entry = result.status.entries.find((e) => e.id === 'openai');
        if (entry !== undefined) {
          await chooseAi({ id: 'openai', model: entry.model });
          return { ...result, message: `${result.message} ChatGPT is now the main AI, and Eya speaks with ChatGPT's voice. To change it, use the AI list at the top (Automatic goes back to Gemini first).` };
        }
      }
      return result;
    },
    [chooseAi],
  );
  const removeBackupAi = useCallback(async (id?: string) => {
    const result = await window.eya.clearBackupAi(id);
    setBackupAi(result.status);
    return result;
  }, []);
  const testBackupAi = useCallback(async (id?: string) => {
    const result = await window.eya.testBackupAi(id);
    setBackupAi(result.status);
    void window.eya.getAiRoute().then(setAiRoute).catch(() => undefined);
    return result;
  }, []);
  const [writing, setWritingState] = useState<WritingState | null>(null);
  useEffect(() => {
    void window.eya.getWriting().then(setWritingState).catch(() => undefined);
    return window.eya.onWritingChanged(setWritingState);
  }, []);
  const setWriting = useCallback(async (patch: WritingPatch) => {
    setWritingState(await window.eya.setWriting(patch));
  }, []);
  const checkWriting = useCallback(() => window.eya.checkWriting(), []);
  useEffect(() => {
    void window.eya.getCommunicationAccess().then(setComm).catch(() => undefined);
    return window.eya.onCommunicationAccessChanged(setComm);
  }, []);
  useEffect(() => {
    void window.eya.getPlugins().then(setPlugins).catch(() => undefined);
    return window.eya.onPluginsChanged(setPlugins);
  }, []);
  useEffect(() => {
    void window.eya.getLiveChat().then(setLiveChat).catch(() => undefined);
    return window.eya.onLiveChatChanged(setLiveChat);
  }, []);
  const liveChatAct = useCallback(async (request: LiveChatRequest): Promise<LiveChatResult> => {
    const result = await window.eya.liveChatAction(request);
    setLiveChat(result.view);
    return result;
  }, []);
  const changePlugin = useCallback(async (change: PluginChange): Promise<PluginChangeResult> => {
    const result = await window.eya.changePlugin(change);
    setPlugins(result.snapshot);
    return result;
  }, []);
  useEffect(() => {
    void window.eya.getWindowMode().then((m) => {
      barRef.current = m.mode === 'bar';
      setWin({ mode: m.mode, anchor: m.anchor, maximized: m.maximized === true });
      setModeKnown(true);
    }).catch(() => setModeKnown(true));
    return window.eya.onWindowMode((m) => {
      barRef.current = m.mode === 'bar';
      setWin({ mode: m.mode, anchor: m.anchor, maximized: m.maximized === true });
      const page = m.page;
      if (m.mode === 'bar' && page === 'focus') setBarFocus((n) => n + 1);
      if (m.mode === 'app' && page !== undefined && (APP_PAGES as readonly string[]).includes(page)) {
        setPageRequest((prev) => ({ page: page as AppPage, n: (prev?.n ?? 0) + 1 }));
      }
    });
  }, []);
  useEffect(() => {
    void window.eya.getSettings().then(setSettings).catch(() => undefined);
    return window.eya.onSettingsChanged(setSettings);
  }, []);
  // The performance level running decides how fast things may move and whether the offline voice may load.
  const runningPerformance = settings?.info.performance;
  useEffect(() => {
    if (runningPerformance === undefined) return;
    setMotionRate(runningPerformance.motionPerSecond);
    setOfflineVoiceAllowed(runningPerformance.offlineVoice);
  }, [runningPerformance?.motionPerSecond, runningPerformance?.offlineVoice]);
  useEffect(() => {
    void window.eya.getActivity().then(setActivity).catch(() => undefined);
    return window.eya.onActivityChanged(setActivity);
  }, []);
  const changeSettings = useCallback((patch: SettingsPatch) => {
    void window.eya.setSettings(patch).then(setSettings).catch(() => undefined);
  }, []);
  const actOnActivity = useCallback((action: ActivityAction) => {
    void window.eya.actOnActivity(action).then(setActivity).catch(() => undefined);
  }, []);
  const setWindowMode = useCallback((mode: WindowMode) => window.eya.setWindowMode(mode), []);
  const applyShareStatus = useCallback((s: ScreenShareStatus) => {
    setShare(s);
    // Nothing is shown from a screen that is not being shared, or while it is paused (a chat app is showing).
    if (!s.active || s.paused !== null) setFrame(null);
  }, []);
  useEffect(() => {
    void window.eya.getScreenShare().then(applyShareStatus).catch(() => undefined);
    const offStatus = window.eya.onScreenShareStatus(applyShareStatus);
    const offFrame = window.eya.onScreenFrame(setFrame);
    return () => {
      offStatus();
      offFrame();
    };
  }, [applyShareStatus]);
  const startShare = useCallback(() => {
    void window.eya.startScreenShare().then(applyShareStatus).catch(() => undefined);
  }, [applyShareStatus]);
  const stopShare = useCallback(() => {
    void window.eya.stopScreenShare().then(applyShareStatus).catch(() => undefined);
    setScreenAsk(IDLE_SCREEN_ASK);
  }, [applyShareStatus]);
  // Memory: what Eya was asked to remember and the routines she has learned (a local database), and any open offer to save one.
  const [memory, setMemory] = useState<MemorySnapshot | null>(null);
  useEffect(() => {
    void window.eya.getMemory().then(setMemory).catch(() => undefined);
    return window.eya.onMemoryChanged(setMemory);
  }, []);
  const actOnMemory = useCallback(async (action: MemoryAction) => {
    const result = await window.eya.actOnMemory(action);
    setMemory(result.snapshot);
    return result;
  }, []);
  const changeComm = useCallback((change: CommunicationAccessChange) => {
    void window.eya.setCommunicationAccess(change).then(setComm).catch(() => undefined);
  }, []);
  const voiceNameRef = useRef(voiceName);
  voiceNameRef.current = voiceName;
  const micSink = useRef<((chunk: Float32Array, sampleRate: number) => void) | null>(null);
  const hearRef = useRef<((samples16k: Float32Array) => Promise<void>) | null>(null);
  const listener = useMemo(() => createLiveListener(), []);
  const slowCue = useRef<(name: string, args?: Readonly<Record<string, unknown>>, stage?: 'start' | 'slow' | 'long') => void>(() => undefined);
  const cuePicker = useMemo(() => new CuePicker(), []);
  const localStt = useMemo(
    () =>
      new LocalStt(() => new Worker(new URL('./sttWorker.ts', import.meta.url), { type: 'module' }), {
        transcribeTimeoutMs: 12_000,
        backend: readSttBackend(),
        onVerdict: (backend) => keep('eya.sttVerdict', `${backend} ${Date.now()}`),
      }),
    [],
  );

  // A live spoken conversation with Gemini (its own voice, tools, interruptions).
  const conversation = useMemo(() => {
    let heardShown = '';
    let saidShown = '';
    const show = (): void => {
      const lines = [heardShown && `You: ${heardShown}`, saidShown && `Eya: ${saidShown}`].filter(Boolean);
      setTranscript(lines.length > 0 ? lines.join('\n\n') : 'Listening…');
    };
    return new LiveConversation(
      {
        getConfig: () => window.eya.getLiveConfig(voiceNameRef.current, threadRef.current.messages.slice(-14).map((m) => ({ who: m.role, text: m.text }))),
        runTool: async (name, args, context) => {
          const started = performance.now();
          const { content } = await window.eya.runLiveTool({
            name,
            args,
            ...(context !== undefined ? { ...(context.heard !== '' ? { heard: context.heard } : {}), turn: context.turn } : {}),
          });
          console.info(`[eya] live: tool ${name} finished in ${Math.round(performance.now() - started)}ms`);
          return content;
        },
        makeSession: () => new LiveSession((url) => new WebSocket(url) as unknown as SocketLike),
        // Which Live models have been cutting conversations off: kept across restarts, so a broken one is not tried first again.
        modelHealth: {
          load: () => {
            try {
              const parsed: unknown = JSON.parse(window.localStorage.getItem(LIVE_BAD_MODELS_KEY) ?? '{}');
              return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, number>) : {};
            } catch {
              return {};
            }
          },
          save: (triedLastUntil) => {
            try {
              window.localStorage.setItem(LIVE_BAD_MODELS_KEY, JSON.stringify(triedLastUntil));
            } catch {
              // Not being able to remember is fine.
            }
          },
        },
        createPlayback: () => createPcmPlayback(),
        keepOpen: () => keepTalkOpen({ tasksOpen: tasksOpenRef.current, agentWorking: agentWorkingRef.current, together: togetherRef.current }),
        setFrameSink: (sink) => {
          micSink.current = sink;
          listener.setFrameSink(sink);
        },
      },
      {
        onPhase: (phase) => {
          console.info(`[eya] live: ${phase}`);
          if (phase === 'speaking') stopSpeaking(); // the real voice takes over from any short cue
          setTalk(phase === 'connecting' ? 'connecting' : 'on');
          setState(PHASE_TO_ORB[phase]);
        },
        onHeard: (text) => {
          console.info(`[eya] live: heard "${text}"`);
          heardShown = text;
          setThread((t) => liveHeard(t, text));
          show();
        },
        onSaid: (text) => {
          if (text.length > 0) console.info(`[eya] live: said "${text}"`);
          saidShown = text;
          setThread((t) => liveSaid(t, text));
          show();
        },
        onOpenFailed: (model, why) => {
          console.info(`[eya] live: ${model} did not open (${why})`);
        },
        onReconnecting: (failedModel, reason) => {
          console.info(`[eya] live: ${failedModel} was cut off (${reason}); reopening on another model`);
        },
        onSlowTool: (name, args, stage) => {
          console.info(`[eya] live: ${name} is slow, saying so (${stage ?? 'start'})`);
          slowCue.current(name, args, stage);
        },
        onEnded: (reason, detail) => {
          console.info(`[eya] live: ended (${reason})${detail !== undefined ? ` ${detail}` : ''}`);
          heardShown = '';
          saidShown = '';
          setThread(liveEnded);
          setTalk('off');
          setState('idle');
          setTranscript(endedMessage(reason, detail));
          liveEndedAt.current = Date.now();
          // It gave out (its limit, a dropped connection): with another Gemini key set up, the live voice starts again on that one; otherwise
          // the chat does not end, it carries on the other way.
          if (reason === 'closed' || reason === 'error') {
            void window.eya
              .reportLiveTrouble()
              .catch(() => false)
              .then((another) => {
                if (another && liveRetryAllowed(liveRetries.current, Date.now())) {
                  liveRetries.current.push(Date.now());
                  restartLiveRef.current();
                } else {
                  carryOnRef.current(reason);
                }
              });
          }
        },
      },
    );
  }, [listener]);

  // A tool is taking a while: say so in Eya's usual voice, with the mic muted so
  // she cannot hear herself and answer.
  useEffect(() => {
    slowCue.current = (name, args, stage) => {
      conversation.muteMicFor(30_000);
      const started = performance.now();
      const phrase = cuePicker.pick({ tool: name, args, stage: stage ?? 'start' });
      void speakPreview(phrase).finally(() => {
        console.info(`[eya] live: cue "${phrase}" finished after ${Math.round(performance.now() - started)}ms`);
        conversation.muteMicFor(300);
      });
    };
  }, [conversation, cuePicker]);

  // In a live conversation Eya's offer to save a repeated task is hers to say (the live model never hears it): wait until the model
  // has stopped speaking, then say it in her usual voice with the mic muted so she cannot hear herself and answer. Outside a live
  // conversation the offer is already part of the reply she just spoke, so nothing is said twice.
  const talkRef = useRef(talk);
  talkRef.current = talk;
  const orbStateRef = useRef(state);
  orbStateRef.current = state;
  useEffect(
    () =>
      window.eya.onMemorySuggestion((text) => {
        if (talkRef.current !== 'on') return;
        void (async () => {
          const deadline = Date.now() + 20_000;
          while (Date.now() < deadline && (orbStateRef.current === 'speaking' || orbStateRef.current === 'working')) {
            await new Promise<void>((resolve) => setTimeout(resolve, 300));
          }
          if (talkRef.current !== 'on') return;
          conversation.muteMicFor(30_000);
          await speakPreview(text).catch(() => undefined);
          conversation.muteMicFor(300);
        })();
      }),
    [conversation],
  );

  useEffect(() => {
    window.eya.wakeAvailable().then(setWakeAvailable).catch(() => setWakeAvailable(false));
  }, []);

  // ChatGPT is the main AI when the person chose it (it is the first backup and "the backup first" is on): then Eya speaks with its voice only.
  const gptFirst = aiRoute !== null && aiRoute.prefer === 'backup' && aiRoute.backups[0]?.id === 'openai';
  const aiRouteRef = useRef(aiRoute);
  aiRouteRef.current = aiRoute;
  // ChatGPT's voice also speaks when the chat was carried over from Gemini Live and ChatGPT can answer (it has a key, and is not out of credit).
  const openaiUsable = (aiRoute?.backups.some((b) => b.id === 'openai') ?? false) && !(aiRoute?.passedOver ?? []).some((p) => p.label === 'OpenAI' && (p.why === 'credit' || p.why === 'refused'));
  const speakWithOpenai = gptFirst || (liveFallback && openaiUsable);
  useEffect(() => {
    setTTSEngine(speakWithOpenai ? 'openai' : 'gemini', openaiVoiceName, gptFirst);
  }, [speakWithOpenai, openaiVoiceName, gptFirst]);
  const changeOpenaiVoice = useCallback((next: string) => {
    if (!isOpenAIVoice(next)) return;
    setOpenaiVoiceName(next);
    try {
      window.localStorage.setItem(OPENAI_VOICE_STORAGE_KEY, next);
    } catch {
      // Preference just won't persist.
    }
  }, []);
  /** Plays a sample in one of ChatGPT's voices; false when it could not (no key, no credit, no connection). */
  const previewOpenaiVoice = useCallback((voice: string) => previewCloudVoice('openai', voice, "Hi, I'm Eya. This is how I sound."), []);

  const gptTalkRef = useRef(false);
  const gptQuiet = useRef<QuietState>(freshQuiet(0));
  const startGptTalk = useCallback(async (): Promise<string> => {
    if (gptTalkRef.current) return 'ok';
    gptTalkRef.current = true;
    gptQuiet.current = freshQuiet(Date.now());
    setGptTalk(true);
    setState('listening');
    setTranscript('Listening…');
    return 'ok';
  }, []);
  const endGptTalk = useCallback(() => {
    if (!gptTalkRef.current) return;
    gptTalkRef.current = false;
    setGptTalk(false);
    setLiveFallback(false);
    setState((s) => (s === 'listening' ? 'idle' : s));
  }, []);
  // Ends itself after a quiet while — but never while she is answering or WORKING for the person (a request she is carrying out, a task she is keeping): they may
  // be silent for minutes, busy with their own work. After the work ends she waits two minutes for them (see talkIdle.ts).
  useEffect(() => {
    if (!gptTalk) return undefined;
    const t = window.setInterval(() => {
      const s = orbStateRef.current;
      const verdict = nextQuiet(gptQuiet.current, {
        now: Date.now(),
        working: s === 'working' || keepTalkOpen({ tasksOpen: tasksOpenRef.current, agentWorking: agentWorkingRef.current, together: togetherRef.current }),
        busy: s === 'speaking' || s === 'thinking',
      });
      gptQuiet.current = verdict.state;
      if (verdict.end) {
        endGptTalk();
        setTranscript('We stopped talking after a quiet while. Say "Hey Eya" to start again.');
      }
    }, 2000);
    return () => window.clearInterval(t);
  }, [gptTalk, endGptTalk]);
  /** Ends whichever conversation is going: Gemini Live's or ChatGPT's. */
  const endTalk = useCallback(() => {
    endGptTalk();
    conversation.stop('user');
  }, [endGptTalk, conversation]);

  /** The microphone switch. Off ends every kind of listening at once. */
  const setMic = useCallback(
    (on: boolean) => {
      setMicPref(on);
      micOnRef.current = on;
      keep('eya.mic', on ? 'on' : 'off');
      if (on) {
        setTranscript('');
        return;
      }
      micEpoch.current += 1;
      listener.stop();
      wakeUplink.reset();
      endTalk();
      setListening(false);
      setLevel(0);
      setState((s) => (s === 'listening' ? 'idle' : s));
      setTranscript('');
    },
    [listener, wakeUplink, endTalk],
  );

  const startTalk = useCallback(async (): Promise<string> => {
    if (!micAllowedRef.current) return 'The microphone is turned off for Eya. Turn it on in Settings → Permissions.';
    // Which way to talk follows the AI that is chosen (or can answer), decided from the freshest word on it: Gemini's live voice would answer
    // with Gemini whatever was chosen, and would only fail when Gemini cannot answer.
    // (the bar at the top always listens on this PC and does it on the screen: there, talking is just the microphone being on)
    if (barRef.current) {
      setMic(true);
      return 'ok';
    }
    const route = (await window.eya.getAiRoute().catch(() => null)) ?? aiRouteRef.current;
    if (talkWay(route) === 'hands-free') {
      if (route?.prefer !== 'backup') setLiveFallback(true);
      return startGptTalk();
    }
    if (conversation.active) return 'ok';
    let result = await conversation.start();
    // The live voice failed on the Gemini key it was given (its allowance, a refused key): with another key set up, try it on that one, at
    // most twice, before giving up on the live voice.
    while (!result.ok && result.reason !== 'Live voice needs a Gemini key.') {
      const another = await window.eya.reportLiveTrouble().catch(() => false);
      if (!another || !liveRetryAllowed(liveRetries.current, Date.now())) break;
      liveRetries.current.push(Date.now());
      result = await conversation.start();
    }
    if (result.ok) {
      setLiveFallback(false);
      return 'ok';
    }
    setTalk('off');
    setState('idle');
    setTranscript(result.reason);
    // Live voice cannot start (its limit, no connection): the chat still goes on, the other way.
    if (shouldCarryOn({ stop: 'start-failed', voiceOn: voiceOnRef.current, canHear: canHearRef.current, alreadyTalking: gptTalkRef.current })) {
      carryOnRef.current('start-failed');
      return 'ok';
    }
    return result.reason;
  }, [conversation, startGptTalk, setMic]);

  restartLiveRef.current = () => void startTalk();

  // Carrying the chat over from Gemini Live to the other way of talking: heard on this PC, answered by the next AI that can (ChatGPT when it
  // is set up), spoken in an AI voice, with the conversation so far sent along so nothing has to be said again.
  carryOnRef.current = (stop) => {
    if (!shouldCarryOn({ stop, voiceOn: voiceOnRef.current, canHear: canHearRef.current, alreadyTalking: gptTalkRef.current })) return;
    setLiveFallback(true);
    void startGptTalk().then(() => {
      const line = carryOnLine(stop);
      setTranscript(line);
      // The microphone is paused while she speaks, but that starts with "thinking" and there is none here: pause it before the first
      // word, or her own voice is heard as the person's and answered.
      setState('speaking');
      void speakPreview(line)
        .catch(() => undefined)
        .finally(() => setState((s) => (s === 'speaking' ? 'listening' : s)));
    });
  };

  useEffect(() => {
    conversation.setBargeIn(interruptOn);
  }, [interruptOn, conversation]);

  const toggleInterrupt = useCallback(() => {
    const next = !interruptOn;
    setInterruptOn(next);
    try {
      window.localStorage.setItem(INTERRUPT_STORAGE_KEY, next ? 'on' : 'off');
    } catch {
      // The choice still applies for this session.
    }
  }, [interruptOn]);

  const toggleMic = useCallback(() => setMic(!micOnRef.current), [setMic]);

  const toggleTalk = useCallback(() => {
    if (barRef.current) toggleMic();
    else if (talk === 'off' && !gptTalk) void startTalk();
    else endTalk();
  }, [talk, gptTalk, startTalk, endTalk, toggleMic]);

  // Acoustic wake word: "hey Eya" is recognized as sound on this PC (a small
  // keyword-spotting model), not by waiting for a whole utterance to be
  // transcribed. Falls back to noticing the name in transcribed text (below)
  // if the model could not be loaded.
  useEffect(() => {
    return window.eya.onWakeDetected((which) => {
      if (talk !== 'off' || gptTalkRef.current || !voiceOn) return;
      console.info(`[eya] wake word heard (${which}); opening a live conversation`);
      void startTalk();
    });
  }, [talk, voiceOn, startTalk]);

  useEffect(() => {
    // (as the bar, a microphone that is on is already listening to the person: no wake word is needed)
    const active = wakeAvailable && micOn && micAllowed && win.mode !== 'bar' && talk === 'off' && !gptTalk;
    listener.setWakeSink(active ? (chunk, rate) => wakeUplink.push(chunk, rate) : null);
    if (!active) wakeUplink.reset();
  }, [wakeAvailable, micOn, micAllowed, win.mode, talk, gptTalk, listener, wakeUplink]);

  // Load on-device speech recognition in the background. Until it is ready
  // (first run downloads the model), speech goes to the cloud instead.
  useEffect(() => {
    const off = localStt.onState((state, detail) => {
      setSttState(state);
      if (detail !== undefined) console.info(`[eya] speech model: ${state}, ${detail}`);
    });
    if (micAllowed && micOn) localStt.start();
    if (import.meta.env.DEV) {
      window.__eyaDebug = {
        transcribeLocal: (samples) => localStt.transcribe(samples),
        sttState: () => localStt.state,
        startTalk: () => startTalk(),
        stopTalk: () => endTalk(),
        setBargeIn: (on) => setInterruptOn(on),
        micLevels: () => levelLog.current.slice(),
        talkActive: () => conversation.active,
        // Runs a spoken clip through the same handler the microphone uses.
        hearUtterance: (samples16k) => hearRef.current?.(samples16k) ?? Promise.resolve(),
        // Feeds microphone-style audio into the conversation, as if spoken.
        pushMic: (samples16k) => {
          for (let i = 0; i < samples16k.length; i += 128) {
            micSink.current?.(samples16k.subarray(i, i + 128), 16_000);
          }
        },
        // Feeds 16kHz audio straight to the wake-word model, bypassing capture.
        pushWakeAudio: (samples16k) => window.eya.sendWakeAudio(samples16k),
        previewMemory: (snapshot) => setMemory(snapshot as MemorySnapshot),
        seedThread: (lines) => setThread((t) => lines.reduce((acc, l) => addMessage(acc, l.who, l.text, 'live'), t)),
        gptTalkActive: () => gptTalkRef.current,
      };
    }
    return off;
  }, [localStt, startTalk, conversation, micAllowed, micOn]);

  useEffect(() => {
    initRendererTTS(
      () => {
        setTtsBusy(true);
        setState('speaking');
      },
      () => {
        setTtsBusy(false);
        setState((s) => (s === 'speaking' ? 'idle' : s));
      },
    );
  }, []);

  useEffect(() => {
    const offState = window.eya.onSetOrbState((s) => setState(s));
    const offStatus = window.eya.onStatus((s) => setProviderStatus(s));
    const offUpdate = window.eya.onAgentUpdate((update) => {
      setState(update.state);
      if (update.state === 'working') {
        agentRequest.current = update.requestId;
        setAgent((a) => ({ working: true, message: update.message ?? a.message }));
      } else if (update.state !== 'thinking' && update.requestId === agentRequest.current) {
        agentRequest.current = '';
        setAgent((a) => (a.working ? { working: false, message: '' } : a));
      }
      if (update.partial !== undefined) {
        setStreaming(update.partial);
        setTranscript(update.partial);
      } else if (update.state !== 'thinking') setStreaming('');
      if (update.message !== undefined) setTranscript(update.message);
    });
    return () => {
      offState();
      offStatus();
      offUpdate();
    };
  }, []);

  /**
   * Stop. The engine ends the request in this moment and the answer ("Okay, I stopped.") comes straight back; the voice is silenced. If for some reason the
   * box is still showing that she is working a moment later, it is released here anyway: pressing Stop must never leave it waiting.
   */
  const stopAll = useCallback((): void => {
    void window.eya.stopAll().catch(() => 0);
    stopSpeaking();
    setStreaming('');
    window.setTimeout(() => {
      if (stateNow.current !== 'thinking' && stateNow.current !== 'working' && stateNow.current !== 'speaking') return;
      agentRequest.current = '';
      setAgent({ working: false, message: '' });
      setStreaming('');
      setState('idle');
    }, 1200);
  }, []);

  stopAllRef.current = stopAll;

  const submitText = useCallback(async (text: string, attachments?: readonly AttachmentRef[], options?: { readonly agent?: boolean; readonly voice?: boolean }) => {
    const t = text.trim();
    if (t.length === 0) return;
    // "Stop" typed or said while she is at it ends it at once, rather than being one more request.
    if (barRef.current && isStopWords(t) && (inFlight.current.size > 0 || ttsBusyRef.current)) {
      stopAllRef.current();
      return;
    }
    // (the same words while they are still being done: a double press, or a sentence heard twice)
    if (inFlight.current.has(t.toLowerCase())) return;
    inFlight.current.add(t.toLowerCase());
    setPending((n) => n + 1);
    const source = options?.voice === true ? 'voice' : 'text';
    const said = options?.voice === true ? 'voice' : 'typed';
    setTranscript(`" ${t} "`);
    if (source === 'text') lastTyped.current = { text: t, at: Date.now() };
    const files = attachments ?? [];
    setThread((th) => addMessage(th, 'user', t, said, Date.now(), files.map((a) => ({ name: a.name, kind: a.kind, size: a.size }))));
    const requestId = randomId();
    latestRequest.current = requestId;
    const finished = (): void => {
      if (agentRequest.current !== requestId) return;
      agentRequest.current = '';
      setAgent((a) => (a.working ? { working: false, message: '' } : a));
    };
    try {
      const result: AgentResult = await window.eya.submit({
        text: t,
        source,
        requestId,
        ...(files.length > 0 ? { attachments: files } : {}),
        // (typed in the app: as chat or as a task by the Agent button; the quick panel and "do it again" are tasks; the bar works the screen)
        mode: barRef.current ? ('computer' as const) : options?.agent === true || agentModeRef.current ? ('agent' as const) : ('chat' as const),
        ...historyFor(t),
      });
      finished();
      if (latestRequest.current === requestId) setStreaming('');
      setChoices(result.choices !== undefined ? { text: result.spoken.trim(), list: result.choices } : null);
      setTranscript(result.spoken);
      lastReply.current = result.spoken;
      setThread((th) => addMessage(th, 'eya', result.spoken, said, Date.now(), undefined, result.suggestAgent === true, result.tokens));
    } catch (err) {
      finished();
      const message = err instanceof Error ? err.message : String(err);
      if (latestRequest.current === requestId) {
        setStreaming('');
        setTranscript(message);
        setState('error');
      }
      setThread((th) => addMessage(th, 'eya', message, said));
    } finally {
      inFlight.current.delete(t.toLowerCase());
      setPending((n) => n - 1);
    }
  }, []);
  // Yes, No or Continue pressed on a floating note is the same as typing it.
  useEffect(() => window.eya.onNoteAnswer?.((words) => void submitText(words)), [submitText]);
  const noteTyping = useCallback((draft: string) => {
    typing.current = { draft, at: Date.now() };
  }, []);

  const submitUtterance = useCallback(async (audio: LiveAudio) => {
    const epoch = micEpoch.current;
    /** The microphone has been switched off since this was said: nothing of it is used. */
    const gone = (): boolean => epoch !== micEpoch.current;
    if (audio.echo === true) {
      console.info('[eya] heard only the speakers; ignored');
      setState((s) => (s === 'listening' ? 'idle' : s));
      return;
    }
    const quiet = (): void => {
      setState((s) => (s === 'listening' ? 'idle' : s));
    };
    const showResult = (result: AgentResult): void => {
      // Noise that produced no words comes back with nothing to say.
      setTranscript(result.spoken.length > 0 ? result.spoken : '');
      setThread((th) => addMessage(th, 'eya', result.spoken, 'voice', Date.now(), undefined, false, result.tokens));
    };
    try {
      // 1. On this PC: no request, no quota, no network round trip.
      const started = performance.now();
      const text = await localStt.transcribe(audio.samples16k);
      if (gone()) return;
      if (text !== null) {
        console.info(`[eya] heard on this PC in ${Math.round(performance.now() - started)}ms: "${text}"`);
        if (text.length === 0 || isNoise(text)) return quiet();
        if (isHerOwnVoice(text, recentlySpoken())) {
          console.info('[eya] that was her own voice; ignored');
          return quiet();
        }
        // A longer sentence heard while something was playing: are these the words the speakers were saying?
        if (audio.speakers16k !== undefined && text.split(/\s+/).length > 4) {
          const theirs = await localStt.transcribe(audio.speakers16k);
          if (gone()) return;
          if (theirs !== null && isFromSpeakers(text, theirs)) {
            console.info(`[eya] those were the speakers' words ("${theirs}"); ignored`);
            return quiet();
          }
        }
        // As the bar: a microphone that is on is listening to the person, and what they say is done on the screen.
        if (barRef.current) {
          const words = withoutName(text);
          quiet();
          if (words === '') {
            setTranscript('Yes?');
            return;
          }
          // "Stop" ends whatever she is doing or saying (also right after being talked over). Only when she is waiting for an answer and doing
          // nothing is "cancel" that answer.
          if (isStopWords(words) && (inFlight.current.size > 0 || ttsBusyRef.current || !lastReply.current.trim().endsWith('?'))) {
            stopAllRef.current();
            return;
          }
          if (isTyping(typing.current.draft, typing.current.at, Date.now())) {
            console.info('[eya] not acted on while you are typing');
            return;
          }
          void submitText(words, undefined, { voice: true });
          return;
        }
        // Just calling her by name ("Hey Eya") opens a live conversation.
        if (isConversationTrigger(text)) {
          console.info('[eya] called by name; opening a live conversation');
          await startTalk();
          return;
        }
        setTranscript(`Heard: "${text}"`);
        setThread((th) => addMessage(th, 'user', text, 'voice'));
        // In a conversation with ChatGPT everything said to her is meant for her (so she answers questions too); "thanks" or "bye" ends it.
        const chatting = gptTalkRef.current;
        if (chatting && END_TALK_WORDS.test(text)) {
          endGptTalk();
          setState('idle');
          setTranscript('Okay.');
          void speakPreview('Okay.');
          return;
        }
        if (chatting) gptQuiet.current = personSpoke(gptQuiet.current, Date.now());
        setState('thinking');
        showResult(await window.eya.submit({ text, source: 'voice', requestId: randomId(), ...(chatting ? {} : { live: true }), ...historyFor(text) }));
        if (chatting) gptQuiet.current = answered(gptQuiet.current, Date.now());
        return;
      }

      // 2. Not ready or failed: have Gemini transcribe it instead.
      if (barRef.current) return quiet();
      setState('thinking');
      showResult(
        await window.eya.submitAudio({
          requestId: randomId(),
          audioBase64: bytesToBase64(encodeWavPcm16(audio.samples16k, TARGET_RATE)),
          mimeType: 'audio/wav',
          live: true,
        }),
      );
    } catch (err) {
      console.error('[eya] could not process speech', err instanceof Error ? err.message : String(err));
      setTranscript(err instanceof Error ? err.message : String(err));
      setState('error');
    }
  }, [localStt, startTalk, endGptTalk, submitText]);

  useEffect(() => {
    hearRef.current = (samples16k) => submitUtterance({ samples16k, durationMs: (samples16k.length / 16) });
  }, [submitUtterance]);

  // Voice = listening + speaking. One switch controls both.
  const canTranscribe = providerStatus?.ai === 'gemini' && providerStatus.aiReady;

  useEffect(() => {
    setTTSMuted(!voiceOn);
    // (the older screens' live conversation speaks by itself, so it ends with the voice; the bar's listening does not)
    if (!voiceOn && !barRef.current) conversation.stop('user');
    if (!voiceOn) setState((s) => (s === 'speaking' ? 'idle' : s));
  }, [voiceOn, conversation]);

  useEffect(() => {
    setTTSPick(pickedVoice ?? DEFAULT_VOICE_PICK, pickedVoice !== null);
    // (a live conversation speaks with the Gemini voice of the same woman or man)
    if (pickedVoice !== null) setVoiceName(voicePick(voicePick(pickedVoice).gender === 'male' ? 'man' : 'woman').voice);
  }, [pickedVoice]);

  const changeVoicePick = useCallback((next: string) => {
    const id = voicePick(next).id;
    setPickedVoice(id);
    setTTSPick(id, true);
    try {
      window.localStorage.setItem(VOICE_PICK_STORAGE_KEY, id);
    } catch {
      // Preference just won't persist.
    }
    void speakPreview('Hi! This is how I sound. Tell me what you need.');
  }, []);

  const changeVoiceName = useCallback((next: string) => {
    setVoiceName(next);
    try {
      window.localStorage.setItem(VOICE_NAME_STORAGE_KEY, next);
    } catch {
      // Preference just won't persist.
    }
    void previewCloudVoice('gemini', next, "Hi, I'm Eya. This is how I sound.");
  }, []);

  // Listen whenever anything can turn speech into text: on this PC (works even
  // when Gemini is out of quota, for simple commands) or via Gemini.
  const canHear = canTranscribe || sttState === 'ready';
  canHearRef.current = canHear;

  useEffect(() => {
    if (!micOn || !canHear || !micAllowed) return undefined;
    let current = true;
    void listener
      .start({
        onSpeechStart: () => {
          localStt.hold();
          setState((s) => (s === 'idle' ? 'listening' : s));
        },
        onDiscard: () => {
          setState((s) => (s === 'listening' ? 'idle' : s));
        },
        onBargeIn: () => {
          console.info('[eya] talked over: she stops to listen');
          listener.setSpeaking(false);
          stopSpeaking();
          setTtsBusy(false);
          setState((s) => (s === 'speaking' ? 'listening' : s));
        },
        onUtterance: (audio) => void submitUtterance(audio),
        onLevel: (l) => {
          setLevel(l);
          if (import.meta.env.DEV) {
            levelLog.current.push([performance.now(), l]);
            if (levelLog.current.length > 3000) levelLog.current.splice(0, 1000);
          }
        },
        onError: (msg) => {
          console.error('[eya] voice listening error', msg);
          setListening(false);
          setLevel(0);
          setTranscript(`Voice stopped: ${msg}`);
        },
      })
      .then((ok) => {
        if (current) setListening(ok);
      });
    return () => {
      current = false;
      listener.stop();
      setListening(false);
      setLevel(0);
    };
  }, [micOn, canHear, micAllowed, listener, submitUtterance, localStt]);

  // With her own voice taken out of the microphone (the speakers' sound is known), she can be talked over, and told "stop" while she works.
  // Without that she does not listen while she talks, or her own voice would be taken for a command.
  useEffect(() => {
    const talkingNow = ttsBusy || state === 'speaking';
    const working = !barRef.current && !gptTalk && (state === 'thinking' || state === 'working');
    // (only while she can be heard is a sound "talking over her"; before that it is heard like any other)
    listener.setSpeaking(talkingNow && !voiceComing);
    listener.setPaused(working || (talkingNow && !listener.cancelsEcho()));
  }, [ttsBusy, state, gptTalk, listening, listener, voiceComing]);

  /** Whether she speaks aloud. The microphone is not touched. */
  const toggleSpeak = useCallback(() => {
    const next = !voiceOn;
    setVoiceOn(next);
    keep(VOICE_STORAGE_KEY, next ? 'on' : 'off');
  }, [voiceOn]);

  /** The older screens' one "Voice" switch: hearing and speaking together. */
  const toggleVoice = useCallback(() => {
    const next = !voiceOn;
    setVoiceOn(next);
    keep(VOICE_STORAGE_KEY, next ? 'on' : 'off');
    setMic(next);
    if (!next) {
      setState((s) => (s === 'listening' || s === 'speaking' ? 'idle' : s));
      setTranscript('Voice is off.');
    } else {
      setTranscript('');
    }
  }, [voiceOn, setMic]);

  // Clicking the bubble opens the quick assistant (and, like tapping a phone assistant, starts a live conversation if that is switched on);
  // clicking it again puts it away.
  const onBubbleClick = useCallback(() => {
    if (win.mode !== 'bubble') {
      // Tapping the bubble again is "stop": it ends the conversation the first tap started, as well as putting the panel away.
      if (talk !== 'off' || gptTalk) endTalk();
      window.eya.setWindowMode('bubble');
      return;
    }
    window.eya.setWindowMode('assistant');
    if (settings?.settings.tapToTalk !== false && voiceOn && talk === 'off' && !gptTalk && canHear) void startTalk();
  }, [win.mode, settings, voiceOn, talk, gptTalk, canHear, startTalk, endTalk]);

  // Escape puts the quick assistant away. (Not the full app, and not while typing in a box: those use Escape to cancel an edit.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || win.mode !== 'assistant') return;
      const target = e.target instanceof HTMLElement ? e.target.tagName : '';
      if (target === 'INPUT' || target === 'SELECT' || target === 'TEXTAREA') return;
      window.eya.setWindowMode('bubble');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [win.mode]);

  // ---- looking at the screen together
  const voiceOnRef = useRef(voiceOn);
  voiceOnRef.current = voiceOn;

  // Eya has something to say about a task nobody has said yet (a step that finished late, a question that is now waiting for their yes).
  // In a live conversation the model is told, so it says it in its own voice and waits for their answer; otherwise she says it herself.
  useEffect(
    () =>
      window.eya.onTasksSay((say) => {
        void (async () => {
          // What someone in a live chat said for the person: it is in the chat with Eya at once (with the number hidden), whatever happens to the voice.
          if (say.kind === 'relay' || say.kind === 'live') setThread((t) => addMessage(t, 'eya', say.display ?? say.text, 'typed'));
          const deadline = Date.now() + 20_000;
          while (Date.now() < deadline && (orbStateRef.current === 'speaking' || orbStateRef.current === 'working')) {
            await new Promise<void>((resolve) => setTimeout(resolve, 300));
          }
          if (talkRef.current === 'on') {
            const line =
              say.kind === 'together'
                ? togetherNote(say.text)
                : say.kind === 'live'
                  ? liveNote(say.text)
                  : say.kind === 'relay'
                ? `[Eya's note] Tell the user this now, clearly, in a friendly voice, in words close to these: "${say.text}" Then wait. If the user tells you what to answer, call quick_command with exactly what they say (for example "tell them I will call at 6") so it is sent in that chat. Do not answer for them.`
                : say.kind === 'ask'
                ? `[Eya's note] The step you started has finished, and it asks the user this: "${say.text}" Ask the user exactly that in your own words, wait for THEIR answer, then call quick_command again so it is carried out. Never answer it for them.`
                : say.kind === 'done'
                  ? `[Eya's note] The step that was taking long has finished: "${say.text}" Tell the user in a few words.`
                  : `[Eya's note] Tell the user in a few words: ${say.text}`;
            if (conversation.tell(line)) return;
          }
          if (voiceOnRef.current && say.text.trim() !== '') await speakPreview(say.text).catch(() => undefined);
        })();
      }),
    [conversation],
  );
  // TOGETHER: when the person sits with Eya in a live chat, her microphone is switched on (if it is not already) and the voice model is told once how to be beside them.
  const rulesTold = useRef(false);
  const wasTogether = useRef(false);
  useEffect(() => {
    if (!togetherNow) {
      wasTogether.current = false;
      rulesTold.current = false;
      return;
    }
    if (!wasTogether.current) {
      wasTogether.current = true;
      if (talkRef.current === 'off' && !gptTalkRef.current) {
        if (voiceOnRef.current && canHearRef.current) {
          // (when the live voice cannot start, the person is told why: they must not think she is listening)
          void startTalk().then((status) => {
            if (status !== 'ok') setTranscript(`Together mode is on, but I could not switch the microphone on: ${status}`);
          });
        } else {
          setTranscript('Together mode is on, but your microphone is off, so I cannot hear you. Turn voice on, or type what to send.');
        }
      }
    }
  }, [togetherNow, startTalk]);
  useEffect(() => {
    if (talk === 'on' && togetherNow && !rulesTold.current && conversation.tell(TOGETHER_RULES)) rulesTold.current = true;
  }, [talk, togetherNow, conversation]);
  // LIVE ASSISTANT: a task the person TYPED has begun to work in a browser. The one microphone comes on by itself (if voice is on and she can hear), and the voice model is told what they asked and
  // how to be beside them; when the page needs the person (a QR code to scan, a sign-in), it is told that too. Nothing here decides or does anything for the person.
  const assistGoal = useRef('');
  const blockerTold = useRef('');
  const pendingLiveNote = useRef<string | null>(null);
  const liveRulesTold = useRef(false);
  const ownerNameNow = settings?.info.userName ?? '';
  useEffect(() => {
    const p = browserPanel;
    if (p === null) return;
    const active = p.status === 'working' || p.status === 'waiting_you';
    if (p.status === 'done' || p.status === 'idle') assistGoal.current = '';
    if (active && p.goal !== '' && p.goal !== assistGoal.current) {
      assistGoal.current = p.goal;
      if (settings?.settings.talkWhileWorking !== false && isTypedGoal(p.goal, lastTyped.current, Date.now())) {
        const note = typedTaskNote(ownerNameNow, p.goal);
        if (talkRef.current === 'on') {
          conversation.tell(note);
        } else if (shouldStartLiveAssist({ enabled: true, voiceOn: voiceOnRef.current && micAllowedRef.current, canHear: canHearRef.current, talk: talkRef.current, handsFree: gptTalkRef.current })) {
          pendingLiveNote.current = note;
          void startTalk();
        }
      }
    }
    // (the page needs the person: said once for each thing it needs)
    const blocker = p.status === 'waiting_you' && p.blockers.length > 0 ? (p.blockers[p.blockers.length - 1] ?? '') : '';
    if (blocker === '') {
      blockerTold.current = '';
    } else if (blocker !== blockerTold.current) {
      blockerTold.current = blocker;
      if (settings?.settings.talkWhileWorking !== false && talkRef.current === 'on' && isTypedGoal(p.goal, lastTyped.current, Date.now(), TYPED_LONG_WINDOW_MS)) conversation.tell(blockerNote(ownerNameNow, blocker));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browserPanel]);
  useEffect(() => {
    if (talk !== 'on') {
      liveRulesTold.current = false;
      return;
    }
    if (settings?.settings.talkWhileWorking === false) return;
    if (!liveRulesTold.current && conversation.tell(LIVE_ASSIST_RULES)) liveRulesTold.current = true;
    const note = pendingLiveNote.current;
    if (liveRulesTold.current && note !== null && conversation.tell(note)) pendingLiveNote.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [talk, conversation]);
  const frameRef = useRef<ScreenFrame | null>(null);
  frameRef.current = frame;

  // While a live conversation is going and the screen is shared, it sees what the user sees: every new picture goes to it, and one goes
  // the moment the conversation starts (the screen may not have changed since).
  useEffect(() => {
    if (frame !== null && !frame.localOnly) conversation.sendScreenFrame(frame.jpeg);
  }, [frame, conversation]);
  useEffect(() => {
    if (talk === 'on' && frameRef.current !== null && !frameRef.current.localOnly) conversation.sendScreenFrame(frameRef.current.jpeg);
  }, [talk, conversation]);

  // Talking about the screen counts as being here, so sharing does not switch itself off for being idle.
  const lastTouch = useRef(0);
  useEffect(() => {
    if (!share.active || talk !== 'on') return;
    const now = Date.now();
    if (now - lastTouch.current > 20_000) {
      lastTouch.current = now;
      window.eya.touchScreenShare();
    }
  }, [thread, share.active, talk]);

  const askScreen = useCallback((request: ScreenAskRequest) => {
    const labels: Record<ScreenAskRequest['mode'], string> = { analyze: "What's on my screen?", explain: 'Explain what is on my screen.', next: 'What should I do next?', ask: '' };
    const question = request.question?.trim() || labels[request.mode];
    setScreenAsk({ phase: 'working', question, answer: '', error: '', note: '' });
    setThread((t) => addMessage(t, 'user', question, 'typed'));
    const failed = (error: string): void => {
      setScreenAsk({ phase: 'error', question, answer: '', error, note: '' });
      setThread((t) => addMessage(t, 'eya', error, 'typed'));
    };
    window.eya
      .askAboutScreen(request)
      .then((r) => {
        if (!r.ok || r.answer === undefined) return failed(r.error ?? "I couldn't read the screen just now.");
        setScreenAsk({ phase: 'done', question, answer: r.answer, error: '', note: '' });
        setThread((t) => addMessage(t, 'eya', r.answer ?? '', 'typed'));
        // Read it aloud unless voice is off, or a live conversation is already talking.
        if (voiceOnRef.current && talkRef.current === 'off') void speakPreview(r.answer);
      })
      .catch(() => failed("I couldn't reach the screen reader just now."));
  }, []);
  const captureScreen = useCallback(() => {
    setScreenAsk((a) => ({ ...a, note: 'Saving a picture…' }));
    void window.eya
      .captureScreen()
      .then((r) => setScreenAsk((a) => ({ ...a, note: r.message })))
      .catch(() => setScreenAsk((a) => ({ ...a, note: "I couldn't save a picture." })));
  }, []);
  const speakText = useCallback((text: string) => {
    if (voiceOnRef.current && talkRef.current === 'off' && text.trim() !== '') void speakPreview(text);
  }, []);
  const speakAnswer = useCallback(() => {
    if (screenAsk.answer !== '') void speakPreview(screenAsk.answer);
  }, [screenAsk.answer]);

  const chats = useChatHistory({ thread, setThread, keep: settings?.settings.keepChats !== false, busy: state === 'thinking' || state === 'working' });
  // Before the person has answered the first-start question, the only thing to open is that question.
  useEffect(() => {
    if (access?.decided === false && win.mode === 'assistant') window.eya.setWindowMode('app');
  }, [access, win.mode]);

  const control: EyaControl = {
    access,
    changeAccess,
    state,
    statusText: statusLine({ state, talk: talk !== 'off' ? talk : gptTalk ? 'on' : 'off', voiceOn, listening, wakeReady: wakeAvailable }),
    talk: win.mode === 'bar' ? (micOn && micAllowed ? 'on' : 'off') : talk !== 'off' ? talk : gptTalk ? 'on' : 'off',
    voiceOn,
    micOn,
    toggleMic,
    toggleSpeak,
    pending,
    queued,
    choices,
    noteTyping,
    listening,
    wakeReady: wakeAvailable,
    level,
    sttState,
    interruptOn,
    voiceName,
    voiceEngine: gptFirst ? 'openai' : 'gemini',
    openaiVoice: openaiVoiceName,
    changeOpenaiVoice,
    previewOpenaiVoice,
    providerStatus,
    transcript,
    thread: thread.messages,
    chats,
    agent,
    comm,
    plugins,
    liveChat,
    memory,
    settings,
    activity,
    share,
    frame,
    screenAsk,
    submit: submitText,
    stopAll,
    agentMode,
    setAgentMode,
    toggleTalk,
    toggleVoice,
    toggleInterrupt,
    changeVoiceName,
    voicePick: pickedVoice ?? DEFAULT_VOICE_PICK,
    changeVoicePick,
    changeComm,
    changePlugin,
    liveChatAct,
    actOnMemory,
    changeSettings,
    geminiKey,
    saveGeminiKey,
    removeGeminiKey,
    browserPanel,
    browserAct,
    setBrowserView,
    geminiKeys,
    addGeminiKeys,
    removeGeminiKeyEntry,
    testGeminiKeyEntry,
    tasks,
    actOnTasks,
    taskBoard,
    actOnTaskBoard,
    backupAi,
    aiRoute,
    chooseAi,
    chatgptPlan,
    connectChatGpt,
    cancelChatGpt,
    disconnectChatGpt,
    changeChatGptPlan,
    openChatGptUsage,
    localAi,
    refreshLocalAi,
    setLocalModel,
    streaming,
    saveBackupAi,
    removeBackupAi,
    testBackupAi,
    aiUsage,
    refreshAiUsage,
    writing,
    setWriting,
    checkWriting,
    actOnActivity,
    setWindowMode,
    maximized: win.maximized === true,
    toggleMaximize: () => window.eya.toggleMaximize(),
    startShare,
    stopShare,
    askScreen,
    captureScreen,
    speakAnswer,
    speakText,
    quit: () => window.eya.quitApp(),
    relaunch: () => window.eya.relaunchApp(),
  };

  // Anything that moves — the bubble while she listens, thinks, works or speaks, a conversation in progress, an offer waiting, the screen
  // being shared — holds the page's motion clock; when nothing does, nothing runs and the whole page is still.
  useMotion(state !== 'idle' || talk !== 'off' || memory?.suggestion != null || share.active);

  return (
    <div className="app" data-mode={win.mode} data-anchor={win.anchor}>
      {win.mode === 'assistant' && <AssistantPanel c={control} />}
      {win.mode === 'app' && (access?.decided === false ? <SetupScreen c={control} onAllow={changeAccess} /> : <AppShell c={control} request={pageRequest} />)}
      {win.mode === 'bar' && <EyaBar c={control} focusRequest={barFocus} />}
      {/* (not before the window has said what shape it is: in the bar's larger window a bubble would flash in the middle of the screen) */}
      {modeKnown && (win.mode === 'bubble' || win.mode === 'assistant') && (
        <Bubble
          state={state}
          live={listening}
          open={win.mode === 'assistant'}
          chatsOn={comm?.enabled === true}
          offer={memory?.suggestion != null}
          sharing={share.active}
          onClick={onBubbleClick}
        />
      )}
    </div>
  );
}
