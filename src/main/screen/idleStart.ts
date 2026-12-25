import { BACKGROUND_HELPER } from './inputScript';
import { ReaderProcess } from '../writing/ReaderProcess';
import type { LoopControl } from './desktopLoop';

// The opt-in foreground code is absent from Eya's normal input helper.
// This worker has its own lifetime and only accepts the stages below.
const idleMethods = String.raw`
    // Only compiled in the per-request, consented foreground helper.
    [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint size,tick; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    static uint Stamp(){
        var info=new LastInput {size=8};
        if(!GetLastInputInfo(ref info))throw new Exception("Cannot monitor input");
        return info.tick;
    }
    // Count WM_INPUT notifications only. Never read or store an event payload.
    // The message-only window belongs to this one-shot helper and dies with it.
    [StructLayout(LayoutKind.Sequential)] struct Device {
        public ushort page,usage; public uint flags; public IntPtr target;
    }
    [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(Device[] devices,uint count,uint size);
    [StructLayout(LayoutKind.Sequential)] struct Header {
        public uint type,size;public IntPtr device,wParam;
    }
    [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr h,uint command,out Header header,ref uint size,uint headerSize);
    static int events, baseline, synthetic;
    static volatile bool sending;
    static int packetLimit;
    static Thread monitor;
    sealed class Watcher:System.Windows.Forms.NativeWindow {
        public bool Start(){
            var p=new System.Windows.Forms.CreateParams();p.Parent=new IntPtr(-3);
            CreateHandle(p);
            var devices=new Device[]{
                new Device{page=1,usage=2,flags=256,target=Handle},
                new Device{page=1,usage=6,flags=256,target=Handle}};
            return RegisterRawInputDevices(devices,2,(uint)Marshal.SizeOf(typeof(Device)));
        }
        protected override void WndProc(ref System.Windows.Forms.Message m){
            if(m.Msg==0xFF){
                Header header;
                uint size=(uint)Marshal.SizeOf(typeof(Header));
                bool read=GetRawInputData(m.LParam,0x10000005,out header,ref size,size)==size;
                // Never discount any mouse or touchpad event. Only discount device-less
                // keyboard notifications within our own bounded SendInput burst.
                if(!read || !sending || header.type!=1 || header.device!=IntPtr.Zero ||
                   Interlocked.Increment(ref synthetic)>packetLimit)Interlocked.Increment(ref events);
            }
            base.WndProc(ref m);
        }
    }
    static void Watch(){
        if(monitor!=null)return;
        var ready=new ManualResetEvent(false);bool ok=false;
        monitor=new Thread(delegate(){
            var window=new Watcher();
            ok=window.Start();
            ready.Set();
            if(ok)System.Windows.Forms.Application.Run();
            GC.KeepAlive(window);
        });
        monitor.IsBackground=true;monitor.SetApartmentState(ApartmentState.STA);monitor.Start();
        if(!ready.WaitOne(3000)||!ok)throw new Exception("Input monitoring unavailable");
    }
    static uint stamp;
    static POINT pointer;
    static IntPtr prior,chrome;
    static bool armed=false;
    static string Front(){
        uint pid; GetWindowThreadProcessId(GetForegroundWindow(),out pid);
        try{using(var p=Process.GetProcessById((int)pid))return p.ProcessName.ToLowerInvariant();}
        catch{return "";}
    }
    static bool Shell(){
        string app=Front();
        return app=="startmenuexperiencehost" || app=="searchapp" || app=="searchhost" || app=="searchui";
    }
    static bool KeysHeld(){
        foreach(int k in new int[]{1,2,4,5,6,16,17,18,27,91,92})if(GetAsyncKeyState(k)<0)return true;
        return false;
    }
    static void Guard(){
        POINT now;
        if(!armed || !GetCursorPos(out now) || now.x!=pointer.x || now.y!=pointer.y ||
            KeysHeld() || monitor==null || !monitor.IsAlive || Thread.VolatileRead(ref events)!=baseline || stamp!=Stamp()){
            armed=false;
            POINT p;GetCursorPos(out p);
            throw new Exception("Input changed. Stopped. mouse="+(p.x!=pointer.x || p.y!=pointer.y)+" held="+KeysHeld()+" packets="+synthetic+" events="+(events-baseline)+" timestamp="+(stamp!=Stamp())+" focus="+Front()+" pointer="+p.x+","+p.y);
        }
    }
    static string Progress(string label){
        Guard();
        return label+" focus="+Front()+" pointer="+pointer.x+","+pointer.y;
    }
    static INPUT Press(ushort code,bool unicode,bool up){
        INPUT input=new INPUT();input.type=1;
        if(unicode)input.u.ki.wScan=code;else input.u.ki.wVk=code;
        input.u.ki.dwFlags=(uint)((unicode?4:0)|(up?2:0));
        return input;
    }
    // One short atomic burst per verified field. No clipboard or system pointer changes.
    static void SendKeysTo(IntPtr hwnd,INPUT[] packets){
        Guard();
        if(hwnd==IntPtr.Zero || GetForegroundWindow()!=hwnd)throw new Exception("Window changed");
        synthetic=0; packetLimit=packets.Length; sending=true;
        try{
            if(SendInput((uint)packets.Length,packets,sizeOfInput)!=packets.Length)
                throw new Exception("Keyboard input refused");
            stamp=Stamp();
            Thread.Sleep(90);
        }finally{sending=false;}
        Guard();
    }
    static void TextTo(IntPtr hwnd,string text,bool unicode){
        var keys=new List<INPUT>();
        foreach(char c in text){
            keys.Add(Press(c,unicode,false));keys.Add(Press(c,unicode,true));
        }
        SendKeysTo(hwnd,keys.ToArray());
    }
    static void Enter(IntPtr hwnd){
        SendKeysTo(hwnd,new INPUT[]{Press(13,false,false),Press(13,false,true)});
    }
    static void ShowTarget(AutomationElement el){
        var r=el.Current.BoundingRectangle;
        if(r.IsEmpty || r.Width<2 || r.Height<2 || el.Current.IsOffscreen || !el.Current.IsEnabled)
            throw new Exception("Target is hidden or disabled");
        int x=(int)(r.Left+r.Width/2),y=(int)(r.Top+r.Height/2);
        Travel(x,y); Guard(); Place(x,y,true);
    }
    static bool ChromeActive(){
        return chrome!=IntPtr.Zero && GetForegroundWindow()==chrome && Front()=="chrome";
    }
    static AutomationElement Omnibox(){
        if(!ChromeActive())return null;
        var e=AutomationElement.FocusedElement;
        uint pid;GetWindowThreadProcessId(chrome,out pid);
        if(e==null || e.Current.ProcessId!=pid || e.Current.ControlType!=ControlType.Edit ||
           e.Current.IsPassword || e.Current.IsOffscreen || !e.Current.HasKeyboardFocus ||
           !e.Current.Name.ToLowerInvariant().Contains("address"))return null;
        return e;
    }
    static string ReadAddress(AutomationElement el){
        object p;
        if(el==null || !el.TryGetCurrentPattern(ValuePattern.Pattern,out p))return null;
        return ((ValuePattern)p).Current.Value;
    }
    static bool dispatching;
    static string LaunchResult(){
        if(!Shell())throw new Exception("Start search lost focus");
        IntPtr h=GetForegroundWindow();
        var root=AutomationElement.FromHandle(h);
        var cache=new CacheRequest();
        foreach(var p in new AutomationProperty[]{AutomationElement.NameProperty,
            AutomationElement.ControlTypeProperty,AutomationElement.IsOffscreenProperty,
            AutomationElement.IsEnabledProperty})cache.Add(p);
        int matches=0;
        using(cache.Activate()){
            var nodes=root.FindAll(TreeScope.Descendants,Condition.TrueCondition);
            foreach(AutomationElement el in nodes){
                var data=el.Cached;
                string name=(data.Name??"").Trim();
                if(!name.StartsWith("Google Chrome",StringComparison.OrdinalIgnoreCase))continue;
                matches++;
                if(data.IsOffscreen || !data.IsEnabled || data.ControlType==ControlType.Edit)continue;
                string rest=name.Substring(13).Trim(' ',',','\n','\r','-');
                if(rest!="" && !rest.StartsWith("App",StringComparison.OrdinalIgnoreCase) &&
                    !rest.StartsWith("Desktop app",StringComparison.OrdinalIgnoreCase))continue;
                object action;
                var node=el;
                for(int i=0;i<3 && node!=null;i++,node=TreeWalker.ControlViewWalker.GetParent(node)){
                    var kind=node.Current.ControlType;
                    if(kind!=ControlType.ListItem && kind!=ControlType.Button && kind!=ControlType.Hyperlink &&
                       kind!=ControlType.DataItem && kind!=ControlType.MenuItem)continue;
                    if(!node.Current.Name.StartsWith("Google Chrome",StringComparison.OrdinalIgnoreCase))break;
                    bool invoke=node.TryGetCurrentPattern(InvokePattern.Pattern,out action);
                    object selected;
                    bool isSelected=node.Current.HasKeyboardFocus ||
                        (node.TryGetCurrentPattern(SelectionItemPattern.Pattern,out selected) &&
                         ((SelectionItemPattern)selected).Current.IsSelected);
                    if(!invoke && !isSelected)continue;
                    ShowTarget(node);
                    if(!Shell() || GetForegroundWindow()!=h || el.Current.Name.Trim()!=name)throw new Exception("Result changed");
                    Guard();
                    dispatching=true;
                    if(invoke){((InvokePattern)action).Invoke();stamp=Stamp();} else Enter(h);
                    return Progress("Chrome result "+(invoke?"invoked":"selected"));
                }
            }
            return "wait search nodes="+nodes.Count+" matches="+matches;
        }
    }

    public static string IdleStep(string step,string query){
        Dpi();
        if(step=="inspect"){
            POINT p;GetCursorPos(out p);
            var tray=FindWindow("Shell_TrayWnd",null);
            var b=AutomationElement.FromHandle(tray).FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.NameProperty,"Start"));
            return "focus="+Front()+" pointer="+p.x+","+p.y+(b==null?" no Start match":" startClass="+b.Current.ClassName+" native="+(b.Current.NativeWindowHandle!=0));
        }
        if(step=="idle"){
            Watch();baseline=Thread.VolatileRead(ref events);
            uint last=Stamp();
            if(unchecked((uint)Environment.TickCount-last)<7000 || KeysHeld())return "wait idle";
            prior=GetForegroundWindow();
            if(prior==IntPtr.Zero || Shell() || !GetCursorPos(out pointer))
                throw new Exception("Close Start and return to an ordinary window first");
            stamp=last;armed=true;
            return Progress("idle");
        }
        Guard();
        if(step=="restore"){
            HidePointer();
            if(GetForegroundWindow()!=prior && (Shell()||ChromeActive())){
                Guard();
                if(!SetForegroundWindow(prior))return Progress("restore refused");
            }
            return Progress(GetForegroundWindow()==prior?"restored":"focus changed");
        }
        try{
            switch(step){
                case "start":{
                    IntPtr tray=FindWindow("Shell_TrayWnd",null);
                    var button=AutomationElement.FromHandle(tray).FindFirst(TreeScope.Descendants,
                        new PropertyCondition(AutomationElement.NameProperty,"Start"));
                    if(button==null || button.Current.ControlType!=ControlType.Button)
                        throw new Exception("Real Start button unavailable");
                    var invoke=(InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern);
                    ShowTarget(button);
                    if(GetForegroundWindow()!=prior || button.Current.Name!="Start")throw new Exception("Start changed");
                    Guard();invoke.Invoke();
                    Thread.Sleep(120);stamp=Stamp();
                    return Progress("Start invoked");
                }
                case "type":{
                    if(!Shell())return "wait Start";
                    var h=GetForegroundWindow();
                    if(!Shell())return "wait Start";
                    TextTo(h,"CHROME",false);
                    return Progress("typed Chrome");
                }
                case "launch":dispatching=false;return LaunchResult();
                case "tab":{
                    if(Front()!="chrome")return "wait Chrome";
                    chrome=GetForegroundWindow();
                    if(!ChromeActive())throw new Exception("Chrome not foreground");
                    SendKeysTo(chrome,new INPUT[]{Press(17,false,false),Press(84,false,false),Press(84,false,true),Press(17,false,true)});
                    return Progress("Ctrl+T");
                }
                case "fill":{
                    if(!ChromeActive())throw new Exception("Lost Chrome");
                    var title=AutomationElement.FromHandle(chrome).Current.Name;
                    if(!title.StartsWith("New Tab",StringComparison.OrdinalIgnoreCase))return "wait new tab";
                    var address=Omnibox();
                    if(address==null || ReadAddress(address)!="")return "wait empty address";
                    ShowTarget(address);
                    if(ReadAddress(Omnibox())!="")throw new Exception("Address changed");
                    TextTo(chrome,query,true);
                    return Progress("new tab address filled");
                }
                case "submit":{
                    if(!ChromeActive())throw new Exception("Lost Chrome before submit");
                    if(ReadAddress(Omnibox())!=query)return "wait query read-back";
                    Enter(chrome);
                    return Progress("verified query and submitted");
                }
                case "result":{
                    if(!ChromeActive())throw new Exception("Lost Chrome during navigation");
                    var root=AutomationElement.FromHandle(chrome);
                    if(root.Current.Name.IndexOf(query,StringComparison.OrdinalIgnoreCase)<0)return "wait search title";
                    var doc=root.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Document));
                    if(doc==null || doc.Current.IsOffscreen || doc.Current.Name.IndexOf(query,StringComparison.OrdinalIgnoreCase)<0)
                        return "wait search document";
                    var link=doc.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Hyperlink));
                    if(link==null)return "wait results";
                    return Progress("verified search title, document and link");
                }
                default:throw new Exception("Invalid idle command");
            }
        }catch(ElementNotAvailableException){
            // Do not retry a potentially dispatched Invoke or keyboard action.
            if((step=="launch" && !dispatching) || step=="result" || step=="fill" || step=="submit")return "wait refreshed control";
            throw;
        }
    }
`;

export const IDLE_HELPER = BACKGROUND_HELPER.replace('    static string Describe(',idleMethods+'\n    static string Describe(')
  .replace(/\$res = \[EyaInput\]::Background[^\n]*/, () => '$res = [EyaInput]::IdleStep([string]$req.cmd, [string]$req.s)');

export function startQuery(text:string):string|undefined {
  const match=/^(?:please\s+)?(?:on my (?:real )?desktop,?\s+)?click (?:the )?start(?: button)?[, ]+(?:then )?(?:type ["“]?(?:google )?chrome["”]?[, ]+(?:and )?open (?:it|chrome)|open (?:google )?chrome)[, ]+(?:and |then )?(?:open (?:a )?new tab (?:and |then )?search(?: for)? ["“]([^"”]+)["”]|search(?: for)? ["“]([^"”]+)["”] in (?:a )?new tab)[.!]?$/i.exec(text.trim());
  const telugu=/^(?:నా (?:real desktop|డెస్క్‌టాప్) మీద )?(?:Start|స్టార్ట్)(?: బటన్)? క్లిక్ చేసి (?:Chrome|క్రోమ్) ఓపెన్ చేసి (?:new tab|కొత్త ట్యాబ్)\s*లో (?:["“]([^"”]+)["”]|([^"”]+?)) (?:సెర్చ్|సర్చ్) (?:చేయి|చెయ్యి)[.!]?$/i.exec(text.trim());
  const q=(match?.[1]??match?.[2]??telugu?.[1]??telugu?.[2])?.trim();
  return q && validQuery(q) ? q : undefined;
}

function validQuery(q:string):boolean {
  // Searches only. Exclude URL schemes, pasted commands, control characters and multiline input.
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ,'-]{0,119}$/u.test(q);
}

const stages = [
  ['idle',90000], ['start',6000], ['type',8000], ['launch',14500],
  ['tab',20000], ['fill',12500], ['submit',6000], ['result',25000]
] as const;

export async function idleSearch(dir:string,query:string,ctl:LoopControl,allowed:()=>boolean){
  if(!validQuery(query))return {ok:false,message:'Give a short plain search phrase.'};
  const helper = new ReaderProcess(dir,undefined,15000,{fileName:'idle-search.ps1',text:IDLE_HELPER});
  const stop=()=>helper.close();
  ctl.signal?.addEventListener('abort',stop,{once:true});
  let armed=false;
  let stage:string='initialization';
  let outcome={ok:false,message:'Search interrupted.'};
  try {
    for(const [name,limit] of stages){
      stage=name;
      const deadline=Date.now()+limit;
      let previous='';
      for(;;){
        await ctl.checkpoint();
        if(ctl.signal?.aborted || !allowed())throw Error('Stopped or permission changed.');
        if(Date.now()>=deadline)throw Error('Timed out. '+previous);
        const reply=await helper.ask({cmd:name,s:query},12000);
        if(!reply?.ok)throw Error(String(reply?.why??'Windows helper unavailable.'));
        const message=String(reply.r);
        if(message!==previous)ctl.report(message);
        if(!message.startsWith('wait ')){
          if(name==='idle')armed=true;
          break;
        }
        previous=message;
        await new Promise(resolve=>setTimeout(resolve,name==='idle'?250:140));
      }
    }
    outcome={ok:true,message:'Verified the search page in a new Chrome tab.'};
  }catch(error){
    outcome={ok:false,message:'Stopped at '+stage+'. '+(error instanceof Error?error.message:String(error))};
  }finally{
    if(armed && !ctl.signal?.aborted && allowed()){
      const restored=await helper.ask({cmd:'restore'},2000);
      if(restored?.ok)ctl.report(String(restored.r));
      if(!restored?.ok || !String(restored.r).startsWith('restored '))
        outcome.message+=' Previous foreground could not be restored safely.';
    }
    ctl.signal?.removeEventListener('abort',stop);
    helper.close();
  }
  return outcome;
}
