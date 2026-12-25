// Built main, preload, Windows capture and actual live-tool IPC. Never open the Live Screen page.
const { app, screen, BrowserWindow, powerMonitor } = require('electron');
const { join } = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const sleep = ms=>new Promise(r=>setTimeout(r,ms));
app.getAppPath=()=>process.cwd();
// In fixture mode never access the user's windows or pixels. The real capture path remains the default.
if(process.env.EYA_FIXTURE_SCREEN==='1'){
 const {desktopCapturer,nativeImage}=require('electron');
 const pixels=Buffer.alloc(640*360*4,255);
 desktopCapturer.getSources=async({types})=>types.includes('screen')
   ? [{id:'screen:fixture',name:'fixture',thumbnail:nativeImage.createFromBitmap(pixels,{width:640,height:360})}]
   : [];
 console.log('Synthetic display for capture test');
}
app.on('browser-window-created',(_,w)=>{
  w.show=w.showInactive=w.focus=()=>{};
  w.webContents.setBackgroundThrottling(false);
});
async function check(){
  let js;
  for(let i=0;i<100;i++){
    for(const win of BrowserWindow.getAllWindows()){
      const run=code=>win.webContents.executeJavaScript(code);
      if(await run('typeof window.eya?.runLiveTool==="function"').catch(()=>false)){
        js=run;break;
      }
    }
    if(js)break;
    await sleep(250);
  }
  assert(js,'Eya renderer unavailable');
  assert.equal(await js('window.eya.getScreenShare().then(s=>s.active)'),false);
  await js('window.eya.onScreenFrame(f=>{window.captureInfo=[f.localOnly,f.width,f.height]});true');
  const host=screen.getCursorScreenPoint(),idle=powerMonitor.getSystemIdleTime();
  let changes=0,samples=0;
  const timer=setInterval(()=>{
    const p=screen.getCursorScreenPoint();
    samples++;
    if(p.x!==host.x||p.y!==host.y)changes++;
  },20);
  const tool=(x,y)=>js('window.eya.runLiveTool('+JSON.stringify({name:'desktop_mouse',args:{action:'move',x,y},heard:'Move the independent pointer'})+').then(r=>JSON.parse(r.content))');
  for(const [x,y] of [[120,180],[430,300],[705,255]]){
    const r=await tool(x,y);
    console.log('desktop_mouse',r.summary,r.error??'');
    if (!r.ok && r.error?.includes('Screen paused')) {
      const status=await js('window.eya.getScreenShare()');
      assert(status.active && status.paused && status.frames===0);
      assert.equal(await js('window.captureInfo'),undefined);
      await js('window.eya.stopScreenShare()');
      clearInterval(timer);
      console.log('PASS privacy pause. Physical screen capture was blocked.');
      return;
    }
    assert(r.ok);
  }
  clearInterval(timer);
  const info=await js('window.captureInfo');
  console.log('Local frame',info,'host samples',samples,'changes',changes,'idle seconds',idle,powerMonitor.getSystemIdleTime());
  assert.equal(info[0],true);
  assert(info[1]>0&&info[2]>0);
  assert((await js('window.eya.getScreenShare()')).active);
  await js('window.eya.stopScreenShare()');
  await tool(300,250);
  assert.equal((await js('window.eya.getScreenShare()')).active,false);
  assert.equal(changes,0,'Windows pointer moved during the test');
  console.log('PASS automatic observation without opening Live Screen');
}
require(join(process.cwd(),'out/main/index.js'));
app.whenReady().then(async()=>{
  await sleep(2200);
  try {await check();app.exit(0)}catch(e){console.error(e);app.exit(1)}
});
setTimeout(()=>app.exit(2),70000);
