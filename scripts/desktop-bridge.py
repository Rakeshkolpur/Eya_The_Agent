"""Private virtio channel. Read pixels and pointer shape from the same X server that accepts input."""
import ctypes as c
import io
import json
import os
import select
import struct
import subprocess
import time
from PIL import Image

X = c.CDLL("libX11.so.6")
fix = c.CDLL("libXfixes.so.3")
test = c.CDLL("libXtst.so.6")
X.XOpenDisplay.restype = c.c_void_p
display = c.c_void_p(X.XOpenDisplay(None))
if not display.value:
    raise RuntimeError("Display unavailable")
root = X.XDefaultRootWindow(display)
width, height = X.XDisplayWidth(display, 0), X.XDisplayHeight(display, 0)


class Cursor(c.Structure):
    _fields_ = [("x", c.c_short), ("y", c.c_short),
                ("w", c.c_ushort), ("h", c.c_ushort),
                ("hx", c.c_ushort), ("hy", c.c_ushort),
                ("serial", c.c_ulong), ("pixels", c.POINTER(c.c_ulong))]


class Pixels(c.Structure):
    _fields_ = [("size", c.c_int * 4), ("data", c.c_void_p)]


fix.XFixesGetCursorImage.restype = c.POINTER(Cursor)
X.XGetImage.restype = c.POINTER(Pixels)
X.XQueryExtension(display, b"XFIXES", c.byref(c.c_int()), c.byref(c.c_int()), c.byref(c.c_int()))
event, err = c.c_int(), c.c_int()
fix.XFixesQueryExtension(display, c.byref(event), c.byref(err))
X.XDefineCursor(display, root, X.XCreateFontCursor(display, 68))
X.XSetWindowBackground(display, root, 0x20354f)
X.XClearWindow(display, root)
X.XSync(display, 0)
xdo = c.CDLL("libxdo.so.3")
xdo.xdo_new.restype = c.c_void_p
keyboard = c.c_void_p(xdo.xdo_new(None))
pressed = set()
wheel_time = 0
apps = {"Browser": ["dillo", "file:///home/eya/start.html"], "Editor": ["mousepad"],
        "Files": ["pcmanfm", "/home/eya"], "Calculator": ["xcalc"]}


def capture():
    raw = X.XGetImage(display, root, 0, 0, width, height, c.c_ulong(-1), 2)
    try:
        pixels = c.string_at(raw.contents.data, width * height * 4)
        image = Image.frombytes("RGB", (width, height), pixels, "raw", "BGRX")
    finally:
        X.XDestroyImage(raw)
    ptr = fix.XFixesGetCursorImage(display)
    try:
        cur = ptr.contents
        rgba = b''.join(struct.pack('<I', p & 0xffffffff) for p in cur.pixels[:cur.w * cur.h])
        icon = Image.frombytes("RGBA", (cur.w, cur.h), rgba, "raw", "BGRA")
        image.paste(icon, (cur.x - cur.hx, cur.y - cur.hy), icon)
        window = c.c_ulong()
        title = c.c_char_p()
        xdo.xdo_get_active_window(keyboard, c.byref(window))
        if window.value:
            X.XFetchName(display, window, c.byref(title))
        label = (title.value or b'').decode(errors='replace')
        if title.value is not None:
            X.XFree(title)
        result = dict(title=label, x=cur.x, y=cur.y, down=bool(pressed), width=width, height=height,
                      scrolling=time.monotonic() < wheel_time)
    finally:
        X.XFree(ptr)
    buf = io.BytesIO()
    image.save(buf, format="JPEG", quality=85)
    return result, buf.getvalue()


def button(num, state):
    test.XTestFakeButtonEvent(display, num, int(state), 0)
    (pressed.add if state else pressed.discard)(num)


def dispatch(a):
    global wheel_time
    op = a['op']
    if op == 'frame':
        return capture()
    if op == 'launch':
        subprocess.Popen(apps[a['value']])
    elif op in ('move', 'down', 'up', 'wheel'):
        x, y = a['x'], a['y']
        if not (0 <= x < width and 0 <= y < height):
            raise ValueError("Outside desktop")
        test.XTestFakeMotionEvent(display, 0, x, y, 0)
        if op == 'wheel':
            num = 5 if a['delta'] > 0 else 4
            for _ in range(min(12, max(1, round(abs(a['delta']) / 100)))):
                button(num, True)
                button(num, False)
            wheel_time = time.monotonic() + .35
        elif op != 'move':
            button(3 if a.get('right') else 1, op == 'down')
    elif op == 'release':
        for num in list(pressed):
            button(num, False)
    elif op in ('text', 'key'):
        value = a['value']
        if not 0 < len(value) <= 4000:
            raise ValueError('Invalid input length')
        fn = xdo.xdo_enter_text_window if op == 'text' else xdo.xdo_send_keysequence_window
        if fn(keyboard, 0, value.encode(), 1000):
            raise ValueError("Keyboard input failed")
    elif op != 'ping':
        raise ValueError('Unsupported desktop operation')
    X.XSync(display, 0)
    return {}, b''


with open('/dev/eya', 'r+b', buffering=0) as channel:
    subprocess.Popen(apps["Browser"])
    channel.write(b'{"size":0,"ready":true}\n')
    incoming = b''
    while select.select([channel], [], [], 90)[0]:
        chunk = channel.read(65536)
        if not chunk:
            break
        incoming += chunk
        while b'\n' in incoming:
            line, incoming = incoming.split(b'\n', 1)
            try:
                result, data = dispatch(json.loads(line))
            except Exception as exc:
                result, data = {"error": str(exc)}, b''
            result['size'] = len(data)
            packet = memoryview(json.dumps(result).encode() + b'\n' + data)
            while packet:
                packet = packet[channel.write(packet):]

