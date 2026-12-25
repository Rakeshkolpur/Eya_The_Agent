import React, {useEffect,useState} from 'react';
import type {Action,Isolated} from '../../main/screen/isolated';
type Frame=NonNullable<Awaited<ReturnType<Isolated['run']>>>;
declare global { interface Window { isolated:(action:Action)=>Promise<Frame|undefined> } }

export function Workspace({host}:{host:()=>void}){
 const [f,set]=useState<Frame>();
 const [error,report]=useState('');
 const [address,edit]=useState('');
 const [offline,status]=useState(false);
 const send=(action:Action)=>void window.isolated(action).then(()=>report(''),e=>report(String(e)));
 useEffect(()=>{
   let active=true;
   let timer:ReturnType<typeof setTimeout>;
   async function poll(){
     try {
       const next=await window.isolated({op:'frame'});
       if(active){set(next);status(false)}
     } catch {if(active) status(true)}
     if(active) timer=setTimeout(poll,65);
   }
   void poll();
   return ()=>{active=false;clearTimeout(timer);void window.isolated({op:'release'}).catch(()=>{})};
 },[]);
 function pointer(e:React.MouseEvent<HTMLDivElement>,op:string,delta=0){
   if(!f)return;
   const r=e.currentTarget.getBoundingClientRect();
   const x=Math.max(0,Math.min(f.width-1,Math.floor((e.clientX-r.left)*f.width/r.width)));
   const y=Math.max(0,Math.min(f.height-1,Math.floor((e.clientY-r.top)*f.height/r.height)));
   send({op,x,y,delta});
 }
 return <div className="screen-page" style={{gap:12}}>
 <div style={{display:'flex',alignItems:'center',gap:12}}>
 <strong>Private browser desktop</strong>
 <span>{offline?'Reconnecting…':f?'Live · '+(f.index+1)+' / '+f.count:'Connecting…'}</span>
 <button onClick={()=>send({op:'new'})}>New window</button>
 <button onClick={()=>send({op:'switch'})}>Next window</button>
 <button onClick={()=>send({op:'reset'})}>Reset session</button>
 <button onClick={host}>Share my Windows screen</button></div>
 <form style={{display:'flex',gap:8}} onSubmit={e=>{
 e.preventDefault();send({op:'go',value:/^https?:/i.test(address)?address:'https://'+address});edit('');
 }}>
 <input style={{flex:1,padding:8}} value={address} placeholder={f?.url||'Enter web address'} onChange={e=>edit(e.target.value)}/>
 <button>Go</button></form>
 {error&&<div role="alert">{error}</div>}
 <div style={{flex:1,minHeight:0,containerType:'size',display:'flex',alignItems:'center',justifyContent:'center',background:'#121820'}}>
 {f&&<div tabIndex={0} style={{position:'relative',width:'min(100cqw, '+100*f.width/f.height+'cqh)',aspectRatio:String(f.width/f.height),cursor:'none',overflow:'hidden',touchAction:'none'}}
 onPointerDown={e=>{e.currentTarget.focus();e.currentTarget.setPointerCapture(e.pointerId);pointer(e,'down')}}
 onPointerUp={e=>pointer(e,'up')} onPointerCancel={()=>send({op:'release'})}
 onBlur={()=>send({op:'release'})}
 onPointerMove={e=>pointer(e,'move')} onWheel={e=>pointer(e,'wheel',e.deltaY*(e.deltaMode?32:1))}
 onKeyDown={e=>{
 if(e.altKey||e.ctrlKey||e.metaKey||e.key==='Tab'&&e.shiftKey)return;
 e.preventDefault();send({op:e.key.length===1?'text':'key',value:e.key});
 }}>
 <img draggable={false} alt="Live browser" style={{position:'absolute',inset:0,width:'100%',height:'100%',display:'block'}} src={f.src}/>
 <svg aria-hidden style={{pointerEvents:'none',position:'absolute',left:100*f.x/f.width+'%',top:100*f.y/f.height+'%',overflow:'visible'}} width="20" height="26">
 {(f.down||f.pulse)&&<circle r="14" fill={f.pulse==='wheel'?'#00bbdd80':'#ff994488'}/>}
 <path d="M0 0L2 21L7 16L12 25L16 23L11 14L19 14Z" fill="white" stroke="#132448" strokeWidth="1.6"/>
 </svg></div>}
 </div></div>
}

