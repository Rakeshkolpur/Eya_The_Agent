import {app,screen} from 'electron';
import assert from 'node:assert/strict';
import {Isolated} from '../../src/main/screen/isolated';
app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const samples: Electron.Point[] = [];
 const d=new Isolated();
 const host=screen.getCursorScreenPoint();
 const frame=async()=>{
   await new Promise(r=>setTimeout(r,200));
   const f=(await d.run({op:'frame'}))!;
   assert(f.src.length>5000);
   console.log(f.width,f.height,f.src.length,f.x,f.y,f.down);
   samples.push(screen.getCursorScreenPoint());
   return f.src;
 };
 try {
 await d.run({op:'frame'});
 const initial=await frame();
 const wc=d.windows[0]!.webContents;
 const js=(s:string)=>wc.executeJavaScript(s);
 await js("window.events=[]; for(let e of ['mousemove','mousedown','mouseup','wheel','click','input']) addEventListener(e,a=>events.push([e,a.clientX,a.clientY]))");
 for(const selector of ['input','button']){
 const {x,y}=await js("document.querySelector('"+selector+"').getBoundingClientRect().toJSON()");
 for(const op of ['move','down','up']){
 await d.run({op,x:x+12,y:y+12});
 await frame();
 }
 if(selector==='input') await d.run({op:'text',value:'Hello Eya'});
 }
 console.log(await js('[events,document.querySelector("input").value,document.querySelector("button").textContent]'));
 assert.equal(await js('document.querySelector("input").value'),'Hello Eya');
 assert.equal(await js('document.querySelector("button").textContent'),'Clicked');
 for(const [op,x] of [['down',85],['move',300],['up',300]] as const){
 await d.run({op,x,y:100});await frame();
 }
 assert(await js('getSelection().toString().length>0'));
 await d.run({op:'wheel',x:300,y:400,delta:500});
 const scrolled=await frame();
 assert(await js('scrollY>0'));
 await d.run({op:'new'});
 assert.equal(await frame(),initial);
 await d.run({op:'switch'});
 assert.equal(await frame(),scrolled);
 console.log('Browser actions passed');
 } finally {d.close()}
 for(const point of samples) assert.deepEqual(point,host);
 console.log('Pointer checks passed');
}).then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});

