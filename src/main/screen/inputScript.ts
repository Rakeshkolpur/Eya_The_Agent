import { WINDOW_OBSERVER } from '../windowsApi/windowControl';
import { BACKGROUND_INPUT } from './backgroundInput';
/**
 * The helper that works the mouse and the keyboard like a person does: one PowerShell program that stays running (starting one per click costs about
 * a second) and is spoken to one JSON line at a time, the same way the Word helper is (see writing/ReaderProcess).
 *
 * It moves the REAL Windows cursor, along a gentle curve that speeds up and slows down (so anyone watching sees one cursor go to the thing, as a hand
 * would), then presses. Keys and text go in through SendInput, so any application takes them (the Start menu too).
 *
 * The pointer is shared with the person (the owner's decision, 25 Dec 2026): moving the mouse never stops her. She waits for their hand to come to rest, does
 * her click, and puts the pointer back where they had it. Esc, while it glides or types, stops the action ("interrupted") and nothing more is done.
 *
 * Coordinates are real screen pixels (the helper says it is DPI aware, so a scaled screen is not a problem).
 * This is C# 5 (Windows PowerShell 5.1 compiles it): no string interpolation, no ?. operator.
 */
function helper(background: boolean) { return String.raw`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing,System.Windows.Forms
$refs = @([Windows.Automation.AutomationElement].Assembly.Location, [Windows.Automation.ControlType].Assembly.Location, [System.Windows.Point].Assembly.Location, [System.Drawing.Bitmap].Assembly.Location, [System.Windows.Forms.Form].Assembly.Location)
$src = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

// The sound of the default speakers (Windows Core Audio): read and set exactly, which the volume keys cannot do.
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class EyaSoundDevices { }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IEyaDeviceEnumerator { int Unused(); [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IEyaDevice device); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IEyaDevice { [PreserveSig] int Activate(ref Guid id, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object found); }
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IEyaVolume {
    int A(IntPtr n); int B(IntPtr n); int C(out int n); int D(float level, ref Guid context);
    [PreserveSig] int SetLevel(float level, ref Guid context);
    int E(out float level);
    [PreserveSig] int GetLevel(out float level);
    int F(uint channel, float level, ref Guid context); int G(uint channel, float level, ref Guid context); int H(uint channel, out float level); int I(uint channel, out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}

public static class EyaInput
{
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x; public int y; }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int l; public int t; public int r; public int b; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
    [StructLayout(LayoutKind.Sequential)] struct ICONINFO { public bool fIcon; public int xHotspot; public int yHotspot; public IntPtr hbmMask; public IntPtr hbmColor; }
    [DllImport("user32.dll")] static extern bool SetSystemCursor(IntPtr hcur, uint id);
    [DllImport("user32.dll")] static extern IntPtr CopyIcon(IntPtr h);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, IntPtr pv, uint flags);
    [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr hIcon, out ICONINFO info);
    [DllImport("user32.dll")] static extern IntPtr CreateIconIndirect(ref ICONINFO info);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
    [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
    [StructLayout(LayoutKind.Sequential)] struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT at; }
    [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO info);
    [DllImport("user32.dll")] static extern IntPtr LoadCursor(IntPtr instance, int id);
    [DllImport("user32.dll", EntryPoint = "GetWindowLong")] static extern int WindowStyle(IntPtr h, int index);
    [DllImport("user32.dll", EntryPoint = "SetForegroundWindow")] static extern bool BringForward(IntPtr h);
    [DllImport("user32.dll", EntryPoint = "keybd_event")] static extern void TapKey(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT monitor; public RECT work; public uint flags; }
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO info);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);

    static Random rnd = new Random();
    static Dictionary<string, ushort> keys = new Dictionary<string, ushort>();
    static int sizeOfInput = Marshal.SizeOf(typeof(INPUT));

    public static void Init()
    {
        try { SetProcessDPIAware(); } catch (Exception) { }
        string[] ctrl = { "ctrl", "control" };
        foreach (string n in ctrl) keys[n] = 0x11;
        keys["alt"] = 0x12; keys["shift"] = 0x10;
        string[] win = { "win", "windows", "super", "cmd" };
        foreach (string n in win) keys[n] = 0x5B;
        keys["enter"] = 0x0D; keys["return"] = 0x0D; keys["tab"] = 0x09; keys["esc"] = 0x1B; keys["escape"] = 0x1B; keys["space"] = 0x20;
        keys["backspace"] = 0x08; keys["delete"] = 0x2E; keys["del"] = 0x2E; keys["insert"] = 0x2D;
        keys["home"] = 0x24; keys["end"] = 0x23; keys["pageup"] = 0x21; keys["pagedown"] = 0x22;
        keys["up"] = 0x26; keys["down"] = 0x28; keys["left"] = 0x25; keys["right"] = 0x27;
        for (int i = 1; i <= 12; i++) keys["f" + i.ToString(CultureInfo.InvariantCulture)] = (ushort)(0x6F + i);
        for (char c = 'a'; c <= 'z'; c++) keys[c.ToString()] = (ushort)(0x41 + (c - 'a'));
        for (char c = '0'; c <= '9'; c++) keys[c.ToString()] = (ushort)(0x30 + (c - '0'));
        keys["-"] = 0xBD; keys["="] = 0xBB; keys["/"] = 0xBF; keys["."] = 0xBE; keys[","] = 0xBC; keys[";"] = 0xBA;
        keys["medianext"] = 0xB0; keys["mediaprev"] = 0xB1; keys["mediaplaypause"] = 0xB3;
    }


    // ---------------------------------------------------------------------------------------- Eya's own cursor
    // While Eya works the mouse, the arrow on the screen is Eya's own (a violet pointer with a pink dot), not the laptop's: the system's arrow, text and hand cursors are
    // swapped for it, and given back (SPI_SETCURSORS) a moment after the last action, the moment the person takes the mouse, and when this program ends. A flag file in the
    // temp folder says "swapped"; a program that starts and finds it (the last one was killed before it could give the cursors back) gives them back first.
    static readonly Stopwatch clock = Stopwatch.StartNew();
    static readonly object cursorLock = new object();
    static IntPtr eyaCursor = IntPtr.Zero;
    static bool swapped = false;
    static bool ownStyle = true;
    static long lastAction = 0;
    static Timer idleTimer = null;
    static readonly string flagFile = Path.Combine(Path.GetTempPath(), "eya-cursor-swapped.flag");
    static readonly uint[] swapIds = { 32512, 32513, 32649, 32650, 32514, 32515, 32648 };

    static IntPtr BuildCursor()
    {
        int n = 48;
        using (System.Drawing.Bitmap bmp = new System.Drawing.Bitmap(n, n, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
        using (System.Drawing.Graphics g = System.Drawing.Graphics.FromImage(bmp))
        {
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.Clear(System.Drawing.Color.Transparent);
            System.Drawing.PointF[] arrow = {
                new System.Drawing.PointF(4f, 4f), new System.Drawing.PointF(4f, 34f), new System.Drawing.PointF(11.5f, 27.5f),
                new System.Drawing.PointF(17f, 40f), new System.Drawing.PointF(23f, 37.5f), new System.Drawing.PointF(17.5f, 25.5f), new System.Drawing.PointF(27.5f, 25.5f) };
            System.Drawing.PointF[] shadow = new System.Drawing.PointF[arrow.Length];
            for (int i = 0; i < arrow.Length; i++) shadow[i] = new System.Drawing.PointF(arrow[i].X + 2.5f, arrow[i].Y + 3f);
            using (System.Drawing.SolidBrush sh = new System.Drawing.SolidBrush(System.Drawing.Color.FromArgb(80, 20, 10, 50))) g.FillPolygon(sh, shadow);
            using (System.Drawing.Pen outline = new System.Drawing.Pen(System.Drawing.Color.White, 4.2f))
            {
                outline.LineJoin = System.Drawing.Drawing2D.LineJoin.Round;
                g.DrawPolygon(outline, arrow);
            }
            using (System.Drawing.Drawing2D.LinearGradientBrush fill = new System.Drawing.Drawing2D.LinearGradientBrush(new System.Drawing.PointF(4f, 4f), new System.Drawing.PointF(24f, 40f), System.Drawing.Color.FromArgb(255, 167, 139, 250), System.Drawing.Color.FromArgb(255, 91, 33, 182)))
                g.FillPolygon(fill, arrow);
            // the pink dot at the foot of the arrow: what says "this is Eya's"
            using (System.Drawing.SolidBrush ring = new System.Drawing.SolidBrush(System.Drawing.Color.White)) g.FillEllipse(ring, 29f, 31f, 14f, 14f);
            using (System.Drawing.SolidBrush dot = new System.Drawing.SolidBrush(System.Drawing.Color.FromArgb(255, 244, 114, 182))) g.FillEllipse(dot, 31.2f, 33.2f, 9.6f, 9.6f);
            IntPtr hicon = bmp.GetHicon();
            ICONINFO ii;
            if (!GetIconInfo(hicon, out ii)) { DestroyIcon(hicon); return IntPtr.Zero; }
            ii.fIcon = false;
            ii.xHotspot = 4;
            ii.yHotspot = 4;
            IntPtr cur = CreateIconIndirect(ref ii);
            if (ii.hbmColor != IntPtr.Zero) DeleteObject(ii.hbmColor);
            if (ii.hbmMask != IntPtr.Zero) DeleteObject(ii.hbmMask);
            DestroyIcon(hicon);
            return cur;
        }
    }

    static void CursorOn()
    {
        lastAction = clock.ElapsedMilliseconds;
        if (!ownStyle) return;
        lock (cursorLock)
        {
            if (swapped) return;
            try
            {
                if (eyaCursor == IntPtr.Zero) eyaCursor = BuildCursor();
                if (eyaCursor == IntPtr.Zero) return;
                try { File.WriteAllText(flagFile, "1"); } catch (Exception) { }
                foreach (uint id in swapIds) SetSystemCursor(CopyIcon(eyaCursor), id);
                swapped = true;
                if (idleTimer == null) idleTimer = new Timer(CursorIdle, null, 400, 400);
            }
            catch (Exception) { }
        }
    }

    static void CursorIdle(object state)
    {
        if (swapped && clock.ElapsedMilliseconds - lastAction > 2500) CursorOff();
    }

    public static void CursorOff()
    {
        lock (cursorLock)
        {
            if (!swapped && !File.Exists(flagFile)) return;
            try { SystemParametersInfo(0x57, 0, IntPtr.Zero, 0); } catch (Exception) { }
            swapped = false;
            try { File.Delete(flagFile); } catch (Exception) { }
        }
    }

    static Exception Interrupted()
    {
        CursorOff();
        return new Exception("interrupted");
    }

    // ---------------------------------------------------------------------------------------- one pointer, two people
    // Windows has one mouse pointer and one typing cursor, so the two of them take turns, in fractions of a second.
    static uint sentAt = 0;                        // when she last put input in herself (Environment.TickCount)
    static int leftX = -100000, leftY = -100000;   // where she last left the pointer
    const int HAND_STILL_MS = 500;                 // their hand this still: a good moment
    const int PATIENCE_MS = 4000;                  // then she takes the pointer anyway (a palm resting on the pad must not hold her up for ever)

    static void Sent() { sentAt = unchecked((uint)Environment.TickCount); }

    // Milliseconds since the PERSON used mouse or keyboard; very large when the last input was her own.
    static long PersonQuiet()
    {
        LASTINPUTINFO last = new LASTINPUTINFO();
        last.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (!GetLastInputInfo(ref last) || unchecked((int)(last.dwTime - sentAt)) <= 40) return 600000;
        return unchecked((uint)Environment.TickCount - last.dwTime);
    }

    static Exception MovedOn()
    {
        CursorOff();
        return new Exception("another window came to the front just then, so I did not touch it; look at the screen again");
    }

    // Before she touches anything: waits for their hand. Gives where their pointer is, and true when they were using the mouse just now.
    // If they brought another window to the front while she waited, she does nothing: her picture of the screen is old.
    static bool Courtesy(out POINT theirs)
    {
        GetCursorPos(out theirs);
        bool inUse = PersonQuiet() < 3000 && (Math.Abs(theirs.x - leftX) > 3 || Math.Abs(theirs.y - leftY) > 3);
        IntPtr front = GetForegroundWindow();
        bool waited = false;
        Stopwatch w = Stopwatch.StartNew();
        while (PersonQuiet() < HAND_STILL_MS && w.ElapsedMilliseconds < PATIENCE_MS)
        {
            if (EscDown()) throw Interrupted();
            waited = true;
            Thread.Sleep(40);
        }
        if (waited && GetForegroundWindow() != front) throw MovedOn();
        GetCursorPos(out theirs);
        return inUse;
    }

    static void PointerBack(POINT theirs)
    {
        Thread.Sleep(140);          // (the program takes the click before the arrow leaves)
        MoveInput(theirs.x, theirs.y);
        leftX = theirs.x; leftY = theirs.y;
        CursorOff();                // (their arrow looks like theirs again)
    }

    static bool Held(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

    static int Num(string s)
    {
        double d;
        if (!double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out d)) throw new Exception("bad number: " + s);
        return (int)Math.Round(d);
    }

    static void Mouse(uint flags, uint data)
    {
        INPUT[] a = new INPUT[1];
        a[0].type = 0;
        a[0].u.mi.dwFlags = flags;
        a[0].u.mi.mouseData = data;
        SendInput(1, a, sizeOfInput);
        Sent();
    }

    // A move made as REAL mouse input (the way a hand on a mouse makes it), so every program feels it as a mouse move: a web page sees its hover, its mouse-move events.
    // (SetCursorPos alone only puts the arrow somewhere; Chrome can miss it.)
    static void MoveInput(int x, int y) { MouseAt(0, x, y); }

    // A button goes down (or up) with the arrow put on the spot in the same event, so a nudge from the person's hand cannot shift the press.
    static void MouseAt(uint flags, int x, int y)
    {
        int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
        if (vw < 2 || vh < 2) { SetCursorPos(x, y); if (flags != 0) Mouse(flags, 0); return; }
        INPUT[] a = new INPUT[1];
        a[0].type = 0;
        a[0].u.mi.dx = (int)Math.Round((x - vx) * 65535.0 / (vw - 1));
        a[0].u.mi.dy = (int)Math.Round((y - vy) * 65535.0 / (vh - 1));
        a[0].u.mi.dwFlags = 0x0001u | 0x8000u | 0x4000u | flags;
        SendInput(1, a, sizeOfInput);
        Sent();
    }

    static bool Extended(ushort vk)
    {
        return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || (vk >= 0xAD && vk <= 0xB3);
    }

    static void KeyVk(ushort vk, bool up)
    {
        INPUT[] a = new INPUT[1];
        a[0].type = 1;
        a[0].u.ki.wVk = vk;
        a[0].u.ki.dwFlags = (up ? 2u : 0u) | (Extended(vk) ? 1u : 0u);
        SendInput(1, a, sizeOfInput);
        Sent();
    }

    static void KeyChar(char c, bool up)
    {
        INPUT[] a = new INPUT[1];
        a[0].type = 1;
        a[0].u.ki.wScan = c;
        a[0].u.ki.dwFlags = 4u | (up ? 2u : 0u);
        SendInput(1, a, sizeOfInput);
        Sent();
    }

    static bool EscDown()
    {
        return (GetAsyncKeyState(0x1B) & 0x8000) != 0;
    }

    static void Glide(int tx, int ty, int ms)
    {
        CursorOn();
        POINT p;
        GetCursorPos(out p);
        double sx = p.x, sy = p.y;
        double dx = tx - sx, dy = ty - sy;
        double dist = Math.Sqrt(dx * dx + dy * dy);
        leftX = tx; leftY = ty;
        if (dist < 3) { MoveInput(tx, ty); SetCursorPos(tx, ty); return; }
        if (ms <= 0) ms = (int)Math.Max(90, Math.Min(320, 60 + dist * 0.18));
        double nx = -dy / dist, ny = dx / dist;
        double bend = Math.Min(70, dist * 0.09) * (rnd.Next(2) == 0 ? -1 : 1);
        double cx = sx + dx * 0.5 + nx * bend, cy = sy + dy * 0.5 + ny * bend;
        int steps = Math.Max(10, ms / 8);
        Stopwatch sw = Stopwatch.StartNew();
        for (int i = 1; i <= steps; i++)
        {
            double t = (double)i / steps;
            double e = t < 0.5 ? 4 * t * t * t : 1 - Math.Pow(-2 * t + 2, 3) / 2;
            double x = (1 - e) * (1 - e) * sx + 2 * (1 - e) * e * cx + e * e * tx;
            double y = (1 - e) * (1 - e) * sy + 2 * (1 - e) * e * cy + e * e * ty;
            if (EscDown()) throw Interrupted();
            MoveInput((int)Math.Round(x), (int)Math.Round(y));
            int wait = (int)(ms * t) - (int)sw.ElapsedMilliseconds;
            if (wait > 0) Thread.Sleep(wait);
        }
        MoveInput(tx, ty);
        SetCursorPos(tx, ty);
    }

    static void Click(string button, int count, int x, int y)
    {
        uint down = 2, up = 4;
        if (button == "right") { down = 8; up = 16; }
        if (button == "middle") { down = 32; up = 64; }
        Thread.Sleep(rnd.Next(20, 40));
        for (int i = 0; i < count; i++)
        {
            MouseAt(down, x, y);
            Thread.Sleep(rnd.Next(28, 55));
            MouseAt(up, x, y);
            if (i + 1 < count) Thread.Sleep(rnd.Next(45, 90));
        }
    }

    static void TypeText(string text, int delay)
    {
        for (int i = 0; i < text.Length; i++)
        {
            char c = text[i];
            if (EscDown()) throw Interrupted();
            // (a click, Alt or the Windows key from their side: the rest would be typed somewhere else)
            if (Held(0x01) || Held(0x02) || Held(0x12) || Held(0x5B)) throw new Exception("you clicked somewhere else while I was typing, so I stopped typing; part of it may be typed");
            if (c == '\r') continue;
            if (c == '\n') { KeyVk(0x0D, false); KeyVk(0x0D, true); }
            else if (c == '\t') { KeyVk(0x09, false); KeyVk(0x09, true); }
            else { KeyChar(c, false); KeyChar(c, true); }
            Thread.Sleep(delay + rnd.Next(0, Math.Max(1, delay / 2)));
        }
    }

    static void Combo(string combo)
    {
        string[] parts = combo.ToLowerInvariant().Split('+');
        List<ushort> codes = new List<ushort>();
        foreach (string raw in parts)
        {
            string p = raw.Trim();
            if (p == "") continue;
            ushort vk;
            if (!keys.TryGetValue(p, out vk)) throw new Exception("unknown key: " + p);
            codes.Add(vk);
        }
        if (codes.Count == 0) throw new Exception("no key");
        for (int i = 0; i < codes.Count; i++) { KeyVk(codes[i], false); Thread.Sleep(12); }
        Thread.Sleep(25);
        for (int i = codes.Count - 1; i >= 0; i--) { KeyVk(codes[i], true); Thread.Sleep(8); }
    }

    ${BACKGROUND_INPUT}
    // ---------------------------------------------------------------- seeing the screen (from this running program: tens of milliseconds, not a new start)
    static System.Drawing.Rectangle MonitorOf(IntPtr h) { return MonitorOf(h, false); }

    // (working: without the task bar, whose clock and icons change on their own)
    static System.Drawing.Rectangle MonitorOf(IntPtr h, bool working)
    {
        MONITORINFO mi = new MONITORINFO();
        mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
        if (!GetMonitorInfo(MonitorFromWindow(h, h == IntPtr.Zero ? 1u : 2u), ref mi)) return new System.Drawing.Rectangle(0, 0, GetSystemMetrics(0), GetSystemMetrics(1));
        RECT r = working ? mi.work : mi.monitor;
        return System.Drawing.Rectangle.FromLTRB(r.l, r.t, r.r, r.b);
    }

    static System.Drawing.Bitmap Grab(System.Drawing.Rectangle box)
    {
        System.Drawing.Bitmap full = new System.Drawing.Bitmap(box.Width, box.Height, System.Drawing.Imaging.PixelFormat.Format32bppRgb);
        using (System.Drawing.Graphics g = System.Drawing.Graphics.FromImage(full)) g.CopyFromScreen(box.Left, box.Top, 0, 0, box.Size);
        return full;
    }

    static byte[] pixels;

    // A small grey picture (128 x 72 averages) to tell whether anything changed, with how long the person has left mouse and keyboard alone,
    // whether Windows shows its "busy" pointer, and which window is in front.
    static string Eyes()
    {
        IntPtr front = GetForegroundWindow();
        System.Drawing.Rectangle box = MonitorOf(front, true);
        int[] sum = new int[128 * 72];
        int[] count = new int[128 * 72];
        using (System.Drawing.Bitmap full = Grab(box))
        {
            System.Drawing.Imaging.BitmapData data = full.LockBits(new System.Drawing.Rectangle(0, 0, box.Width, box.Height), System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppRgb);
            int stride = data.Stride;
            if (pixels == null || pixels.Length != stride * box.Height) pixels = new byte[stride * box.Height];
            Marshal.Copy(data.Scan0, pixels, 0, pixels.Length);
            full.UnlockBits(data);
            for (int y = 0; y < box.Height; y += 3)
            {
                int row = (y * 72 / box.Height) * 128;
                for (int x = 0; x < box.Width; x += 3)
                {
                    int i = y * stride + x * 4;
                    int cell = row + x * 128 / box.Width;
                    sum[cell] += (pixels[i] * 29 + pixels[i + 1] * 150 + pixels[i + 2] * 77) >> 8;
                    count[cell]++;
                }
            }
        }
        byte[] grey = new byte[128 * 72];
        for (int c = 0; c < grey.Length; c++) grey[c] = (byte)(count[c] == 0 ? 0 : sum[c] / count[c]);
        LASTINPUTINFO last = new LASTINPUTINFO();
        last.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        GetLastInputInfo(ref last);
        uint idle = unchecked((uint)Environment.TickCount - last.dwTime);
        bool busy = false;
        CURSORINFO ci = new CURSORINFO();
        ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
        if (GetCursorInfo(ref ci)) busy = ci.hCursor == LoadCursor(IntPtr.Zero, 32514) || ci.hCursor == LoadCursor(IntPtr.Zero, 32650);
        return idle.ToString(CultureInfo.InvariantCulture) + " " + (busy ? "1" : "0") + " " + front.ToInt64().ToString(CultureInfo.InvariantCulture) + "\t" + Convert.ToBase64String(grey);
    }

    // The picture the AI is shown: the monitor in use, made no larger than maxSide, as a JPEG.
    static string Snap(int maxSide, int quality)
    {
        System.Drawing.Rectangle box = MonitorOf(GetForegroundWindow());
        double scale = Math.Min(1.0, (double)maxSide / Math.Max(box.Width, box.Height));
        int w = (int)Math.Round(box.Width * scale), h = (int)Math.Round(box.Height * scale);
        System.Drawing.Imaging.ImageCodecInfo jpeg = null;
        foreach (System.Drawing.Imaging.ImageCodecInfo codec in System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders()) if (codec.MimeType == "image/jpeg") jpeg = codec;
        System.Drawing.Imaging.EncoderParameters how = new System.Drawing.Imaging.EncoderParameters(1);
        how.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
        using (System.Drawing.Bitmap full = Grab(box))
        using (System.Drawing.Bitmap small = new System.Drawing.Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppRgb))
        using (MemoryStream bytes = new MemoryStream())
        {
            using (System.Drawing.Graphics g = System.Drawing.Graphics.FromImage(small))
            {
                g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBilinear;
                g.DrawImage(full, 0, 0, w, h);
            }
            small.Save(bytes, jpeg, how);
            return box.Left + " " + box.Top + " " + box.Width + " " + box.Height + "\t" + Convert.ToBase64String(bytes.ToArray());
        }
    }

    static string Clean(string text, int max)
    {
        string t = (text ?? "").Replace("\t", " ").Replace("\r", " ").Replace("\n", " ").Trim();
        return t.Length > max ? t.Substring(0, max) : t;
    }

    static readonly HashSet<string> woken = new HashSet<string>();

    // Chrome, Edge and apps built like them only describe what is inside a page once somebody has asked. The first time for a window (and title)
    // this asks, and waits until the inside of the page is there.
    static void Wake(AutomationElement root, IntPtr h, string title)
    {
        try
        {
            StringBuilder kind = new StringBuilder(64);
            GetClassName(h, kind, kind.Capacity);
            if (!kind.ToString().StartsWith("Chrome_WidgetWin", StringComparison.Ordinal)) return;
            Condition page = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document);
            for (int i = 0; i < 6; i++)
            {
                AutomationElement doc = root.FindFirst(TreeScope.Descendants, page);
                if (doc != null && TreeWalker.ControlViewWalker.GetFirstChild(doc) != null) return;
                // (some windows have no page at all: that is only waited for once)
                if (i == 0 && woken.Contains(h.ToInt64() + "|" + title)) return;
                Thread.Sleep(150);
            }
            if (woken.Count > 200) woken.Clear();
            woken.Add(h.ToInt64() + "|" + title);
        }
        catch (Exception) { }
    }

    // When the person has just typed in Eya's bar, the bar holds the keyboard; letting go of it Windows often hands it to the task bar instead of
    // the program that was being used. This gives it to the topmost ordinary window that is not Eya's (own: her process ids).
    static string GiveBack(string own)
    {
        HashSet<uint> mine = new HashSet<uint>();
        foreach (string part in own.Split(',')) { uint n; if (uint.TryParse(part, out n)) mine.Add(n); }
        IntPtr front = GetForegroundWindow();
        uint pid = 0;
        GetWindowThreadProcessId(front, out pid);
        StringBuilder kind = new StringBuilder(64);
        if (front != IntPtr.Zero) GetClassName(front, kind, kind.Capacity);
        string c = kind.ToString();
        if (front != IntPtr.Zero && !mine.Contains(pid) && c != "Shell_TrayWnd" && c != "Shell_SecondaryTrayWnd") return "kept";
        foreach (string row in EyaWin.List().Split('\n'))
        {
            string[] f = row.Split('\t');
            long handle;
            uint owner;
            if (f.Length < 8 || !long.TryParse(f[0], out handle) || !uint.TryParse(f[1], out owner)) continue;
            if (mine.Contains(owner) || f[3] == "minimized" || f[7] == "Program Manager") continue;
            IntPtr h = new IntPtr(handle);
            // (windows that float above everything are not what was being worked in)
            if ((WindowStyle(h, -20) & 0x8) != 0) continue;
            TapKey(0x12, 0, 0, UIntPtr.Zero);
            TapKey(0x12, 0, 2, UIntPtr.Zero);
            Sent();
            BringForward(h);
            return "gave " + f[2];
        }
        return "none";
    }

    // "get", "set 40", "change -10", "mute", "unmute": answers "level muted" (a level of 0 to 100).
    static string Volume(string what)
    {
        IEyaDeviceEnumerator devices = (IEyaDeviceEnumerator)new EyaSoundDevices();
        IEyaDevice speakers;
        if (devices.GetDefaultAudioEndpoint(0, 1, out speakers) != 0 || speakers == null) return "none";
        Guid id = typeof(IEyaVolume).GUID;
        object found;
        if (speakers.Activate(ref id, 23, IntPtr.Zero, out found) != 0) return "none";
        IEyaVolume volume = (IEyaVolume)found;
        float level;
        volume.GetLevel(out level);
        int now = (int)Math.Round(level * 100);
        string[] parts = what.Split(' ');
        Guid context = Guid.Empty;
        if (parts[0] == "set" || parts[0] == "change")
        {
            int n = int.Parse(parts[1], CultureInfo.InvariantCulture);
            now = Math.Max(0, Math.Min(100, parts[0] == "set" ? n : now + n));
            volume.SetLevel(now / 100f, ref context);
            volume.SetMute(false, ref context);
        }
        else if (parts[0] == "mute") volume.SetMute(true, ref context);
        else if (parts[0] == "unmute") volume.SetMute(false, ref context);
        bool muted;
        volume.GetMute(out muted);
        return now.ToString(CultureInfo.InvariantCulture) + " " + (muted ? "1" : "0");
    }

    static Thread pressing;

    // Presses a button of the window in front by its name ("Skip" on an advert), without moving the mouse. names: "a|b". title: only when the window's title has it.
    static string Press(string names, string title)
    {
        IntPtr h = GetForegroundWindow();
        if (h == IntPtr.Zero) return "none";
        if (pressing != null && pressing.IsAlive) return "busy";
        string result = "none";
        pressing = new Thread(delegate() { try { result = PressIn(h, names, title); } catch (Exception) { } });
        pressing.IsBackground = true;
        pressing.Start();
        pressing.Join(2500);
        return result;
    }

    static string PressIn(IntPtr h, string names, string title)
    {
        AutomationElement root = AutomationElement.FromHandle(h);
        string heading = root.Current.Name ?? "";
        if (title != "" && heading.IndexOf(title, StringComparison.OrdinalIgnoreCase) < 0) return "elsewhere";
        Wake(root, h, Clean(heading, 120));
        Condition wanted = new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button), new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
        CacheRequest cache = new CacheRequest();
        cache.Add(AutomationElement.NameProperty);
        AutomationElementCollection found;
        using (cache.Activate()) found = root.FindAll(TreeScope.Descendants, wanted);
        foreach (string want in names.ToLowerInvariant().Split('|'))
        {
            foreach (AutomationElement e in found)
            {
                if ((e.Cached.Name ?? "").Trim().ToLowerInvariant() != want) continue;
                object pattern;
                if (e.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) { ((InvokePattern)pattern).Invoke(); return "pressed"; }
            }
        }
        return "none";
    }

    static Thread reading;

    // A window that is hung or enormous must not keep the mouse waiting: the reading is done on the side, for a few seconds at most.
    static string Elements(int max)
    {
        IntPtr h = GetForegroundWindow();
        if (h == IntPtr.Zero) return "";
        string found = null;
        if (reading == null || !reading.IsAlive)
        {
            reading = new Thread(delegate() { try { found = ElementsOf(h, max); } catch (Exception) { } });
            reading.IsBackground = true;
            reading.Start();
            if (reading.Join(max <= 0 ? 1000 : 2500) && found != null) return found;
        }
        uint pid = 0;
        GetWindowThreadProcessId(h, out pid);
        string proc = "", title = "";
        try { Process p = Process.GetProcessById((int)pid); proc = p.ProcessName; title = Clean(p.MainWindowTitle, 120); } catch (Exception) { }
        return h.ToInt64().ToString(CultureInfo.InvariantCulture) + "\t" + pid + "\t" + proc + "\t" + title;
    }

    // The window in front, and the things in it that can be clicked or typed into, with where they are. Password boxes carry no name.
    static string ElementsOf(IntPtr h, int max)
    {
        uint pid = 0;
        GetWindowThreadProcessId(h, out pid);
        string proc = "", title = "";
        try { proc = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
        AutomationElement root = null;
        try { root = AutomationElement.FromHandle(h); title = Clean(root.Current.Name, 120); } catch (Exception) { }
        StringBuilder rows = new StringBuilder();
        rows.Append(h.ToInt64().ToString(CultureInfo.InvariantCulture)).Append('\t').Append(pid).Append('\t').Append(proc).Append('\t').Append(title);
        if (root == null || max <= 0) return rows.ToString();
        Wake(root, h, title);
        try
        {
            ControlType[] kinds = { ControlType.Edit, ControlType.ComboBox, ControlType.Button, ControlType.SplitButton, ControlType.Hyperlink, ControlType.CheckBox, ControlType.RadioButton, ControlType.MenuItem, ControlType.TabItem, ControlType.ListItem };
            Condition[] any = new Condition[kinds.Length];
            for (int k = 0; k < kinds.Length; k++) any[k] = new PropertyCondition(AutomationElement.ControlTypeProperty, kinds[k]);
            Condition wanted = new AndCondition(new OrCondition(any), new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
            CacheRequest cache = new CacheRequest();
            cache.Add(AutomationElement.NameProperty);
            cache.Add(AutomationElement.ControlTypeProperty);
            cache.Add(AutomationElement.BoundingRectangleProperty);
            cache.Add(AutomationElement.IsPasswordProperty);
            cache.Add(AutomationElement.HasKeyboardFocusProperty);
            AutomationElementCollection found;
            using (cache.Activate()) found = root.FindAll(TreeScope.Descendants, wanted);
            int taken = 0;
            foreach (AutomationElement e in found)
            {
                if (taken >= max) break;
                System.Windows.Rect r = e.Cached.BoundingRectangle;
                if (r.IsEmpty || r.Width < 4 || r.Height < 4) continue;
                string type = e.Cached.ControlType.ProgrammaticName.Replace("ControlType.", "");
                string name = e.Cached.IsPassword ? "password box" : Clean(e.Cached.Name, 70);
                if (name == "" && type != "Edit" && type != "ComboBox") continue;
                rows.Append('\n').Append(type).Append('\t').Append(name).Append('\t').Append((int)r.Left).Append(' ').Append((int)r.Top).Append(' ').Append((int)r.Right).Append(' ').Append((int)r.Bottom).Append('\t').Append(e.Cached.HasKeyboardFocus ? '1' : '0');
                taken++;
            }
        }
        catch (Exception) { }
        return rows.ToString();
    }

    // Everything on view in the window in front whose words include one of these ("login|log in|sign in"): buttons and boxes, and plain text too.
    // Used to ring what the person asked about. Answers like Elements.
    static string Find(string wanted)
    {
        IntPtr h = GetForegroundWindow();
        if (h == IntPtr.Zero || wanted == "" || (reading != null && reading.IsAlive)) return "";
        string found = null;
        reading = new Thread(delegate() { try { found = FindIn(h, wanted); } catch (Exception) { } });
        reading.IsBackground = true;
        reading.Start();
        return reading.Join(3000) && found != null ? found : "";
    }

    static string FindIn(IntPtr h, string wanted)
    {
        uint pid = 0;
        GetWindowThreadProcessId(h, out pid);
        string proc = "";
        try { proc = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
        AutomationElement root = AutomationElement.FromHandle(h);
        string title = Clean(root.Current.Name, 120);
        StringBuilder rows = new StringBuilder();
        rows.Append(h.ToInt64().ToString(CultureInfo.InvariantCulture)).Append('\t').Append(pid).Append('\t').Append(proc).Append('\t').Append(title);
        Wake(root, h, title);
        System.Windows.Rect window = root.Current.BoundingRectangle;
        double most = window.IsEmpty ? double.MaxValue : window.Width * window.Height * 0.4;
        CacheRequest cache = new CacheRequest();
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(AutomationElement.BoundingRectangleProperty);
        cache.Add(AutomationElement.IsPasswordProperty);
        cache.Add(AutomationElement.HasKeyboardFocusProperty);
        AutomationElementCollection all;
        using (cache.Activate()) all = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
        string[] wants = wanted.ToLowerInvariant().Split('|');
        int taken = 0;
        foreach (AutomationElement e in all)
        {
            if (taken >= 60) break;
            string name = e.Cached.IsPassword ? "" : (e.Cached.Name ?? "");
            if (name == "") continue;
            string lower = name.ToLowerInvariant();
            bool any = false;
            foreach (string want in wants) if (want != "" && lower.Contains(want)) { any = true; break; }
            if (!any) continue;
            System.Windows.Rect r = e.Cached.BoundingRectangle;
            // (not the page or a whole panel that happens to have the word in its name)
            if (r.IsEmpty || r.Width < 4 || r.Height < 4 || r.Width * r.Height > most) continue;
            string type = e.Cached.ControlType.ProgrammaticName.Replace("ControlType.", "");
            if (type == "Window" || type == "Pane" || type == "Document" || type == "TitleBar") continue;
            rows.Append('\n').Append(type).Append('\t').Append(Clean(name, 160)).Append('\t').Append((int)r.Left).Append(' ').Append((int)r.Top).Append(' ').Append((int)r.Right).Append(' ').Append((int)r.Bottom).Append('\t').Append(e.Cached.HasKeyboardFocus ? '1' : '0');
            taken++;
        }
        return rows.ToString();
    }

    static string Describe(AutomationElement e)
    {
        if (e == null) return "0\t\t\t0";
        string type = "";
        string name = "";
        bool pwd = false;
        int pid = 0;
        try { type = e.Current.ControlType.ProgrammaticName.Replace("ControlType.", ""); } catch (Exception) { }
        try { name = (e.Current.Name ?? "").Replace("\t", " ").Replace("\r", " ").Replace("\n", " "); } catch (Exception) { }
        try { pwd = e.Current.IsPassword; } catch (Exception) { }
        try { pid = e.Current.ProcessId; } catch (Exception) { }
        if (pwd) name = "";
        if (name.Length > 120) name = name.Substring(0, 120);
        return pid.ToString(CultureInfo.InvariantCulture) + "\t" + type + "\t" + name + "\t" + (pwd ? "1" : "0");
    }

    public static string Do(string cmd, string a, string b, string c, string d, string s)
    {
        switch (cmd)
        {
            case "ping": return "pong";
            case "eyes": return Eyes();
            case "giveback": return GiveBack(s);
            case "volume": return Volume(s);
            case "press": { int cut = s.IndexOf('\t'); return Press(cut < 0 ? s : s.Substring(0, cut), cut < 0 ? "" : s.Substring(cut + 1)); }
            case "snap": return Snap(a == "" ? 1280 : Num(a), b == "" ? 65 : Num(b));
            case "elements": return Elements(a == "" ? 250 : Num(a));
            case "find": return Find(s);
            // (the open windows, from this running program: starting a new PowerShell for it takes seconds)
            case "windows": return EyaWin.List();
            case "cursoron": CursorOn(); return "OK";
            case "cursorstyle": ownStyle = (a != "off"); if (!ownStyle) CursorOff(); return "OK";
            case "cursoroff": CursorOff(); return "OK";
            case "cursorstate": return swapped ? "on" : "off";
            case "where":
                { POINT p; GetCursorPos(out p); return p.x + " " + p.y; }
            case "screen":
                return GetSystemMetrics(0) + " " + GetSystemMetrics(1);
            case "move":
                {
                    // (pointing at something: the arrow stays there)
                    POINT theirs; Courtesy(out theirs);
                    Glide(Num(a), Num(b), c == "" ? 0 : Num(c));
                    return "OK";
                }
            case "click":
                {
                    POINT theirs; bool back = Courtesy(out theirs);
                    int x = Num(a), y = Num(b);
                    Glide(x, y, 0);
                    Click(c == "" ? "left" : c, d == "" ? 1 : Num(d), x, y);
                    if (back) PointerBack(theirs);
                    return "OK";
                }
            case "drag":
                {
                    POINT theirs; bool back = Courtesy(out theirs);
                    Glide(Num(a), Num(b), 0);
                    Thread.Sleep(rnd.Next(60, 110));
                    MouseAt(2, Num(a), Num(b));
                    Thread.Sleep(rnd.Next(70, 120));
                    Glide(Num(c), Num(d), 420);
                    Thread.Sleep(rnd.Next(60, 110));
                    MouseAt(4, Num(c), Num(d));
                    if (back) PointerBack(theirs);
                    return "OK";
                }
            case "scroll":
                {
                    POINT theirs; bool back = Courtesy(out theirs);
                    int x = Num(a), y = Num(b);
                    Glide(x, y, 0);
                    int notches = Num(c);
                    int dir = notches >= 0 ? 1 : -1;
                    for (int i = 0; i < Math.Abs(notches); i++) { MoveInput(x, y); Mouse(0x800, (uint)(120 * dir)); Thread.Sleep(28); }
                    if (back) PointerBack(theirs);
                    return "OK";
                }
            case "type":
                {
                    POINT theirs; Courtesy(out theirs);
                    lastAction = clock.ElapsedMilliseconds;
                    TypeText(s, a == "" ? 9 : Num(a));
                    return "OK";
                }
            case "key":
                {
                    POINT theirs; Courtesy(out theirs);
                    lastAction = clock.ElapsedMilliseconds;
                    Combo(s);
                    return "OK";
                }
            case "under":
                {
                    int x = Num(a), y = Num(b);
                    POINT p; p.x = x; p.y = y;
                    IntPtr h = GetAncestor(WindowFromPoint(p), 2);
                    uint pid = 0;
                    if (h != IntPtr.Zero) GetWindowThreadProcessId(h, out pid);
                    string info = "0\t\t\t0";
                    try { info = Describe(AutomationElement.FromPoint(new System.Windows.Point(x, y))); } catch (Exception) { }
                    return h.ToInt64().ToString(CultureInfo.InvariantCulture) + "\t" + pid.ToString(CultureInfo.InvariantCulture) + "\t" + info;
                }
            case "winrect":
                {
                    // The window as it is drawn (its shadow border left out), in the same pixels the mouse uses.
                    IntPtr h = new IntPtr(Num(a));
                    RECT r;
                    if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r);
                    return r.l + " " + r.t + " " + r.r + " " + r.b;
                }
            case "vscreen":
                return GetSystemMetrics(76) + " " + GetSystemMetrics(77) + " " + GetSystemMetrics(78) + " " + GetSystemMetrics(79);
            case "capbtn":
                {
                    // The box of a window's three title-bar buttons (minimize, maximize, close), in screen pixels. Empty when Windows does not draw them (a window with its own title bar).
                    IntPtr h = new IntPtr(Num(a));
                    RECT cb, wr;
                    if (DwmGetWindowAttribute(h, 5, out cb, Marshal.SizeOf(typeof(RECT))) != 0) return "";
                    if (!GetWindowRect(h, out wr)) return "";
                    if (cb.r - cb.l < 30 || cb.b - cb.t < 10) return "";
                    return (wr.l + cb.l) + " " + (wr.t + cb.t) + " " + (wr.l + cb.r) + " " + (wr.t + cb.b);
                }
            case "findui":
                {
                    // A named control inside a window (a title-bar button, the address bar): its box, its kind and its name. s holds the names to accept, split by |; b the kind (Button, Edit...), or empty.
                    IntPtr h = new IntPtr(Num(a));
                    AutomationElement root = AutomationElement.FromHandle(h);
                    string[] names = s.Split('|');
                    string kind = b == null ? "" : b.Trim();
                    foreach (string nm in names)
                    {
                        if (nm.Trim() == "") continue;
                        Condition cond = new PropertyCondition(AutomationElement.NameProperty, nm.Trim(), PropertyConditionFlags.IgnoreCase);
                        if (kind != "")
                        {
                            ControlType ct = kind == "Button" ? ControlType.Button : kind == "Edit" ? ControlType.Edit : kind == "TabItem" ? ControlType.TabItem : kind == "MenuItem" ? ControlType.MenuItem : null;
                            if (ct != null) cond = new AndCondition(cond, new PropertyCondition(AutomationElement.ControlTypeProperty, ct));
                        }
                        AutomationElement e = root.FindFirst(TreeScope.Descendants, cond);
                        if (e == null) continue;
                        System.Windows.Rect rc = e.Current.BoundingRectangle;
                        if (rc.IsEmpty || rc.Width < 2 || rc.Height < 2) continue;
                        if (e.Current.IsOffscreen) continue;
                        return ((int)rc.Left) + " " + ((int)rc.Top) + " " + ((int)rc.Right) + " " + ((int)rc.Bottom) + "\t" + Describe(e).Split('\t')[1] + "\t" + (e.Current.Name ?? "").Replace("\t", " ");
                    }
                    return "";
                }
            case "foreground":
                {
                    IntPtr h = GetForegroundWindow();
                    uint pid = 0;
                    if (h != IntPtr.Zero) GetWindowThreadProcessId(h, out pid);
                    return h.ToInt64().ToString(CultureInfo.InvariantCulture) + " " + pid.ToString(CultureInfo.InvariantCulture);
                }
            case "focused":
                {
                    string info = "0\t\t\t0";
                    try { info = Describe(AutomationElement.FocusedElement); } catch (Exception) { }
                    return info;
                }
            case "taskbar":
                {
                    IntPtr h = FindWindow("Shell_TrayWnd", null);
                    if (h == IntPtr.Zero) return "";
                    RECT r;
                    GetWindowRect(h, out r);
                    return r.l + " " + r.t + " " + r.r + " " + r.b;
                }
            default:
                throw new Exception("unknown command: " + cmd);
        }
    }
}
${WINDOW_OBSERVER}
'@
Add-Type -ReferencedAssemblies $refs -TypeDefinition $src
[EyaInput]::Init()

function Out-Line($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}

Out-Line @{ ready = $true }
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq '') { continue }
  $id = 0
  try {
    $req = $line | ConvertFrom-Json
    $id = [int]$req.id
    if ($req.cmd -eq 'quit') { ${background ? '' : '[EyaInput]::CursorOff();'} Out-Line @{ id = $id; bye = $true }; break }
    $res = [EyaInput]::${background ? 'Background' : 'Do'}([string]$req.cmd, [string]$req.a, [string]$req.b, [string]$req.c, [string]$req.d, [string]$req.s)
    Out-Line @{ id = $id; ok = $true; r = [string]$res }
  } catch {
    $why = [string]$_.Exception.Message
    if ($_.Exception.InnerException -ne $null) { $why = [string]$_.Exception.InnerException.Message }
    Out-Line @{ id = $id; ok = $false; why = $why }
  }
}
${background ? '' : '[EyaInput]::CursorOff()'}
`;

}
export const INPUT_HELPER = helper(false);
export const BACKGROUND_HELPER = helper(true);
