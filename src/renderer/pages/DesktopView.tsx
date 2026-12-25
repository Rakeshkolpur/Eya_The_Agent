import React, {useEffect, useRef, useState} from 'react';
import {applications, mapPoint, type DesktopAction, type DesktopResponse} from '../../shared/desktop';

declare global {
  interface Window { desktop: (action: DesktopAction) => Promise<DesktopResponse> }
}

const keys: Record<string,string> = {
  Enter:'Return', Backspace:'BackSpace', ArrowLeft:'Left', ArrowUp:'Up', ArrowDown:'Down',
  ArrowRight:'Right', PageDown:'Next', PageUp:'Prior', ' ':'space'
};

export function DesktopView({browser,host}:{browser:()=>void;host:()=>void}) {
  const [session,show] = useState<DesktopResponse>();
  const [error,report] = useState('');
  const [confirm,ask] = useState(false);
  const display = useRef<HTMLDivElement>(null);
  const move = useRef<DesktopAction>();
  const moving = useRef(false);
  const frame = session?.frame;
  const live = session?.state === 'live';
  const stopped = session?.state === 'stopped';

  useEffect(()=>{
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    async function refresh(){
      let delay=350;
      try {
        const next=await window.desktop({op:'frame'});
        if(active)show(next);
        if(next.state==='live')delay=40;
      } catch {
        if(active)report('Lost connection. Retrying…');
      }
      if(active)timer=setTimeout(refresh,delay);
    }
    void refresh();
    return ()=>{
      active=false;
      move.current=undefined;
      clearTimeout(timer);
      void window.desktop({op:'release'}).catch(()=>{});
    };
  },[]);

  async function send(action:DesktopAction) {
    try {
      const response=await window.desktop(action);
      if(action.op==='start'||action.op==='stop')show(response);
      report('');
    } catch(e) { report(String(e)); }
  }

  function pointer(e:React.MouseEvent, op:DesktopAction['op'], delta=0) {
    if(!frame || !display.current)return;
    const box=display.current.getBoundingClientRect();
    const action={op,...mapPoint(e.clientX,e.clientY,box,frame),right:e.button===2,delta};
    if(op!=='move'){
      move.current=undefined;
      void send(action);
      return;
    }
    move.current=action;
    if(moving.current)return;
    moving.current=true;
    void (async()=>{
      while(move.current){
        const next=move.current;
        move.current=undefined;
        await send(next);
      }
      moving.current=false;
    })();
  }

  function keyboard(e:React.KeyboardEvent) {
    if(['Shift','Control','Alt','Meta'].includes(e.key)||e.metaKey)return;
    e.preventDefault();
    e.stopPropagation();
    if(e.key.length===1&&!e.ctrlKey&&!e.altKey)void send({op:'text',value:e.key});
    else {
      const value=[e.ctrlKey?'ctrl':'',e.altKey?'alt':'',e.shiftKey?'shift':'',keys[e.key]??e.key].filter(Boolean).join('+');
      void send({op:'key',value});
    }
  }

  return <section className="screen-page guest">
    <div className="page-head"><h1>Independent desktop</h1>
      <span role="status">{live?'Live':session?.state==='starting'?'Starting Linux…':session?.reason}</span>
      {session&&!stopped && <button style={{marginLeft:'auto'}} onClick={()=>ask(true)}>End session</button>}
    </div>
    {confirm && <div>Closing this session discards guest files and windows. <button onClick={()=>ask(false)}>Keep working</button>
      <button onClick={()=>{ask(false);void send({op:'stop'})}}>Discard session</button></div>}
    {error && <div role="alert">{error}</div>}
    {live && <div className="guest-bar">
      {applications.map(value=><button key={value} onClick={()=>void send({op:'launch',value})}>{value}</button>)}
      <button onClick={()=>void send({op:'key',value:'alt+Tab'})}>Switch window</button>
      <button onClick={()=>void send({op:'key',value:'alt+F4'})}>Close window</button>
    </div>}
    <div className="guest-stage">
      {frame ? <div ref={display} tabIndex={0} className="guest-display" style={{
        width:'min(100cqw, '+100*frame.width/frame.height+'cqh)',aspectRatio:String(frame.width/frame.height)}}
        onPointerDown={e=>{e.currentTarget.focus();e.currentTarget.setPointerCapture(e.pointerId);pointer(e,'down')}}
        onPointerUp={e=>pointer(e,'up')} onPointerMove={e=>pointer(e,'move')}
        onPointerCancel={()=>void send({op:'release'})}
        onBlur={()=>void send({op:'release'})} onContextMenu={e=>e.preventDefault()}
        onWheel={e=>pointer(e,'wheel',e.deltaY*(e.deltaMode?32:1))}
        onKeyDown={keyboard}>
        <img alt="Linux desktop" draggable={false} src={frame.src}/>
      </div> : <div style={{textAlign:'center'}}>
        {session?.state==='starting' ? <p>Booting the guest and opening the browser…</p> : session &&
        <><h2>Linux workspace</h2><p>Separate windows, pointer and keyboard. Files last until the session ends.</p>
        <button onClick={()=>void send({op:'start'})}>{stopped?'Start desktop':'Start fresh session'}</button></>}
      </div>}
    </div>
    {frame && <div className="guest-bar"><span style={{flex:1,overflow:'hidden',whiteSpace:'nowrap'}}>{frame.title || 'Desktop'}</span>
      <span>{frame.down?'Pressed · ':frame.scrolling?'Scrolling · ':''}{frame.x}, {frame.y} · {frame.width} × {frame.height}</span></div>}
    {stopped && <div className="guest-bar"><button onClick={browser}>Browser only</button><button onClick={host}>Share Windows screen</button></div>}
  </section>;
}
