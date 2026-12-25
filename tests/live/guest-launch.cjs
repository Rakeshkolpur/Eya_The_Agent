// Exercise the production main, preload and renderer without putting the test window in front of a user.
const {app,screen,powerMonitor}=require('electron');
const {join}=require('node:path');
const fs=require('node:fs');
app.getAppPath=()=>process.cwd();
app.on('browser-window-created',(_,w)=>{
  w.show=w.showInactive=w.focus=()=>{};
  w.webContents.setBackgroundThrottling(false);
});
app.whenReady().then(()=>{
 let point=screen.getCursorScreenPoint(),idle=powerMonitor.getSystemIdleTime();
 let samples=0,changes=0,activity=0;
 setInterval(()=>{
   const next=screen.getCursorScreenPoint(), now=powerMonitor.getSystemIdleTime();
   if(next.x!==point.x||next.y!==point.y)changes++;
   if(now<idle)activity++;
   point=next;
   idle=now;
   if(++samples%10===0)fs.writeFileSync('.eya-vm/host.json',JSON.stringify({samples,changes,activity,idle}));
 },20);
});
require(join(process.cwd(),'out/main/index.js'));

