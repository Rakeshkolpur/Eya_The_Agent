/** Compiled inside EyaInput. The independent pointer never borrows the global input queue. */
export const BACKGROUND_INPUT = String.raw`
    sealed class PointerWindow : System.Windows.Forms.Form
    {
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override System.Windows.Forms.CreateParams CreateParams {
            get {
                var p = base.CreateParams;
                p.ExStyle |= 0x080800A0; // NOACTIVATE, LAYERED, TOOLWINDOW, TRANSPARENT
                return p;
            }
        }
        bool active;
        System.Windows.Forms.Timer feedback = new System.Windows.Forms.Timer();
        System.Windows.Forms.Timer hide = new System.Windows.Forms.Timer();
        public PointerWindow() {
            FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
            ShowInTaskbar = false;
            AutoScaleMode = System.Windows.Forms.AutoScaleMode.None;
            StartPosition = System.Windows.Forms.FormStartPosition.Manual;
            BackColor = TransparencyKey = System.Drawing.Color.Lime;
            Size = new System.Drawing.Size(40, 44);
            TopMost = true;
            feedback.Interval = 1800;
            feedback.Tick += delegate { feedback.Stop(); active=false; Invalidate(); };
            hide.Interval = 4200;
            hide.Tick += delegate { hide.Stop(); Hide(); };
        }
        protected override void OnPaint(System.Windows.Forms.PaintEventArgs e) {
            var g = e.Graphics;
            var path = new System.Drawing.Point[] {
                new System.Drawing.Point(5,5), new System.Drawing.Point(7,33),
                new System.Drawing.Point(14,26), new System.Drawing.Point(21,39),
                new System.Drawing.Point(27,36), new System.Drawing.Point(20,23),
                new System.Drawing.Point(31,22)
            };
            g.FillPolygon(active ? System.Drawing.Brushes.DeepPink : System.Drawing.Brushes.BlueViolet, path);
            using (var pen = new System.Drawing.Pen(System.Drawing.Color.White, 2)) g.DrawPolygon(pen, path);
            if (active) g.FillEllipse(System.Drawing.Brushes.DeepPink, 0, 0, 10, 10);
        }
        public void Place(int x, int y, bool pressed) {
            feedback.Stop();
            active = pressed;
            if(pressed)feedback.Start();
            Location = new System.Drawing.Point(x-5,y-5);
            if(!Visible) Show();
            Invalidate();
            Update();
            hide.Stop();
            hide.Start();
        }
    }
    static PointerWindow marker;
    static int px, py;
    static bool positioned, visible = true, replace;
    static AutomationElement edit, checkedElement;
    static int checkedX, checkedY;
    static string original;
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr z, int x, int y, int w, int ht, uint flags);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr wp, IntPtr lp, uint flags, uint ms, out IntPtr result);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern int GetClassName(IntPtr h, StringBuilder name, int length);
    [DllImport("user32.dll", EntryPoint="SendMessageTimeoutW", CharSet=CharSet.Unicode)]
    static extern IntPtr SetTextTimeout(IntPtr h, uint message, IntPtr wp, string text, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
    static void Dpi() {
        try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {}
    }
    static void HidePointer() {
        if(marker!=null) marker.Invoke(new Action(marker.Hide));
    }
    static void Place(int x, int y, bool pressed) {
        px=x; py=y; positioned=true;
        if(!visible)return;
        if(marker==null){
            var ready = new ManualResetEvent(false);
            var thread = new Thread(delegate() {
                Dpi();
                marker = new PointerWindow();
                var handle = marker.Handle;
                ready.Set();
                System.Windows.Forms.Application.Run();
            });
            thread.IsBackground=true;
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            if(!ready.WaitOne(3000))throw new Exception("Pointer display unavailable");
        }
        marker.Invoke(new Action(delegate { marker.Place(x,y,pressed); }));
    }
    static void Travel(int x, int y) {
        int fromX=positioned?px:x, fromY=positioned?py:y;
        for(int i=1;i<=14;i++){
            Place(fromX+(x-fromX)*i/14,fromY+(y-fromY)*i/14,false);
            Thread.Sleep(14);
        }
    }
    static AutomationElement At(int x,int y) {
        HidePointer();
        return AutomationElement.FromPoint(new System.Windows.Point(x,y));
    }
    static string Unsupported() {
        throw new Exception("This control does not support the requested background action.");
    }
    static string Target(AutomationElement e, string cmd, int amount, string expectedName) {
        if(e==null || !e.Current.IsEnabled || e.Current.IsPassword || e.Current.IsOffscreen)return Unsupported();
        object pattern;
        if(cmd=="scroll"){
            for(int i=0;i<12 && e!=null;i++,e=TreeWalker.ControlViewWalker.GetParent(e)){
                // UIA ScrollPattern on a WinForms ListBox took focus during a live test.
                // Use the documented list-box messages only on verified native lists.
                if(e.Current.ControlType!=ControlType.List)continue;
                if(expectedName!="" && e.Current.Name!=expectedName)return Unsupported();
                var box=new IntPtr(e.Current.NativeWindowHandle);
                var cls=new StringBuilder(256);
                uint pid;
                GetWindowThreadProcessId(box,out pid);
                if(box==IntPtr.Zero || pid!=e.Current.ProcessId || GetClassName(box,cls,256)==0)return Unsupported();
                var kind=cls.ToString().ToLowerInvariant();
                if(kind!="listbox" && !kind.StartsWith("windowsforms10.listbox."))return Unsupported();
                IntPtr first,count,result,after;
                if(SendMessageTimeout(box,0x18E,IntPtr.Zero,IntPtr.Zero,2,500,out first)==IntPtr.Zero ||
                   SendMessageTimeout(box,0x18B,IntPtr.Zero,IntPtr.Zero,2,500,out count)==IntPtr.Zero ||
                   first.ToInt32()<0 || count.ToInt32()<1)return Unsupported();
                int next=Math.Max(0,Math.Min(count.ToInt32()-1,first.ToInt32()-amount));
                // The control may have scrolled even when SendMessageTimeout expires.
                // Read back the index before deciding. Never send a second scroll.
                SendMessageTimeout(box,0x197,new IntPtr(next),IntPtr.Zero,2,1500,out result);
                for(int pass=0;pass<3;pass++){
                    if(SendMessageTimeout(box,0x18E,IntPtr.Zero,IntPtr.Zero,2,750,out after)!=IntPtr.Zero &&
                       after.ToInt32()>=0 && (amount>0 ? after.ToInt32()<first.ToInt32() : after.ToInt32()>first.ToInt32()))
                        return "OK";
                    Thread.Sleep(55);
                }
                throw new Exception("No list movement verified. The scroll was not repeated.");
            }
            return Unsupported();
        }
        if(e.Current.ControlType==ControlType.Edit && e.TryGetCurrentPattern(ValuePattern.Pattern,out pattern)){
            var v=(ValuePattern)pattern;
            if(v.Current.IsReadOnly)return Unsupported();
            original=v.Current.Value;
            edit=e;
            return "OK";
        }
        if(e.Current.ControlType==ControlType.Button && e.TryGetCurrentPattern(InvokePattern.Pattern,out pattern)){
            var button=new IntPtr(e.Current.NativeWindowHandle);
            var cls=new StringBuilder(256);
            if(button!=IntPtr.Zero)GetClassName(button,cls,256);
            var kind=cls.ToString().ToLowerInvariant();
            if(kind=="button" || kind.StartsWith("windowsforms10.button.")){
                // Send the button's normal BN_CLICKED notification to its owner without moving focus.
                IntPtr parent=GetParent(button), result;
                uint pid;
                GetWindowThreadProcessId(parent,out pid);
                if(parent==IntPtr.Zero || pid!=e.Current.ProcessId ||
                   SendMessageTimeout(parent,0x111,new IntPtr(GetDlgCtrlID(button)&65535),button,2,1500,out result)==IntPtr.Zero)
                    throw new Exception("The button owner did not respond.");
            }
            else return Unsupported();
        }
        // Generic Invoke, Toggle and Select providers may take focus. Never perform them
        // in independent mode. Browser controls are handled by the page bridge instead.
        else return Unsupported();
        return "OK";
    }
    static string DragCaption(int x,int y,int tx,int ty) {
        HidePointer();
        POINT p; p.x=x;p.y=y;
        IntPtr h=GetAncestor(WindowFromPoint(p),2), hit;
        RECT r;
        if(h==IntPtr.Zero || !GetWindowRect(h,out r) ||
           SendMessageTimeout(h,0x84,IntPtr.Zero,new IntPtr((y<<16)|(x&65535)),2,300,out hit)==IntPtr.Zero ||
           hit.ToInt32()!=2)return Unsupported();
        for(int i=1;i<=18;i++){
            int dx=(tx-x)*i/18,dy=(ty-y)*i/18;
            if(!SetWindowPos(h,IntPtr.Zero,r.l+dx,r.t+dy,0,0,0x15))return Unsupported();
            Place(x+dx,y+dy,true);
            Thread.Sleep(18);
        }
        Place(tx,ty,false);
        return "OK";
    }
    // Keep the UI Automation client warm. A single cache request supplies the state
    // and geometry. Never read text values or expose password fields to a planner.
    static string Scene(IntPtr h, int expectedPid) {
        uint pid;
        GetWindowThreadProcessId(h,out pid);
        if(pid!=expectedPid)throw new Exception("Target window changed");
        var root=AutomationElement.FromHandle(h);
        if(root.Current.IsOffscreen)throw new Exception("Target window is hidden");
        var req=new CacheRequest();
        var a=AutomationElement.NameProperty;
        foreach(var p in new AutomationProperty[]{a,AutomationElement.ControlTypeProperty,
            AutomationElement.BoundingRectangleProperty,AutomationElement.IsOffscreenProperty,
            AutomationElement.IsPasswordProperty,AutomationElement.IsEnabledProperty,
            ScrollPattern.VerticalScrollPercentProperty,TogglePattern.ToggleStateProperty,
            SelectionItemPattern.IsSelectedProperty})req.Add(p);
        var result=new StringBuilder();
        using(req.Activate()){
            // Exclude list rows and non-actionable decoration at the provider.
            // A long list otherwise copies every row and pattern for every step.
            var type=AutomationElement.ControlTypeProperty;
            var items=root.FindAll(TreeScope.Descendants,new OrCondition(
                new PropertyCondition(type,ControlType.Button),new PropertyCondition(type,ControlType.Edit),
                new PropertyCondition(type,ControlType.Text),new PropertyCondition(type,ControlType.List),
                new PropertyCondition(type,ControlType.Hyperlink),new PropertyCondition(type,ControlType.TabItem),
                new PropertyCondition(type,ControlType.MenuItem),new PropertyCondition(type,ControlType.CheckBox)));
            int count=0;
            foreach(AutomationElement e in items){
                var info=e.Cached;
                if(info.IsOffscreen || info.IsPassword)continue;
                var box=info.BoundingRectangle;
                if(box.IsEmpty || box.Width<2 || box.Height<2)continue;
                string kind=info.ControlType.ProgrammaticName.Substring(12);
                string name=(info.Name??"").Replace("\t"," ").Replace("\r"," ").Replace("\n"," ").Trim();
                if(name.Length>120)name=name.Substring(0,120);
                string state="";
                // Read state from the same cached snapshot as position and label.
                // Querying each list row's Current pattern costs a cross-process round trip.
                var percent=e.GetCachedPropertyValue(ScrollPattern.VerticalScrollPercentProperty,true);
                var toggle=e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty,true);
                var selected=e.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty,true);
                if(percent is double && (double)percent>=0)
                    state="scroll="+((double)percent).ToString("F2",CultureInfo.InvariantCulture);
                else if(toggle is ToggleState)state="toggle="+toggle;
                else if(selected is bool)state="selected="+selected;
                if(name=="" && state=="")continue;
                result.AppendFormat("{0}\t{1}\t{2}\t{3}\t{4}\t{5}\n",kind,name,
                    (int)(box.Left+box.Width/2),(int)(box.Top+box.Height/2),info.IsEnabled?1:0,state);
                if(++count>=160)break;
            }
        }
        return result.ToString();
    }

    public static string Background(string cmd,string a,string b,string c,string d,string s) {
        Dpi();
        switch(cmd){
            case "windows":return EyaWin.List();
            case "scene":return Scene(new IntPtr(long.Parse(a)),Num(b));
            case "cursorstyle": visible=a!="off"; if(!visible)HidePointer();return "OK";
            case "cursorstate": return marker!=null && marker.Visible?"on":"off";
            case "where": return positioned?px+" "+py:"";
            case "move": Travel(Num(a),Num(b));return "OK";
            case "under":{
                checkedX=Num(a);checkedY=Num(b);
                checkedElement=At(checkedX,checkedY);
                POINT p;p.x=checkedX;p.y=checkedY;
                IntPtr window=GetAncestor(WindowFromPoint(p),2);
                uint pid;GetWindowThreadProcessId(window,out pid);
                return window.ToInt64()+"\t"+pid+"\t"+Describe(checkedElement);
            }
            case "click":case "scroll":case "drag":{
                edit=null;replace=false;original=null;
                int x=Num(a),y=Num(b);
                Travel(x,y);
                var e=At(x,y);
                var prior=checkedElement;checkedElement=null;
                if(prior==null || checkedX!=x || checkedY!=y || !Automation.Compare(prior,e))
                    throw new Exception("Target changed. Inspect the control before acting.");
                if(GetAncestor(WindowFromPoint(new POINT{x=x,y=y}),2)==FindWindow("Shell_TrayWnd",null))
                    throw new Exception("The Windows taskbar requires shared foreground input.");
                if(cmd=="drag")return DragCaption(x,y,Num(c),Num(d));
                if(cmd=="click" && (c!="left" || d!="1"))return Unsupported();
                Place(x,y,true);
                try{return Target(e,cmd,cmd=="scroll"?Num(c):0,s);}
                finally{Place(x,y,true);}
            }
            case "focused":return Describe(edit);
            case "type":case "key":{
                if(edit==null || edit.Current.IsPassword || !edit.Current.IsEnabled || edit.Current.IsOffscreen)return Unsupported();
                var value=(ValuePattern)edit.GetCurrentPattern(ValuePattern.Pattern);
                if(value.Current.IsReadOnly || value.Current.Value!=original){
                    edit=null;throw new Exception("The field changed. Select it again.");
                }
                if(cmd=="key"){
                    if(s.ToLowerInvariant()=="ctrl+a"){replace=true;return "OK";}
                    return Unsupported();
                }
                string next=replace?s:original+s;
                replace=false;
                // ValuePattern.SetValue can focus an edit control even when called in the background.
                // Address a verified standard text box directly, without synthesizing keyboard events.
                var hwnd=new IntPtr(edit.Current.NativeWindowHandle);
                var cls=new StringBuilder(256);
                if(hwnd==IntPtr.Zero || GetClassName(hwnd,cls,256)==0)return Unsupported();
                var kind=cls.ToString().ToLowerInvariant();
                if(kind!="edit" && !kind.StartsWith("windowsforms10.edit.") && !kind.StartsWith("richedit"))return Unsupported();
                uint pid;
                GetWindowThreadProcessId(hwnd,out pid);
                if(pid!=edit.Current.ProcessId)return Unsupported();
                IntPtr result;
                if(SetTextTimeout(hwnd,12,IntPtr.Zero,next,2,1000,out result)==IntPtr.Zero || result==IntPtr.Zero)
                    throw new Exception("The field did not accept text.");
                if(value.Current.Value!=next)throw new Exception("The app did not accept the text.");
                original=next;
                return "OK";
            }
            case "screen":case "vscreen":case "winrect":case "capbtn":case "findui":
            case "foreground":case "taskbar":case "ping":return Do(cmd,a,b,c,d,s);
            default:return Unsupported();
        }
    }
`;
