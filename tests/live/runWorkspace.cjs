const {buildSync}=require('esbuild');
const {execFileSync}=require('node:child_process');
const electron=require('electron');
for(const [source,target] of [
 ['src/main/preload.ts','viewPreload.cjs'],
 ['tests/live/workspaceView.tsx','view.js'],
 ['tests/live/isolated.ts','isolated.cjs'],
 ['tests/live/workspaceView.ts','workspaceView.cjs']
]){
 buildSync({entryPoints:[source],outfile:'out/'+target,bundle:true,external:['electron'],platform:target==='view.js'?'browser':'node'});
}
for(const test of ['isolated','workspaceView']){
 try { execFileSync(electron,['out/'+test+'.cjs'],{stdio:'inherit',timeout:45000}); } catch { process.exitCode=1; }
}

