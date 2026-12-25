import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DesktopAction, DesktopResponse, DesktopFrame } from '../../shared/desktop';
import type { Tool, ToolArgs, ToolResult } from '../tools/types';

const aliases: Record<string,string> = {
  chrome:'Browser', browser:'Browser', firefox:'Browser', dillo:'Browser', editor:'Editor',
  notepad:'Editor', mousepad:'Editor', files:'Files', explorer:'Files', 'file explorer':'Files', calculator:'Calculator'
};
const guestTools = new Set(['desktop_mouse','desktop_keys','open_application']);

export class GuestDesktop {
  private child?: ChildProcessWithoutNullStreams | undefined;
  private state: DesktopResponse = {state:'stopped'};
  private timer?: NodeJS.Timeout | undefined;
  private heartbeat?: NodeJS.Timeout | undefined;
  private pending: {resolve:(response:DesktopResponse)=>void; reject:(reason:Error)=>void} | undefined;
  private input = Buffer.alloc(0);
  private tail = Promise.resolve();

  constructor(private readonly dir:string) {}

  get active() { return this.state.state !== 'stopped'; }

  blocked(name:string) {
    return this.active && !guestTools.has(name)
      ? {plugin:'Desktop', reason:'Host tools are suspended during the independent desktop session.'} : null;
  }

  private stop(reason?:string) {
    clearTimeout(this.timer);
    clearInterval(this.heartbeat);
    const p=this.child;
    this.child=undefined;
    this.state=reason ? {state:'disconnected',reason} : {state:'stopped'};
    this.pending?.reject(Error(reason ?? 'Session ended'));
    this.pending=undefined;
    this.input=Buffer.alloc(0);
    p?.kill();
    return this.state;
  }

  close() { return this.stop(); }

  private start() {
    if(this.child) return this.state;
    const exe=join(this.dir,'qemu','qemu-system-x86_64.exe');
    if(!existsSync(exe)||!existsSync(join(this.dir,'desktop.img')))
      return this.stop('Desktop image missing. Run npm run desktop:setup.');
    this.state={state:'starting'};
    const p=spawn(exe, ['-L','qemu/share','-nodefaults','-display','none','-no-reboot',
      '-m','1152','-cpu','max','-serial','null','-kernel','kernel','-initrd','desktop.img',
      '-append','console=ttyS0 quiet panic=1','-chardev','stdio,id=channel,signal=off',
      '-device','virtio-serial-pci','-device','virtserialport,chardev=channel,name=eya',
      '-nic','user,model=virtio-net-pci'],{cwd:this.dir,windowsHide:true});
    this.child=p;
    const fail=(reason:string)=>{if(this.child===p)this.stop(reason)};
    this.timer=setTimeout(()=>fail('Guest startup timed out'),120000);
    let diagnostic='';
    p.stderr.on('data',b=>{diagnostic=(diagnostic+b).slice(-300)});
    p.on('error',e=>fail(e.message));
    p.stdin.on('error',e=>fail(e.message));
    p.on('exit',()=>fail(diagnostic||'Desktop process stopped. Start a fresh session.'));
    p.stdout.on('data',(chunk:Buffer)=>{
      if(this.child!==p)return;
      try {this.receive(chunk)} catch {fail('Invalid display response')}
    });
    this.heartbeat=setInterval(()=>{
      if(this.state.state==='live'&&!this.pending)void this.run({op:'ping'}).catch(()=>{});
    },15000);
    return this.state;
  }

  // Exactly one request is outstanding. JPEG payloads can span multiple pipe reads.
  private receive(chunk:Buffer) {
    this.input=Buffer.concat([this.input,chunk]);
    const end=this.input.indexOf(10);
    if(end<0 && this.input.length<=2048)return;
    if(end<0||end>2048)throw Error();
    const meta=JSON.parse(this.input.toString('utf8',0,end));
    if(!Number.isInteger(meta.size)||meta.size<0||meta.size>4_000_000)throw Error();
    if(this.input.length<end+1+meta.size)return;
    if(this.input.length!==end+1+meta.size)throw Error();
    const bytes=this.input.subarray(end+1);
    this.input=Buffer.alloc(0);
    clearTimeout(this.timer);
    if(this.state.state==='starting' && meta.ready){
      this.state={state:'live'};
      return;
    }
    const waiting=this.pending;
    this.pending=undefined;
    if(!waiting)throw Error();
    if(meta.error)waiting.reject(Error(String(meta.error)));
    else if(bytes.length){
      const frame:DesktopFrame={title:meta.title,width:meta.width,height:meta.height,x:meta.x,y:meta.y,down:meta.down,
        scrolling:meta.scrolling,src:'data:image/jpeg;base64,'+bytes.toString('base64')};
      waiting.resolve({state:'live',frame});
    } else waiting.resolve(this.state);
  }

  async run(a:DesktopAction):Promise<DesktopResponse>{
    if(a.op==='start')return this.start();
    if(a.op==='stop')return this.close();
    if(a.op==='status')return this.state;
    if(this.state.state!=='live'){
      if(a.op==='frame'||a.op==='release')return this.state;
      throw Error('Desktop is offline');
    }
    const p=this.child!;
    const task=this.tail.then(()=>new Promise<DesktopResponse>((resolve,reject)=>{
      if(this.child!==p)return reject(Error('Desktop session changed'));
      this.pending={resolve,reject};
      this.timer=setTimeout(()=>this.stop('Desktop unresponsive'),20000);
      p.stdin.write(JSON.stringify(a)+'\n');
    }));
    this.tail=task.then(()=>{},()=>{});
    return task;
  }

  route(tool:Tool):Tool {
    const name=tool.schema.name;
    return {...tool,execute:args=>this.active ? this.command(name,args) : tool.execute(args)};
  }

  private async command(name:string,args:ToolArgs):Promise<ToolResult>{
    const session=this.child;
    const send=async(a:DesktopAction)=>{
      if(!session||session!==this.child)throw Error('Desktop disconnected');
      await this.run(a);
    };
    try{
      if(name==='open_application'){
        const value=aliases[String(args.name).trim().toLowerCase()];
        if(!value)throw Error('Available guest apps: Browser, Editor, Files, Calculator');
        await send({op:'launch',value});
      }else if(name==='desktop_keys'){
        if(!args.text&&!args.keys)throw Error('Missing input');
        if(args.text)await send({op:'text',value:String(args.text)});
        if(args.keys)await send({op:'key',value:String(args.keys).replace(/enter/gi,'Return').replace(/esc$/i,'Escape').replace(/tab/gi,'Tab')});
      }else if(name==='desktop_mouse'){
        const x=Number(args.x),y=Number(args.y);
        if(!Number.isInteger(x)||!Number.isInteger(y))throw Error('Use guest screenshot coordinates');
        const action=args.action??'click';
        const point={x,y,right:action==='right_click'};
        await send({op:'move',...point});
        if(action==='scroll')await send({op:'wheel',x,y,delta:Number(args.amount??3)*100});
        else if(action!=='move'){
          for(let i=0;i<(action==='double_click'?2:1);i++){
            await send({op:'down',...point});
            try{
              if(action==='drag'){
                for(let j=1;j<=8;j++){
                  point.x=Math.round(x+(Number(args.toX)-x)*j/8);
                  point.y=Math.round(y+(Number(args.toY)-y)*j/8);
                  await send({op:'move',...point});
                  await new Promise(r=>setTimeout(r,35));
                }
              }
            }finally{await send({op:'release'})}
          }
        }
      }else throw Error('Host tools suspended');
      return {ok:true,summary:'Input sent to the independent desktop'};
    }catch(e){return {ok:false,summary:'Guest input failed',error:String(e)}}
  }
}

