import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { IpcChannels } from '../shared/ipcContract';
import type {
  AudioRequest,
  CommunicationAccessState,
  ActivitySnapshot,
  EyaBridge,
  MemorySnapshot,
  ScreenFrame,
  ScreenShareStatus,
  SettingsSnapshot,
  WindowModeState,
  WritingState,
  StatusMessage,
  TTSChunkMessage,
  TTSPrefetchMessage,
  TTSSpeakMessage,
  TTSStreamEndMessage,
  WakeDetection,
} from '../shared/ipcContract';
import type { AgentRequest, AgentUpdate, OrbState } from '../shared/types';
import type { PluginsSnapshot } from '../shared/plugins';
import type { LiveChatView } from '../shared/liveChat';

const bridge: EyaBridge = {
  submit: (request: AgentRequest) => ipcRenderer.invoke(IpcChannels.submitAgentRequest, request),
  stopAll: () => ipcRenderer.invoke(IpcChannels.stopRequests),
  submitAudio: (request: AudioRequest) => ipcRenderer.invoke(IpcChannels.submitAudioRequest, request),
  onAgentUpdate: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, u: AgentUpdate) => cb(u);
    ipcRenderer.on(IpcChannels.agentUpdate, listener);
    return () => ipcRenderer.off(IpcChannels.agentUpdate, listener);
  },
  onSetOrbState: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, s: OrbState) => cb(s);
    ipcRenderer.on(IpcChannels.setOrbState, listener);
    return () => ipcRenderer.off(IpcChannels.setOrbState, listener);
  },
  onStatus: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, s: StatusMessage) => cb(s);
    ipcRenderer.on(IpcChannels.status, listener);
    return () => ipcRenderer.off(IpcChannels.status, listener);
  },
  onTTSSpeak: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, m: TTSSpeakMessage) => cb(m);
    ipcRenderer.on(IpcChannels.ttsSpeak, listener);
    return () => ipcRenderer.off(IpcChannels.ttsSpeak, listener);
  },
  onTTSPrefetch: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, m: TTSPrefetchMessage) => cb(m);
    ipcRenderer.on(IpcChannels.ttsPrefetch, listener);
    return () => ipcRenderer.off(IpcChannels.ttsPrefetch, listener);
  },
  getLiveConfig: (voice, recent) => ipcRenderer.invoke(IpcChannels.liveConfig, voice, recent),
  runLiveTool: (request) => ipcRenderer.invoke(IpcChannels.liveToolCall, request),
  wakeAvailable: () => ipcRenderer.invoke(IpcChannels.wakeAvailable),
  sendWakeAudio: (samples16k) => ipcRenderer.send(IpcChannels.wakeAudioChunk, samples16k),
  onWakeDetected: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, which: WakeDetection) => cb(which);
    ipcRenderer.on(IpcChannels.wakeDetected, listener);
    return () => ipcRenderer.off(IpcChannels.wakeDetected, listener);
  },
  startTTSStream: (request) => ipcRenderer.invoke(IpcChannels.ttsStream, request),
  cancelTTSStream: (streamId) => ipcRenderer.send(IpcChannels.ttsStreamCancel, streamId),
  onTTSChunk: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, m: TTSChunkMessage) => cb(m);
    ipcRenderer.on(IpcChannels.ttsChunk, listener);
    return () => ipcRenderer.off(IpcChannels.ttsChunk, listener);
  },
  onTTSStreamEnd: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, m: TTSStreamEndMessage) => cb(m);
    ipcRenderer.on(IpcChannels.ttsStreamEnd, listener);
    return () => ipcRenderer.off(IpcChannels.ttsStreamEnd, listener);
  },
  onTTSStop: (cb) => {
    const listener = () => cb();
    ipcRenderer.on(IpcChannels.ttsStop, listener);
    return () => ipcRenderer.off(IpcChannels.ttsStop, listener);
  },
  ttsDone: (utteranceId: string) => ipcRenderer.send(IpcChannels.ttsDone, utteranceId),
  ttsReady: () => ipcRenderer.send(IpcChannels.ttsReady),
  getCommunicationAccess: () => ipcRenderer.invoke(IpcChannels.getCommunicationAccess),
  setCommunicationAccess: (change) => ipcRenderer.invoke(IpcChannels.setCommunicationAccess, change),
  onCommunicationAccessChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, s: CommunicationAccessState) => cb(s);
    ipcRenderer.on(IpcChannels.communicationAccessChanged, listener);
    return () => ipcRenderer.off(IpcChannels.communicationAccessChanged, listener);
  },
  getPlugins: () => ipcRenderer.invoke(IpcChannels.getPlugins),
  changePlugin: (change) => ipcRenderer.invoke(IpcChannels.changePlugin, change),
  onPluginsChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, s: PluginsSnapshot) => cb(s);
    ipcRenderer.on(IpcChannels.pluginsChanged, listener);
    return () => ipcRenderer.off(IpcChannels.pluginsChanged, listener);
  },
  getLiveChat: () => ipcRenderer.invoke(IpcChannels.getLiveChat),
  liveChatAction: (request) => ipcRenderer.invoke(IpcChannels.liveChatAction, request),
  onLiveChatChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, v: LiveChatView) => cb(v);
    ipcRenderer.on(IpcChannels.liveChatChanged, listener);
    return () => ipcRenderer.off(IpcChannels.liveChatChanged, listener);
  },
  getMemory: () => ipcRenderer.invoke(IpcChannels.memoryGet),
  actOnMemory: (action) => ipcRenderer.invoke(IpcChannels.memoryAct, action),
  onMemoryChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, s: MemorySnapshot) => cb(s);
    ipcRenderer.on(IpcChannels.memoryChanged, listener);
    return () => ipcRenderer.off(IpcChannels.memoryChanged, listener);
  },
  onMemorySuggestion: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, text: string) => cb(text);
    ipcRenderer.on(IpcChannels.memorySuggestion, listener);
    return () => ipcRenderer.off(IpcChannels.memorySuggestion, listener);
  },
  setWindowMode: (mode) => ipcRenderer.send(IpcChannels.windowSetMode, mode),
  toggleMaximize: () => ipcRenderer.send(IpcChannels.windowMaximize),
  getWindowMode: () => ipcRenderer.invoke(IpcChannels.windowGetMode),
  setBarShape: (rects) => ipcRenderer.send(IpcChannels.windowBarShape, rects),
  takeKeyboard: (typing) => ipcRenderer.send(IpcChannels.windowBarType, typing),
  leaveKeyboard: () => ipcRenderer.send(IpcChannels.windowBarLeave),
  onWaitingJobs: (listener) => {
    const handler = (_evt: unknown, jobs: readonly string[]): void => listener(jobs);
    ipcRenderer.on(IpcChannels.computerWaiting, handler);
    return () => ipcRenderer.off(IpcChannels.computerWaiting, handler);
  },
  onWindowMode: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, s: WindowModeState) => cb(s);
    ipcRenderer.on(IpcChannels.windowMode, listener);
    return () => ipcRenderer.off(IpcChannels.windowMode, listener);
  },
  dragWindow: (phase, moved) => ipcRenderer.send(IpcChannels.windowDrag, phase, moved),
  onBarPlaced: (cb) => {
    const handler = (_e: unknown, placed: Parameters<typeof cb>[0]): void => cb(placed);
    ipcRenderer.on(IpcChannels.windowBarPlaced, handler);
    return () => ipcRenderer.off(IpcChannels.windowBarPlaced, handler);
  },
  showBubbleMenu: () => ipcRenderer.send(IpcChannels.windowMenu),
  getAccess: () => ipcRenderer.invoke(IpcChannels.accessGet),
  setAccess: (allow) => ipcRenderer.invoke(IpcChannels.accessSet, allow),
  onAccessChanged: (cb) => {
    const handler = (_e: unknown, state: Parameters<typeof cb>[0]): void => cb(state);
    ipcRenderer.on(IpcChannels.accessChanged, handler);
    return () => ipcRenderer.off(IpcChannels.accessChanged, handler);
  },
  getSettings: () => ipcRenderer.invoke(IpcChannels.settingsGet),
  setSettings: (patch) => ipcRenderer.invoke(IpcChannels.settingsSet, patch),
  onSettingsChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, s: SettingsSnapshot) => cb(s);
    ipcRenderer.on(IpcChannels.settingsChanged, listener);
    return () => ipcRenderer.off(IpcChannels.settingsChanged, listener);
  },
  getActivity: () => ipcRenderer.invoke(IpcChannels.activityGet),
  actOnActivity: (action) => ipcRenderer.invoke(IpcChannels.activityAct, action),
  onActivityChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, s: ActivitySnapshot) => cb(s);
    ipcRenderer.on(IpcChannels.activityChanged, listener);
    return () => ipcRenderer.off(IpcChannels.activityChanged, listener);
  },
  quitApp: () => ipcRenderer.send(IpcChannels.appQuit),
  relaunchApp: () => ipcRenderer.send(IpcChannels.appRelaunch),
  getGeminiKey: () => ipcRenderer.invoke(IpcChannels.geminiKeyGet),
  setGeminiKey: (key) => ipcRenderer.invoke(IpcChannels.geminiKeySet, key),
  clearGeminiKey: () => ipcRenderer.invoke(IpcChannels.geminiKeyClear),
  getGeminiKeys: () => ipcRenderer.invoke(IpcChannels.geminiKeysGet),
  addGeminiKeys: (input) => ipcRenderer.invoke(IpcChannels.geminiKeysAdd, input),
  removeGeminiKeyEntry: (id) => ipcRenderer.invoke(IpcChannels.geminiKeysRemove, id),
  testGeminiKeyEntry: (id) => ipcRenderer.invoke(IpcChannels.geminiKeysTest, id),
  onGeminiKeys: (listener) => {
    const handler = (_evt: unknown, status: Parameters<typeof listener>[0]): void => listener(status);
    ipcRenderer.on(IpcChannels.geminiKeysChanged, handler);
    return () => ipcRenderer.off(IpcChannels.geminiKeysChanged, handler);
  },
  reportLiveTrouble: () => ipcRenderer.invoke(IpcChannels.liveTrouble),
  getBrowserPanel: () => ipcRenderer.invoke(IpcChannels.browserPanelGet),
  actOnBrowserPanel: (action) => ipcRenderer.invoke(IpcChannels.browserPanelAct, action),
  onBrowserPanel: (listener) => {
    const handler = (_evt: unknown, state: Parameters<typeof listener>[0]): void => listener(state);
    ipcRenderer.on(IpcChannels.browserPanelChanged, handler);
    return () => ipcRenderer.off(IpcChannels.browserPanelChanged, handler);
  },
  setBrowserView: (bounds) => ipcRenderer.send(IpcChannels.browserView, bounds),
  saveAttachment: (name, bytes) => ipcRenderer.invoke(IpcChannels.attachmentSave, name, bytes),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  listChats: () => ipcRenderer.invoke(IpcChannels.chatsList),
  getChat: (id) => ipcRenderer.invoke(IpcChannels.chatsGet, id),
  saveChat: (chat) => ipcRenderer.invoke(IpcChannels.chatsSave, chat),
  renameChat: (id, title) => ipcRenderer.invoke(IpcChannels.chatsRename, id, title),
  deleteChat: (id) => ipcRenderer.invoke(IpcChannels.chatsDelete, id),
  clearChats: () => ipcRenderer.invoke(IpcChannels.chatsClear),
  switchChat: (chat) => ipcRenderer.invoke(IpcChannels.chatsSwitch, chat),
  onChats: (listener) => {
    const handler = (_evt: unknown, chats: Parameters<typeof listener>[0]): void => listener(chats);
    ipcRenderer.on(IpcChannels.chatsChanged, handler);
    return () => ipcRenderer.off(IpcChannels.chatsChanged, handler);
  },
  getLocalAi: () => ipcRenderer.invoke(IpcChannels.localAiGet),
  setLocalModel: (model) => ipcRenderer.invoke(IpcChannels.localAiSetModel, model),
  getChatGptPlan: () => ipcRenderer.invoke(IpcChannels.chatgptPlanGet),
  connectChatGpt: () => ipcRenderer.invoke(IpcChannels.chatgptPlanConnect),
  cancelChatGpt: () => ipcRenderer.invoke(IpcChannels.chatgptPlanCancel),
  disconnectChatGpt: () => ipcRenderer.invoke(IpcChannels.chatgptPlanDisconnect),
  changeChatGptPlan: (change) => ipcRenderer.invoke(IpcChannels.chatgptPlanSet, change),
  openChatGptUsage: () => ipcRenderer.invoke(IpcChannels.chatgptPlanUsage),
  onChatGptPlan: (listener) => {
    const handler = (_evt: unknown, status: Parameters<typeof listener>[0]): void => listener(status);
    ipcRenderer.on(IpcChannels.chatgptPlanChanged, handler);
    return () => ipcRenderer.off(IpcChannels.chatgptPlanChanged, handler);
  },
  getBackupAi: () => ipcRenderer.invoke(IpcChannels.backupAiGet),
  setBackupAi: (input) => ipcRenderer.invoke(IpcChannels.backupAiSet, input),
  clearBackupAi: (id) => ipcRenderer.invoke(IpcChannels.backupAiClear, id),
  testBackupAi: (id) => ipcRenderer.invoke(IpcChannels.backupAiTest, id),
  getAiUsage: () => ipcRenderer.invoke(IpcChannels.aiUsageGet),
  setBackupAiModel: (model, id) => ipcRenderer.invoke(IpcChannels.backupAiSetModel, model, id),
  getAiRoute: () => ipcRenderer.invoke(IpcChannels.aiRouteGet),
  getTaskBoard: () => ipcRenderer.invoke(IpcChannels.taskBoardGet),
  actOnTaskBoard: (action) => ipcRenderer.invoke(IpcChannels.taskBoardAct, action),
  onTaskBoardChanged: (listener) => {
    const handler = (_e: unknown, snapshot: Parameters<typeof listener>[0]): void => listener(snapshot);
    ipcRenderer.on(IpcChannels.taskBoardChanged, handler);
    return () => ipcRenderer.off(IpcChannels.taskBoardChanged, handler);
  },
  getTasks: () => ipcRenderer.invoke(IpcChannels.tasksGet),
  actOnTasks: (action) => ipcRenderer.invoke(IpcChannels.tasksAct, action),
  onTasksChanged: (listener) => {
    const handler = (_evt: unknown, snapshot: Parameters<typeof listener>[0]): void => listener(snapshot);
    ipcRenderer.on(IpcChannels.tasksChanged, handler);
    return () => ipcRenderer.off(IpcChannels.tasksChanged, handler);
  },
  flushStorage: () => ipcRenderer.send(IpcChannels.flushStorage),
  onNoteAnswer: (listener) => {
    const handler = (_evt: unknown, words: string): void => listener(words);
    ipcRenderer.on(IpcChannels.noteAnswer, handler);
    return () => ipcRenderer.off(IpcChannels.noteAnswer, handler);
  },
  onTasksSay: (listener) => {
    const handler = (_evt: unknown, say: Parameters<typeof listener>[0]): void => listener(say);
    ipcRenderer.on(IpcChannels.tasksSay, handler);
    return () => ipcRenderer.off(IpcChannels.tasksSay, handler);
  },
  onAiRoute: (listener) => {
    const handler = (_evt: unknown, route: Parameters<typeof listener>[0]): void => listener(route);
    ipcRenderer.on(IpcChannels.aiRoute, handler);
    return () => ipcRenderer.off(IpcChannels.aiRoute, handler);
  },
  getWriting: () => ipcRenderer.invoke(IpcChannels.writingGet),
  setWriting: (patch) => ipcRenderer.invoke(IpcChannels.writingSet, patch),
  actOnWriting: (action) => ipcRenderer.invoke(IpcChannels.writingAct, action),
  checkWriting: () => ipcRenderer.invoke(IpcChannels.writingCheck),
  onWritingChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, s: WritingState) => cb(s);
    ipcRenderer.on(IpcChannels.writingChanged, listener);
    return () => ipcRenderer.off(IpcChannels.writingChanged, listener);
  },
  startScreenShare: () => ipcRenderer.invoke(IpcChannels.screenShareStart),
  stopScreenShare: () => ipcRenderer.invoke(IpcChannels.screenShareStop),
  getScreenShare: () => ipcRenderer.invoke(IpcChannels.screenShareGet),
  touchScreenShare: () => ipcRenderer.send(IpcChannels.screenShareTouch),
  askAboutScreen: (request) => ipcRenderer.invoke(IpcChannels.screenShareAsk, request),
  captureScreen: () => ipcRenderer.invoke(IpcChannels.screenShareCapture),
  onScreenShareStatus: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, s: ScreenShareStatus) => cb(s);
    ipcRenderer.on(IpcChannels.screenShareStatus, listener);
    return () => ipcRenderer.off(IpcChannels.screenShareStatus, listener);
  },
  onScreenFrame: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, f: ScreenFrame) => cb(f);
    ipcRenderer.on(IpcChannels.screenShareFrame, listener);
    return () => ipcRenderer.off(IpcChannels.screenShareFrame, listener);
  },
  listFiles: (view) => ipcRenderer.invoke(IpcChannels.filesList, view),
  browseFolder: (path) => ipcRenderer.invoke(IpcChannels.filesBrowse, path),
  searchFiles: (query) => ipcRenderer.invoke(IpcChannels.filesSearch, query),
  openFileItem: (path) => ipcRenderer.invoke(IpcChannels.filesOpen, path),
  revealFileItem: (path) => ipcRenderer.invoke(IpcChannels.filesReveal, path),
  askAboutFile: (path, question) => ipcRenderer.invoke(IpcChannels.filesAsk, path, question),
  fileThumbnails: (paths) => ipcRenderer.invoke(IpcChannels.filesThumbs, paths),
};

contextBridge.exposeInMainWorld('eya', bridge);

contextBridge.exposeInMainWorld('isolated', (action: unknown) => ipcRenderer.invoke('eya:isolated', action));
contextBridge.exposeInMainWorld('desktop', (action: unknown) => ipcRenderer.invoke('eya:desktop', action));
