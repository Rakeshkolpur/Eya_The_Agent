// Exercise the same consent-gated worker used by Eya. No browser launcher, profile or clipboard fallback.
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const compileOnly=process.argv[2]==='--compile-only';
const inspect=process.argv[2]==='--inspect';
if(!inspect && !compileOnly && process.argv[2]!=='--allow-foreground')throw Error('Shared keyboard focus requires --allow-foreground');
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'eya-start-'));
const file=path.join(dir,'idle.cjs');
require('esbuild').buildSync({entryPoints:['src/main/screen/idleStart.ts'],platform:'node',bundle:true,outfile:file,alias:{'@main':path.resolve('src/main'),'@shared':path.resolve('src/shared')}});
const {IDLE_HELPER,idleSearch}=require(file);
if(!IDLE_HELPER.includes('$res = [EyaInput]::IdleStep('))throw Error('Helper not connected');
if(compileOnly||inspect){
  const script=path.join(dir,'compile.ps1');
  fs.writeFileSync(script,IDLE_HELPER.split('[EyaInput]::Init()')[0]+(inspect?"\n[EyaInput]::IdleStep('inspect','')\n":''));
  const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script],{windowsHide:true,stdio:'inherit',timeout:45000});
  process.exitCode=r.status??1;
} else {
  const start=Date.now();
  const report=m=>console.log(Date.now()-start+'ms',m);
  idleSearch(dir,'Windows accessibility',{checkpoint:async()=>{},report},()=>true).then(r=>{
    report(r.message); process.exitCode=r.ok?0:1;
  });
}
