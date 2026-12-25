Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @"
using System;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public class Demo : Form {
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 protected override bool ShowWithoutActivation { get { return true; } }
 [StructLayout(LayoutKind.Sequential)] struct Last { public uint size, tick; }
 [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Last value);
 public static void WaitForQuiet(){
   var sample=new Last {size=8};
   for(int i=0;i<160;i++){
     if(GetLastInputInfo(ref sample) && unchecked((uint)Environment.TickCount-sample.tick)>1800) return;
     System.Threading.Thread.Sleep(100);
   }
 }
 public Demo(){
  StartPosition=FormStartPosition.Manual; Left=120;Top=130;Width=315;Height=155;
  Text="Eya control test";TopMost=true;
  var box=new TextBox{Top=14,Left=15,Width=215,AccessibleName="Eya fixture field"};
  var button=new Button{Text="Eya fixture button",Top=50,Left=15,Width=210,Height=35};
  Controls.Add(box); Controls.Add(button);
  var start=Cursor.Position;
  var focus=GetForegroundWindow();
  int changes=0,samples=0,focusChanges=0;
  var timer=new Timer{Interval=20};
  timer.Tick+=(s,e)=>{samples++;if(Cursor.Position!=start)changes++;if(GetForegroundWindow()!=focus)focusChanges++;};
  Shown+=(s,e)=>{
    start=Cursor.Position;focus=GetForegroundWindow();timer.Start();
    foreach(Control ctrl in Controls){
      var p=ctrl.PointToScreen(new System.Drawing.Point(12,10));
      Console.WriteLine(p.X+" "+p.Y);
    }
  };
  var verify=new Timer{Interval=350};
  button.Click+=(s,e)=>{Console.WriteLine("Clicked:"+box.Text);verify.Start();};
  verify.Tick+=(s,e)=>{verify.Stop();Console.WriteLine(samples+" "+changes+" "+focusChanges);};
 }
}
"@
[Demo]::SetProcessDPIAware() | Out-Null
[Demo]::WaitForQuiet()
[System.Windows.Forms.Application]::Run([Demo]::new())
