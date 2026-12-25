// The floating notes' page can only do these few things. (Imports only electron: a sandboxed preload cannot load anything else.)
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('eyaNotes', {
  ready: () => ipcRenderer.send('eya:notes:ready'),
  onShow: (listener: (state: unknown) => void) => ipcRenderer.on('eya:notes:show', (_event, state: unknown) => listener(state)),
  size: (height: number) => ipcRenderer.send('eya:notes:size', height),
  close: (id: number) => ipcRenderer.send('eya:notes:close', id),
  answer: (id: number, words: string) => ipcRenderer.send('eya:notes:answer', id, words),
  move: (dx: number, dy: number) => ipcRenderer.send('eya:notes:move', dx, dy),
});
