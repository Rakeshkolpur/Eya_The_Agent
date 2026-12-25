import { execFileSync } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// What Windows itself is drawing as the arrow right now, as a small picture (a text of 0/1 for each pixel's alpha-ish difference from the grey page it is drawn on).
const CURSOR_SNAP = String.raw`Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Drawing; using System.Text; using System.Security.Cryptography;
public static class CurProof {
  [StructLayout(LayoutKind.Sequential)] public struct CI { public int cbSize; public int flags; public IntPtr hCursor; public int x; public int y; }
  [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CI ci);
  [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr h, int w, int hh, int step, IntPtr br, int flags);
  public static string Snap(string path) {
    CI ci = new CI(); ci.cbSize = Marshal.SizeOf(typeof(CI)); GetCursorInfo(ref ci);
    using (Bitmap b = new Bitmap(48, 48, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
    using (Graphics g = Graphics.FromImage(b)) {
      g.Clear(Color.FromArgb(255, 235, 235, 235));
      IntPtr dc = g.GetHdc(); DrawIconEx(dc, 0, 0, ci.hCursor, 48, 48, 0, IntPtr.Zero, 3); g.ReleaseHdc(dc);
      int violet = 0, pink = 0;
      for (int y = 0; y < 48; y++) for (int x = 0; x < 48; x++) {
        Color c = b.GetPixel(x, y);
        if (c.B > 150 && c.R > 70 && c.R < 190 && c.G < 120) violet++;
        if (c.R > 220 && c.G > 90 && c.G < 140 && c.B > 150 && c.B < 210) pink++;
      }
      using (Bitmap big = new Bitmap(192, 192)) using (Graphics g2 = Graphics.FromImage(big)) {
        g2.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.NearestNeighbor; g2.DrawImage(b, 0, 0, 192, 192); big.Save(path);
      }
      return violet + " " + pink;
    }
  }
}
'@
[CurProof]::Snap($args[0])
`;
export function snapCursor(dir: string, name: string): { violet: number; pink: number } {
  const script = join(dir, 'cursor-snap.ps1');
  writeFileSync(script, `﻿${CURSOR_SNAP}`, 'utf8');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, join(dir, `${name}.png`)], { encoding: 'utf8', timeout: 60_000 }).trim();
  const [violet, pink] = out.split(/\s+/).map(Number);
  const keep = process.env['EYA_SHOT_DIR'];
  if (keep !== undefined) copyFileSync(join(dir, `${name}.png`), join(keep, `${name}.png`));
  return { violet: violet ?? 0, pink: pink ?? 0 };
}

