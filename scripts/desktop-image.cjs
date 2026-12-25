const fs=require('node:fs'), z=require('node:zlib'), tar=require('tar-stream');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const dir=path.resolve('.eya-vm');
process.chdir(dir);
const parts=[];
const seen=new Set();
function add(name,data,mode=0o100644,uid=0,gid=0){
 if(seen.has(name)||!name)return;
 seen.add(name);
 const parent=path.posix.dirname(name);
 if(parent!=='.')add(parent,'',0o40755);
 data=Buffer.from(data);
 const fields=[seen.size,mode,uid,gid,1,Math.floor(Date.now()/1000),data.length,0,0,0,0,Buffer.byteLength(name)+1,0];
 const header=Buffer.from('070701'+fields.map(i=>i.toString(16).padStart(8,'0')).join('')+name+'\0');
 for(const block of [header,data])parts.push(block,Buffer.alloc((-block.length)&3));
}
async function unpack(file,kernel=false){
 const archive=tar.extract();
 const raw=fs.readFileSync(file);
 return new Promise((resolve,reject)=>{
 archive.on('finish',resolve).on('error',reject);
 archive.on('entry',(h,entry,next)=>{
   const name=h.name.replace(/^\.\//,'').replace(/\/$/,'');
   const chunks=[];
   entry.on('data',p=>chunks.push(p)).on('end',()=>{
     try {
   const data=Buffer.concat(chunks);
   if(kernel){
     if(name==='boot/vmlinuz-virt')fs.writeFileSync('kernel',data);
     if(/\/(virtio_blk|virtio_net|net_failover|failover)\.ko\.gz$/.test(name))add(path.basename(name,'.gz'),z.gunzipSync(data));
     return;
   }
   if(!name||name==='.'||name.startsWith('dev/')||name.startsWith('proc/')||name.startsWith('sys/'))return;
   if(h.type==='link'){
     add(name,'/'+h.linkname.replace(/^\.\//,''),0o120777);
   }else if(['symlink','file','directory'].includes(h.type)){
     add(name,h.type==='symlink'?h.linkname:data,({file:0o100000,symlink:0o120000,directory:0o40000})[h.type]|h.mode,h.uid,h.gid);
   }
     } finally {next()}
   });
 });
 archive.end(file.endsWith('.gz')?z.gunzipSync(raw):raw);
 });
}
(async()=>{
 const build=process.argv.includes('--provision');
 await unpack('linux.gz',true);
 await unpack(build?'root.gz':'desktop.tar');
 const script=fs.readFileSync('../scripts/desktop-init.sh','utf8').replace(/\r/g,'');
 add('init',script,0o100755);
 if(!build)add('bridge.py',fs.readFileSync('../scripts/desktop-bridge.py'));
 add('TRAILER!!!','');
 fs.writeFileSync(build?'setup.img':'desktop.img',z.zstdCompressSync(Buffer.concat(parts)));
 if(!build)return;
 const handle=fs.openSync('build.raw','w');
 fs.ftruncateSync(handle,512*1024*1024);
 fs.closeSync(handle);
 const child=spawnSync('./qemu/qemu-system-x86_64.exe',['-L','qemu/share','-nodefaults','-display','none','-no-reboot','-m','1024','-cpu','max','-serial','stdio','-kernel','kernel','-initrd','setup.img','-append','console=ttyS0 quiet panic=1 provision','-drive','file=build.raw,format=raw,if=virtio','-nic','user,model=virtio-net-pci'],{stdio:'inherit',timeout:360000});
 if(child.status!==0)throw child.error??Error('Guest failed');
 const disk=fs.openSync('build.raw','r');
 const header=Buffer.alloc(512);
 let pos=0;
 while(fs.readSync(disk,header,0,512,pos)===512){
   if(header.toString('ascii',0,12)==='image-ready\0'){
     fs.closeSync(disk);
     fs.truncateSync('build.raw',pos+2048);
     fs.renameSync('build.raw','desktop.tar');
     return;
   }
   if(!header[0])break;
   pos+=512+512*Math.ceil(parseInt(header.toString('ascii',124,136),8)/512);
 }
 throw Error('Guest provisioning failed');
})();
