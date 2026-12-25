// Run after building Eya. Only the fresh test instance receives Chromium input.
import {spawn, execFileSync} from 'node:child_process';
import {readFileSync, mkdtempSync, writeFileSync, openSync, rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
process.env.EYA_CLASSIC_UI = '1'; // (this test drives the older bubble and window, not the bar at the top)

const OUT=resolve('.eya-vm');
const CDP=19432;
const profile=mkdtempSync(join(tmpdir(),'eya-guest-'));
const log=openSync(join(OUT,'app.log'),'w');
const app=spawn(resolve('node_modules/electron/dist/electron.exe'),['tests/live/guest-launch.cjs', '--user-data-dir='+profile,'--remote-debugging-port='+CDP,'--force-device-scale-factor=1.25'],{
 env:{...process.env,EYA_GEMINI_API_KEY:' ',EYA_BACKUP_AI_KEY:' ',EYA_OLLAMA_URL:'http://127.0.0.1:1',EYA_ACCESS:'all',EYA_NO_MIC:'1',EYA_NO_BROWSER_LAUNCH:'1',EYA_BRIDGE_PORT:'47941'},
 stdio:['ignore',log,log],windowsHide:true
});

async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let id = 1;
  const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data.toString()); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((resolve) => { const n = id++; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  const evalIn = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 });
    if (r.result?.exceptionDetails) throw new Error('page error: ' + String(r.result.exceptionDetails.exception?.description ?? '').slice(0, 400) + ' in: ' + expression.slice(0, 140));
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  return { send, evalIn };
}
async function connectMain() {
  for (let i = 0; i < 25; i++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json());
      for (const t of targets.filter((x) => x.type === 'page')) {
        const c = await attach(t.webSocketDebuggerUrl);
        if (await c.evalIn('typeof window.eya !== "undefined" && typeof window.eya.toggleMaximize === "function"').catch(() => false)) return c;
      }
    } catch { /* not up yet */ }
    await sleep(2000);
  }
  throw new Error('the window never appeared');
}


let main;
try {
 main=await connectMain();
 const js=main.evalIn;
 const click=async name=>js(`[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===${JSON.stringify(name)}).click()`);
 const wait=async (expression,limit=30000)=>{
   const start=Date.now();
   while(Date.now()-start<limit){
     if(await js(expression))return;
     await sleep(350);
   }
   throw Error('Timed out '+expression+' '+await js('document.body.innerText.slice(-500)'));
 };
 await sleep(4000);
 await js('window.eya.setWindowMode("app")');
 await wait('!!document.querySelector(".appwin")');
 await click('Live Screen');
 await wait('document.body.innerText.includes("Private desktop")');
 await click('Private desktop');
 await wait('document.body.innerText.includes("Start desktop")');
 await click('Start desktop');
 console.log('starting VM');
 await wait('!!document.querySelector(".guest-display img")',120000);
 await wait('/dillo/i.test(document.querySelector(".guest-bar:last-child").innerText)',60000);
 console.log('Browser ready');
 await sleep(1000);

 await sleep(1000);
 console.log(await js('document.querySelector(".guest-bar:last-child").innerText'));
 const host=()=>JSON.parse(readFileSync(join(OUT,'host.json'),'utf8'));
 const before=host(); console.log('Host baseline',before);
 const image=async name=>{
   await sleep(1300);
   const src=await js('document.querySelector(".guest-display img").src');
   writeFileSync(join(OUT,name+'.jpg'),Buffer.from(src.split(',')[1],'base64'));
   console.log(name,await js('document.querySelector(".guest-bar:last-child").innerText'),Date.now());
   return src;
 };
 const mouse=async(type,u,v,buttons=0)=>{
   const r=await js('document.querySelector(".guest-display").getBoundingClientRect().toJSON()');
   const x=r.x+r.width*u/1024,y=r.y+r.height*v/640;
   const res=await main.send('Input.dispatchMouseEvent',{type,x,y,buttons,button:'left',clickCount:1,...(type==='mouseWheel'?{deltaX:0,deltaY:540}:{})});
   assert(!res.error);
 };
 const tool=async(name,args)=>{
   const result=await js('window.eya.runLiveTool('+JSON.stringify({name,args,heard:'Independent desktop test'})+').then(r=>r.content)');
   console.log(name,String(result).slice(0,170));
   return result;
 };
 await image('browser');
 await mouse('mouseMoved',225,207);
 await image('move');
 await mouse('mousePressed',225,207,1);
 await image('down');
 await mouse('mouseReleased',225,207);
 await main.send('Input.dispatchKeyEvent',{type:'keyDown',key:'q',text:'q'});
 await tool('desktop_keys',{text:'Eya42'});
 await sleep(1800);
 const typed=await image('typed');
 await tool('desktop_mouse',{action:'scroll',x:300,y:400,amount:5});
 await sleep(1300);
 const scroll=await image('scroll');
 assert(typed!==scroll);
 await mouse('mousePressed',380,26,1);
 await mouse('mouseMoved',430,50,1);
 await image('drag');
 await mouse('mouseReleased',430,50);
 await image('drop');
 await tool('open_application',{name:'notepad'});
 await wait('/mousepad|untitled/i.test(document.querySelector(".guest-bar:last-child").innerText)',40000);
 await sleep(2200);
 await tool('desktop_keys',{text:'Eya independent editor'});
 await sleep(1800); await image('editor');
 await click('Switch window');
 await wait('/dillo/i.test(document.querySelector(".guest-bar:last-child").innerText)');
 await image('back');
 await click('Calculator');
 await wait('/calc/i.test(document.querySelector(".guest-bar:last-child").innerText)');
 await image('calc');
 await click('Files');
 await sleep(14000);
 await image('files');
 await click('Home');
 await sleep(500);
 await click('Live Screen');
 if(await js('document.body.innerText.includes("Private desktop")'))await click('Private desktop');
 await wait('!!document.querySelector(".guest-display img")');
 await image('restored');
 await tool('desktop_mouse',{action:'move',x:99,y:124});
 await wait('document.querySelector(".guest-bar:last-child").innerText.includes("99, 124")');
 await image('tool');
 const after=host();
 console.log('Host samples',before,after);
 assert.equal(after.changes,before.changes);
 assert.equal(after.activity,before.activity);
 console.log('PASS');
} finally {
 if(main)await main.evalIn("window.desktop({op:'stop'})").catch(()=>{});
 await sleep(400);
 if(app.exitCode===null)app.kill();
 await sleep(600);
 rmSync(profile,{recursive:true,force:true,maxRetries:4});
}



