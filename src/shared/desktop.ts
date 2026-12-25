export const applications = ['Browser', 'Editor', 'Files', 'Calculator'] as const;
export type DesktopAction = {
  op: 'start' | 'stop' | 'status' | 'frame' | 'launch' | 'move' | 'down' | 'up' | 'release' | 'wheel' | 'key' | 'text' | 'ping';
  value?: string;
  x?: number;
  y?: number;
  right?: boolean;
  delta?: number;
};
export interface DesktopFrame {
  title: string;
  src: string;
  x: number;
  y: number;
  width: number;
  height: number;
  down: boolean;
  scrolling: boolean;
}
export type DesktopResponse = {state: 'stopped' | 'starting' | 'live' | 'disconnected'; frame?: DesktopFrame; reason?: string};

export function mapPoint(x: number, y: number, box: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, frame: Pick<DesktopFrame, 'width' | 'height'>) {
  const pixel = (v: number, length: number) => Math.max(0, Math.min(length - 1, Math.floor(v * length)));
  return {x: pixel((x-box.left)/box.width, frame.width), y: pixel((y-box.top)/box.height, frame.height)};
}

