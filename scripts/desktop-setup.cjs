// Download only into the project. Extract the installers, never run their setup programs.
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {resolve} = require('node:path');
const {zstdCompressSync} = require('node:zlib');
if(process.platform!=='win32'||process.arch!=='x64'||!zstdCompressSync)
  throw Error('Use Node 24 on Windows x64');
const cwd=resolve('.eya-vm');
fs.mkdirSync(cwd,{recursive:true});
const alpine='https://dl-cdn.alpinelinux.org/alpine/v3.22';
const run=(exe,args)=>execFileSync(exe,args,{cwd,stdio:'inherit',windowsHide:true});
function get(file,url,hash){
  const path=resolve(cwd,file);
  const valid=()=>fs.existsSync(path)&&createHash(hash.length===128?'sha512':'sha256').update(fs.readFileSync(path)).digest('hex')===hash;
  if(!valid())run('curl.exe',['-fSL','--retry','3','--proto','=https',url,'-o',file]);
  if(!valid())throw Error('Unexpected digest for '+file);
}
get('latest.exe','https://github.com/ip7z/7zip/releases/download/26.06/7z2606-x64.exe','9b697f65ecc2d9b0152f5ee96d72dde522a7827690349d9307935dacf40f42ec');
get('qemu.exe','https://qemu.weilnetz.de/w64/qemu-w64-setup-20261218.exe','ce9e978ccf715a9cb987c7097ce7e99eb60567af771672eb215895943e89e3e0fa86dafa21394cd4dcfcb9b3f796515c43daa3dd1bef8983917bcc0466a6d2c8');
get('root.gz',alpine+'/releases/x86_64/alpine-minirootfs-3.22.8-x86_64.tar.gz','2d7f46af9b7e86ad64ebeba3fe9b75b62dd5b259e708afb2ab21268f627696e5');
get('linux.gz',alpine+'/main/x86_64/linux-virt-6.12.123-r0.apk','1bb9b34011e96dc120d65a7f7cc5d09abc0ed5e8e7132048d22391346c3e5ee4');
run(require('7zip-bin').path7za,['x','latest.exe','-otools','-y']);
run(resolve(cwd,'tools/7z.exe'),['x','qemu.exe','-oqemu','-y','*.dll','qemu-system-x86_64.exe','share/*','*bios*','*rom']);
const build=(...args)=>execFileSync(process.execPath,['scripts/desktop-image.cjs',...args],{stdio:'inherit'});
if(!fs.existsSync(resolve(cwd,'desktop.tar'))||process.argv.includes('--refresh'))build('--provision');
build();
