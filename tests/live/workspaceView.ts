import {app,BrowserWindow,ipcMain,screen} from 'electron';
import {Isolated} from '../../src/main/screen/isolated';
import {join} from 'node:path';
import assert from 'node:assert/strict';
app.commandLine.appendSwitch('force-device-scale-factor','1.5');
app.disableHardwareAcceleration();
const wait=()=>new Promise(r=>setTimeout(r,550));
app.whenReady().then(async()=>{
 const initial=screen.getCursorScreenPoint();
 const samples: Electron.Point[] = [];
 const d=new Isolated();
 const w=new BrowserWindow({show:false,width:900,height:650,webPreferences:{offscreen:true,preload:join(__dirname,'viewPreload.cjs'),backgroundThrottling:false}});
 ipcMain.handle('eya:isolated',(e,a)=>{
 assert(e.sender===w.webContents&&e.senderFrame===e.sender.mainFrame);
 return d.run(a);
 });
 const wc=w.webContents;
 wc.on('console-message',(_e,_l,m)=>console.log(m.slice(0,120)));
 await w.loadURL('data:text/html,<style>.screen-page{display:flex;flex-direction:column;height:100%}</style><body style="height:95vh"></body>');
 await wc.executeJavaScript(require('fs').readFileSync(join(__dirname,'view.js'),'utf8'));
 await wait();await wait();
 wc.debugger.attach();
 const js=(s:string)=>wc.executeJavaScript(s);
 const guest=(s:string)=>d.windows[d.index]!.webContents.executeJavaScript(s);
 const check=async()=>{
 await wait();
 samples.push(screen.getCursorScreenPoint());
 const [x,y,size]=await js('[parseFloat(document.querySelector("svg").style.left),parseFloat(document.querySelector("svg").style.top),document.images[0].src.length]');
 console.log(x,y,size,d.x,d.y);
 assert(size>5000&&Math.abs(x*d.windows[0]!.getContentBounds().width/100-d.x)<1&&Math.abs(y*d.windows[0]!.getContentBounds().height/100-d.y)<1);
 };
 const mouse=async(type:string,u:number,v:number)=>{
 const [l,t,width,height]=await js('(()=>{const r=document.images[0].getBoundingClientRect();return [r.left,r.top,r.width,r.height]})()');
 console.log(l,t,width,height);await wc.debugger.sendCommand('Input.dispatchMouseEvent',{type,x:l+width*u/1280,y:t+height*v/d.windows[0]!.getContentBounds().height,button:'left',buttons:type==='mousePressed'||d.down&&type==='mouseMoved'?1:0,clickCount:1,...(type==='mouseWheel'?{deltaY:450,deltaX:0}:{})});
 await check();
 };
 await mouse('mouseMoved',120,245);
 await mouse('mousePressed',120,245);
 assert(d.down);
 await mouse('mouseReleased',120,245);
 await wc.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'q',text:'q'});
 await check();
 assert.equal(await guest('document.querySelector("input").value'),'q');
 w.setSize(760,540);await wait();
 await mouse('mousePressed',410,245);await mouse('mouseReleased',410,245);
 assert.equal(await guest('document.querySelector("button").textContent'),'Clicked');
 await mouse('mousePressed',85,100);await mouse('mouseMoved',310,100);await mouse('mouseReleased',310,100);
 assert(await guest('getSelection().toString().length'));
 await mouse('mouseWheel',300,360);
 assert(await guest('scrollY>0'));
 await js('document.querySelectorAll("button")[0].click()');await check();
 assert.equal(d.index,1);
 await js('document.querySelectorAll("button")[1].click()');await check();
 assert(await guest('scrollY>0'));
 d.close();w.destroy();console.log('Viewer actions passed');
 for(const point of samples) assert.deepEqual(point,initial);
 console.log('Pointer checks passed');
}).then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});




