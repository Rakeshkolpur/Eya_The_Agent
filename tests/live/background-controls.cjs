const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const readline=require('node:readline');
const assert=require('node:assert/strict');
const dir=fs.mkdtempSync(path.join(require('os').tmpdir(),'eya-controls-'));
const helper=path.join(dir,'helper.ps1');
require('esbuild').buildSync({entryPoints:['src/main/screen/inputScript.ts'],platform:'node',bundle:true,outfile:path.join(dir,'script.cjs')});
fs.writeFileSync(helper,require(path.join(dir,'script.cjs')).BACKGROUND_HELPER);
const start=p=>spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',p],{windowsHide:true,stdio:['pipe','pipe','inherit']});
const fixture=start('tests/live/background-form.ps1'),driver=start(helper);
const lines=p=>readline.createInterface({input:p.stdout})[Symbol.asyncIterator]();
const events=lines(fixture),answers=lines(driver);
async function ask(cmd,args={}){
 driver.stdin.write(JSON.stringify({id:1,cmd,...args})+'\n');
 const result=JSON.parse((await answers.next()).value);
 if(!result.ok)throw Error(result.why);
 return result.r;
}
const timer=setTimeout(()=>{fixture.kill();driver.kill()},28000);
(async()=>{
 assert(JSON.parse((await answers.next()).value).ready);
 for(const label of ['field','button']){
   const [a,b]=(await events.next()).value.split(' ').map(Number);
   const target=await ask('under',{a,b});
   assert.equal(Number(target.split('\t')[1]),fixture.pid);
   assert(target.includes('Eya fixture '+label),'Fixture control not visible');
   await ask('click',{a,b,c:'left',d:1});
   assert.equal(await ask('where'),a+' '+b);
   assert.equal(await ask('cursorstate'),'on');
   if(label==='field')await ask('type',{s:'Eya-42'});
 }
 const result=(await events.next()).value;
 console.log(result);
 assert.equal(result,'Clicked:Eya-42');
 const [n,changes,focus]=(await events.next()).value.split(' ').map(Number);
 console.log('Pointer and foreground samples',n,'pointer changes',changes,'focus changes',focus);
 assert(n>5&&changes===0&&focus===0);
 console.log('PASS native background controls');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 clearTimeout(timer);fixture.kill();driver.kill();
});
