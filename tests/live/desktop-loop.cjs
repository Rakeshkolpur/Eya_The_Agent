// Launch with node tests/live/run-desktop-loop.cjs. Keep the shell out of the foreground.
const {app,BrowserWindow}=require('electron');
const {join}=require('node:path');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const assert=require('node:assert/strict');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
app.getAppPath=()=>process.cwd();
app.on('browser-window-created',(_,w)=>{
 w.show=w.focus=w.showInactive=()=>{};
 w.webContents.setBackgroundThrottling(false);
});
require(join(process.cwd(),'out/main/index.js'));
let fixture;
const log=(...args)=>console.log('LAB',Date.now(),...args);
async function run(){
 let js;
 for(let i=0;i<120&&!js;i++){
  await sleep(250);
  for(const w of BrowserWindow.getAllWindows()){
   const run=s=>w.webContents.executeJavaScript(s);
   if(await run('typeof window.eya?.submit==="function"').catch(()=>false)){js=run;break}
  }
 }
 assert(js);
 await sleep(2000);
 fixture=spawn(process.env.EYA_LAB_EXE,[],{windowsHide:true,stdio:['ignore','pipe','inherit']});
 const events=[];
 let sample='';
 createInterface({input:fixture.stdout}).on('line',s=>{
   if(s.startsWith('SAMPLES'))sample=s;
   else{events.push(s);log(s)}
 });
 for(let n=0;n<100&&!events.some(e=>e.startsWith('READY'));n++)await sleep(100);
 await sleep(1100);
 assert(events.some(e=>e.startsWith('READY')));
 const centers=events.find(e=>e.startsWith('CENTERS ')).split(' ').slice(1).map(Number);
 await js('('+monitor.toString()+')('+JSON.stringify(centers)+')');
 function monitor([left,top,w,h,...points]){
   window.hits=[0,0,0];
   window.count=0;
   window.eya.onScreenFrame(async f=>{
     window.labFrame=[f.localOnly,f.width,f.height];
     const image=new Image();
     image.src='data:image/jpeg;base64,'+f.jpeg;
     await image.decode();
     const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
     window.count++;
     for(let i=0;i<3;i++){
       const x=(points[i*2]-left)*f.width/w;
       const y=(points[i*2+1]-top)*f.height/h;
       ctx.drawImage(image,x-4,y-4,30,36,0,0,30,36);
       const pixels=ctx.getImageData(0,0,30,36).data;
       let colored=0;
       for(let j=0;j<pixels.length;j+=4){
         const r=pixels[j],g=pixels[j+1],b=pixels[j+2];
         if((r>175&&b>80&&r-g>75&&b-g>35)||(b>140&&b-r>45&&r-g>35))colored++;
       }
       if(colored>=15)window.hits[i]++;
     }
   });
   return true;
 }
 const submit=async text=>{
   const start=Date.now();
   log('command',text,sample);
   const r=await js('window.eya.submit('+JSON.stringify({source:'text',text,requestId:'desk-'+start,mode:'agent'})+')');
   log('result',Date.now()-start,r.ok,r.spoken,sample);
   return r;
 };
 const startSample=sample;
 const result=[];
 const prefix='On my desktop, in "Eya sample workspace", ';
 for(const task of ['type "Orchid" into Project then click Apply then scroll down in Entries']){
   const r=await submit(prefix+task);
   result.push(r.ok);
   if(!r.ok)break;
 }
 const endSample=sample;
 await sleep(1750);
 log('frame',await js('window.labFrame'),sample);
 const hits=await js('window.hits');
 log('cursor frames',hits,'of',await js('window.count'));
 await js('window.eya.stopScreenShare()');
 assert(events.includes('TEXT True')&&events.includes('CLICK')&&events.includes('APPLIED True')&&events.some(s=>/^TOP [1-9]/.test(s)));
 assert(!events.includes('RESET')&&events.filter(e=>e==='CLICK').length===1);
 assert(sample.includes('targetFocus=0'));
 assert.deepEqual(result,[true]);
 assert.deepEqual(await js('window.labFrame?.[0]'),true);
 log('PASS native actions');
 assert(hits.every(n=>n>0),'Cursor missing from one or more targets in the live stream');
 const count=(s,index)=>Number(s.match(/moves=(\d+) shift=(\d+)/)?.[index]??0);
 const active=[1,2].every(i=>count(endSample,i)>count(startSample,i));
 log(active?'mouse and Shift sampled':'INCONCLUSIVE simultaneous input');
 if(process.env.EYA_REQUIRE_ACTIVITY==='1')assert(active);
}
function finish(code){fixture?.kill();app.exit(code)}
app.whenReady().then(run).then(()=>finish(0),e=>{log(String(e));finish(1)});
setTimeout(()=>finish(2),220000);
