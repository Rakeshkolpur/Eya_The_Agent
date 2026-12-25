// Local browser-only integration check. No Start, personal profile or network search.
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'eya-chrome-local-'));
const page = path.join(dir,'check.html');
const source = fs.readFileSync('eya-chrome-extension/injected.js','utf8').replace('export async function','async function');
const exe = process.env.CHROME_EXE || path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe');

async function exercise() {
  const input = document.querySelector('input');
  const button = document.querySelector('button');
  let clicks=0;
  button.onclick=()=>{clicks++};
  const observe=()=>eyaPageAgent('observe',{});
  const target=async name=>({id:(await observe()).elements.find(el=>el.name===name).id,expectName:name});
  const fill=await eyaPageAgent('fill',{...await target('Project'),value:'Orchid'});
  if(!fill.ok||input.value!=='Orchid')throw Error('fill '+JSON.stringify(fill));
  const go=await target('Continue');
  button.disabled=true;
  setTimeout(()=>{button.disabled=false},1500);
  const start=Date.now();
  const click=await eyaPageAgent('click',go);
  if(!click.ok||clicks!==1||Date.now()-start<1450)throw Error('delay '+JSON.stringify(click));
  button.textContent='Different';
  const stale=await eyaPageAgent('click',go);
  if(stale.ok||clicks!==1)throw Error('stale');
  button.textContent='Continue';
  const cover=document.createElement('div');
  cover.style='position:fixed;inset:0;background:white;z-index:100';
  document.body.append(cover);
  const covered=await eyaPageAgent('click',go);
  if(covered.ok||clicks!==1)throw Error('covered');
  cover.remove();
  await eyaPageAgent('scroll',{direction:'down',amount:450});
  await new Promise(r=>setTimeout(r,600));
  if(scrollY<1)throw Error('scroll');
  return 'PASS fill, delayed click, stale and covered targets rejected, scroll '+scrollY;
}
fs.writeFileSync(page,'<!doctype html><meta charset=utf-8><title>Pending</title><body style="height:4000px"><input aria-label="Project"><button>Continue</button><script>'+source+
  ';('+exercise.toString()+')().then(r=>document.title=r,e=>document.title=String(e))</script>');
const run = spawnSync(exe,['--headless','--no-first-run','--no-default-browser-check','--disable-background-networking',
  '--user-data-dir='+path.join(dir,'profile'),'--virtual-time-budget=30000','--dump-dom',pathToFileURL(page).href],
  {encoding:'utf8',windowsHide:true,timeout:60000});
if(run.error)throw run.error;
const outcome=run.stdout.match(/<title>([^<]*)<\/title>/)?.[1];
console.log('Chrome local page, virtual clock',outcome);
assert.equal(run.status,0);
assert.match(outcome||'',/^PASS/);
