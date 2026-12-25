import { BrowserWindow } from 'electron';

export type Action = { op: string; x?: number; y?: number; value?: string; delta?: number };
const start = 'data:text/html,' + encodeURIComponent(`<style>body{background:#edf4fa;color:#15334c;font:24px system-ui;margin:80px;height:2000px}input,button{font:inherit;padding:10px}</style><h1>Eya workspace</h1><p>Enter a web address above or try the controls here.</p><input placeholder="Type here"><button onclick="this.textContent='Clicked'">Click me</button><p style="margin-top:600px">Scroll check</p>`);

export class Isolated {
  windows: BrowserWindow[] = [];
  index = 0;
  x = 40;
  y = 40;
  down = false;
  pulse = '';
  until = 0;
  private queue = Promise.resolve();
  private generation = 0;

  close() {
    this.generation++;
    for (const w of this.windows) if (!w.isDestroyed()) w.destroy();
    this.windows = [];
    this.index = 0;
    this.down = false;
  }

  run(a: Action) {
    const id = this.generation;
    const result = this.queue.then(() => {
      if (id !== this.generation) throw Error('Session ended');
      return this.execute(a);
    });
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  private async execute(a: Action) {
    if (a.op === 'release') {
      if (!this.down) return;
      a = {op:'up',x:this.x,y:this.y};
    }
    if (!this.windows.length || a.op === 'new') {
      if (this.windows.length >= 6) throw Error('Six windows open');
      const win = new BrowserWindow({ width:1280, height:720, useContentSize:true, autoHideMenuBar:true, frame:false, show:false, focusable:false,
        webPreferences:{ offscreen:true, partition:'eya-isolated', sandbox:true, contextIsolation:true,
          nodeIntegration:false, backgroundThrottling:false, disableDialogs:true } });
      const wc = win.webContents;
      wc.session.setPermissionRequestHandler((_wc,_p,cb)=>cb(false));
      wc.session.setPermissionCheckHandler(()=>false);
      const denyDownload = (e: Electron.Event) => e.preventDefault();
      const partition = wc.session;
      partition.on('will-download', denyDownload);
      win.once('closed', () => partition.removeListener('will-download', denyDownload));
      wc.setWindowOpenHandler(()=>({action:'deny'}));
      wc.on('will-navigate',(e,url)=>{ if (!/^https?:/i.test(url)) e.preventDefault(); });
      wc.on('render-process-gone',()=>{ if (!win.isDestroyed()) wc.reload(); });
      this.index = this.windows.push(win)-1;
      this.down = false;
      await win.loadURL(start);
    }
    if (a.op === 'switch') {
      if (this.down) throw Error('Release pointer first');
      this.index = (this.index+1)%this.windows.length;
    }
    const w = this.windows[this.index]!;
    const wc = w.webContents;
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    const send = (method:string, params:object)=>wc.debugger.sendCommand(method,params);
    const {width,height} = w.getContentBounds();
    if (a.op === 'frame') {
      const image = await wc.capturePage(undefined,{stayHidden:true});
      if (image.isEmpty()) throw Error('Waiting for display');
      return {src:image.toDataURL(),width,height,x:this.x,y:this.y,down:this.down,
        pulse:Date.now()<this.until?this.pulse:'',index:this.index,count:this.windows.length,
        url:wc.getURL().startsWith('data:')?'':wc.getURL()};
    }
    if (a.op === 'go') {
      const url = new URL(a.value!);
      if (!['http:','https:'].includes(url.protocol)) throw Error('HTTP or HTTPS required');
      void w.loadURL(url.href).catch(()=>{});
    } else if (a.op === 'text') {
      await send('Input.insertText',{text:a.value});
    } else if (a.op === 'key') {
      const key = a.value!;
      const code = ({Enter:13,Backspace:8,Tab:9,Escape:27,ArrowLeft:37,ArrowRight:39,ArrowUp:38,ArrowDown:40} as Record<string,number>)[key];
      if (!code) return;
      for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{type,key,windowsVirtualKeyCode:code,...(type==='keyDown'&&key==='Enter'?{text:'\r'}:{})});
    } else if (['move','down','up','wheel'].includes(a.op)) {
      const x=Math.floor(a.x!), y=Math.floor(a.y!);
      if (!(x>=0 && x<width && y>=0 && y<height)) throw Error('Outside display');
      const mouse = (type:string,extra:object)=>send('Input.dispatchMouseEvent',{type,x,y,...extra});
      await mouse('mouseMoved',{button:this.down?'left':'none',buttons:this.down?1:0});
      this.x=x;
      this.y=y;
      if (a.op==='wheel') await mouse('mouseWheel',{deltaX:0,deltaY:a.delta});
      if (a.op==='down'||a.op==='up') {
        const press=a.op==='down';
        await mouse(press?'mousePressed':'mouseReleased',{button:'left',buttons:press?1:0,clickCount:1});
        this.down=press;
      }
      if (a.op!=='move') {
        this.pulse=a.op;
        this.until=Date.now()+300;
      }
    }
  }
}


