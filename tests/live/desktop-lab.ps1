param([Parameter(Mandatory=$true)][string]$OutputPath)
# Build a native WinForms target in the test's temporary directory, with no network or file access.
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputAssembly $OutputPath -OutputType ConsoleApplication -TypeDefinition @"
using System;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public class DeskLab:Form {
 [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
 protected override CreateParams CreateParams {get{var cp=base.CreateParams;cp.ExStyle|=0x08000000;return cp;}}
 protected override bool ShowWithoutActivation {get{return true;}}
 [STAThread] public static void Main(){SetProcessDPIAware();Application.Run(new DeskLab());}
 DeskLab(){
  Text="Eya sample workspace";StartPosition=FormStartPosition.Manual;
  Left=50;Top=150;Width=330;Height=335;TopMost=true;
  var field=new TextBox{Left=16,Top=14,Width=250,AccessibleName="Project"};
  var apply=new Button{Left=16,Top=52,Height=34,Width=104,Text="Apply"};
  var reset=new Button{Left=146,Top=52,Height=34,Width=110,Text="Reset"};
  var status=new Label{Left=16,Top=96,Width=255,Text="Ready"};
  var list=new ListBox{Left=16,Top=123,Width=260,Height=109,AccessibleName="Entries"};
  for(int i=1;i<=50;i++)list.Items.Add("Row "+i);
  var hint=new Label{Left=16,Top=238,Width=290,Height=48,Text="Input test: move the mouse and briefly hold Shift in another window while this form is visible."};
  Controls.AddRange(new Control[]{field,apply,reset,status,list,hint});
  var delay=new Timer{Interval=1300};
  delay.Tick+=(s,e)=>{delay.Stop();status.Text="Applied "+field.Text;Console.WriteLine("APPLIED "+(field.Text=="Orchid"));};
  apply.Click+=(s,e)=>{Console.WriteLine("CLICK");delay.Start();};
  reset.Click+=(s,e)=>{status.Text="Reset";Console.WriteLine("RESET");};
  field.TextChanged+=(s,e)=>Console.WriteLine("TEXT "+(field.Text=="Orchid"));
  int top=0, moves=0,focus=0,shifts=0,n=0,otherFocus=0; bool shift=false;
  var p=Cursor.Position;
  var last=GetForegroundWindow();
  var tick=new Timer{Interval=20};
  tick.Tick+=(s,e)=>{
   var current=GetForegroundWindow();
   if(current==Handle)focus++;
   if(current!=last)otherFocus++;
   last=current;
   if(Cursor.Position!=p)moves++;
   p=Cursor.Position;
   bool held=GetAsyncKeyState(16)<0;
   if(held)shifts++;
   if(held!=shift)Console.WriteLine("SHIFT "+held+" moves="+moves+" focus="+focus);
   shift=held;
   if(top!=list.TopIndex){top=list.TopIndex;Console.WriteLine("TOP "+top);}
   if(++n%25==0)Console.WriteLine("SAMPLES "+n+" moves="+moves+" shift="+shifts+" targetFocus="+focus+" focusChanges="+otherFocus);
  };
  Shown+=(s,e)=>{
    var screen=Screen.FromControl(this).Bounds;
    var points="CENTERS "+screen.Left+" "+screen.Top+" "+screen.Width+" "+screen.Height;
    foreach(var c in new Control[]{field,apply,list}){
      var center=c.PointToScreen(new System.Drawing.Point(c.Width/2,c.Height/2));
      points+=" "+center.X+" "+center.Y;
    }
    Console.WriteLine(points);
    last=GetForegroundWindow();Console.WriteLine("READY "+Handle);tick.Start();};
 }
}
"@
