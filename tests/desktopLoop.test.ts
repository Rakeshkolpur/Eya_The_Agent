import {startQuery,IDLE_HELPER} from '../src/main/screen/idleStart';
import {BACKGROUND_HELPER} from '../src/main/screen/inputScript';
import {describe, expect, it, vi} from 'vitest';
import {choices, createDesktopLoop, desktopJob, desktopSteps, requiresStart, type LoopDeps} from '../src/main/screen/desktopLoop';

const apply={kind:'Button',name:'Apply',x:77,y:82,enabled:true,state:''};
const reset={...apply,name:'Reset'};
const project={...apply,kind:'Edit',name:'Project'};

describe('desktop requests',()=>{
  it('keeps quoted text intact and separates actions',()=>{
    const job=desktopJob('On my desktop, in "Work", type "A, then click Reset" into Project then click Apply and scroll down');
    expect(job?.window).toBe('Work');
    expect(desktopSteps(job!.goal)).toEqual(['type "A, then click Reset" into Project','click Apply','scroll down']);
    expect(desktopJob('Tell me about the desktop')).toBeNull();
    expect(requiresStart('Click the Start button, type Chrome and open it')).toBe(true);
    expect(requiresStart('start Chrome')).toBe(false);
  });
  it('does not turn text into a second command',()=>{
    const options=choices([apply,reset,project],'type "click Reset" into Project','click Reset');
    expect([...options.keys()]).toEqual(['type Project [Edit]']);
  });
  it('refuses negated, ambiguous, missing or disabled controls',()=>{
    for(const request of ['do not click Apply','click Apply or Reset','click Missing','click Apply unless busy'])
      expect(choices([apply,reset],request,undefined).size).toBe(0);
    expect(choices([apply,apply,reset],'click Apply',undefined).size).toBe(0);
    expect(choices([{...apply,enabled:false},reset],'click Apply',undefined).size).toBe(0);
  });
});

function setup(){
  const win={handle:4,pid:7,process:'Lab',title:'Example',state:'normal',foreground:true};
  const abort=new AbortController();
  const ctl={checkpoint:vi.fn(async()=>{}),report:vi.fn(),signal:abort.signal};
  const before='Button\tApply\t77\t82\t1\t\nText\tWaiting\t55\t96\t1\t\n';
  const ask=vi.fn(async()=>({ok:true,r:before}));
  const invoke=vi.fn(async()=>({ok:true}));
  const complete=vi.fn(async()=>({text:'{"action":"1"}'}));
  const freshFrame=vi.fn(async()=>true);
  const observedPoint=vi.fn(()=>true);
  const run=createDesktopLoop({
    ai:{complete},tools:{invoke},control:{list:async()=>[win]},ask,
    share:{status:()=>({active:true,frames:1}),freshFrame},
    allowed:()=>true, usable:()=>true,observe:async()=>{},observedPoint
  } as unknown as LoopDeps);
  return {run:(goal='please click Apply')=>run({goal},ctl),win,abort,ask,invoke,complete,freshFrame,observedPoint,ctl,before};
}

describe('desktop loop with simulated responses',()=>{
  it('executes a unique literal without inference and still verifies the result',async()=>{
    const f=setup();
    f.invoke.mockImplementation(async()=>{
      f.ask.mockResolvedValue({ok:true,r:f.before.replace('Waiting','Applied')});
      return {ok:true};
    });
    expect((await f.run('click Apply')).ok).toBe(true);
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.invoke).toHaveBeenCalledTimes(1);
    expect(f.freshFrame).toHaveBeenCalledTimes(1);
  });
  it('waits for the delayed label without issuing a second click or asking for another action',async()=>{
    const f=setup();
    f.invoke.mockImplementation(async()=>{
      f.ask.mockResolvedValueOnce({ok:true,r:f.before}).mockResolvedValue({ok:true,r:f.before.replace('Waiting','Applied')});
      return {ok:true};
    });
    expect((await f.run()).ok).toBe(true);
    expect(f.complete).toHaveBeenCalledTimes(1);
    expect(f.invoke).toHaveBeenCalledTimes(1);
    expect(f.invoke).toHaveBeenCalledWith('desktop_mouse',{action:'click',x:77,y:82});
    expect(f.freshFrame).toHaveBeenCalledTimes(2);
  });
  it('checks for interruption after the model and before sending input',async()=>{
    const f=setup();
    f.complete.mockImplementation(async()=>{f.abort.abort();return {text:'{"action":"1"}'};});
    expect((await f.run()).ok).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
  });
  it('blocks input during pause and rejects concurrent commands',async()=>{
    const f=setup();
    let release!:()=>void;
    f.ctl.checkpoint.mockImplementationOnce(()=>new Promise<void>(resolve=>{release=resolve;}));
    const pending=f.run();
    expect((await f.run()).ok).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
    f.abort.abort();
    release();
    expect((await pending).ok).toBe(false);
  });
  it('stops when foreground changes while deciding',async()=>{
    const f=setup();
    f.complete.mockImplementation(async()=>{f.win.foreground=false;return {text:'{"action":"1"}'};});
    expect((await f.run()).ok).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
  });
  it('refuses an out-of-display target and an invalid model choice',async()=>{
    const f=setup();
    f.observedPoint.mockReturnValue(false);
    expect((await f.run()).ok).toBe(false);
    f.observedPoint.mockReturnValue(true);
    f.complete.mockResolvedValue({text:'{"action":"97"}'});
    expect((await f.run()).ok).toBe(false);
    expect(f.invoke).not.toHaveBeenCalled();
  });
  it('reports a lost stream after dispatch without blindly replaying',async()=>{
    const f=setup();
    f.freshFrame.mockResolvedValue(false);
    expect((await f.run()).message).toContain('No fresh frame');
    expect(f.invoke).toHaveBeenCalledTimes(1);
  });
});

describe('explicit idle-only Windows Start path',()=>{
  it('accepts a literal search and rejects unrelated, negative or multi-line requests',()=>{
    expect(startQuery('Click Start, type Chrome, open it and search for "Windows accessibility" in a new tab')).toBe('Windows accessibility');
    expect(startQuery('Click Start, open Chrome, open a new tab and search for "native controls"')).toBe('native controls');
    const mixed='నా real desktop మీద Start క్లిక్ చేసి Chrome ఓపెన్ చేసి new tab లో Windows accessibility సెర్చ్ చేయి.';
    expect(startQuery(mixed)).toBe('Windows accessibility');
    expect(requiresStart(mixed)).toBe(true);
    expect(startQuery(mixed+' Do something else')).toBeUndefined();
    for(const input of ['Do not click Start, open Chrome and search "x" in a new tab',
      'Click Start, open Chrome and search "x\ny" in a new tab',
      'Click Start, open Chrome and search "https://example.org" in a new tab','open Chrome'])
      expect(startQuery(input)).toBeUndefined();
  });
  it('has no idle operation in the regular input helper',()=>{
    expect(BACKGROUND_HELPER).not.toContain('IdleStep(');
    expect(IDLE_HELPER).toContain('$res = [EyaInput]::IdleStep(');
  });
  it('does not dispatch when consent is refused, aborted, or observation fails',async()=>{
    const work=vi.fn(async()=>({ok:true,message:'done'}));
    const ctl={checkpoint:async()=>{},report:()=>{}};
    const job={goal:'start',startSearch:'Windows accessibility'};
    let consent=false, active=true;
    const loop=createDesktopLoop({
      allowed:()=>true,observe:async()=>{},share:{status:()=>({active})},
      confirmStart:async()=>consent,searchWhileIdle:work
    } as unknown as LoopDeps);
    expect((await loop(job,ctl)).ok).toBe(false);
    consent=true;
    expect((await loop(job,{...ctl,signal:AbortSignal.abort()})).ok).toBe(false);
    active=false;
    expect((await loop(job,ctl)).ok).toBe(false);
    expect(work).not.toHaveBeenCalled();
    active=true;
    expect((await loop(job,ctl)).ok).toBe(true);
    expect(work).toHaveBeenCalledTimes(1);
  });
});
