"""Windows interactive desktop adapter. No shell, filesystem, listener or clipboard."""
import base64
import ctypes as c
from ctypes import wintypes as w
import io
import time

user32 = c.windll.user32
user32.SetProcessDPIAware()
import pyautogui as ui
from PIL import ImageGrab

user32.OpenInputDesktop.argtypes = (w.DWORD, w.BOOL, w.DWORD)
user32.OpenInputDesktop.restype = w.HANDLE
user32.CloseDesktop.argtypes = (w.HANDLE,)
user32.GetUserObjectInformationW.argtypes = (w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.POINTER(w.DWORD))


class Mouse(c.Structure):
    _fields_ = [("dx", w.LONG), ("dy", w.LONG), ("data", w.DWORD), ("flags", w.DWORD), ("time", w.DWORD), ("extra", c.c_size_t)]


class Key(c.Structure):
    _fields_ = [("vk", w.WORD), ("scan", w.WORD), ("flags", w.DWORD), ("time", w.DWORD), ("extra", c.c_size_t)]


class Event(c.Union):
    _fields_ = [("mouse", Mouse), ("key", Key)]


class Input(c.Structure):
    _fields_ = [("type", w.DWORD), ("event", Event)]


user32.SendInput.argtypes = (w.UINT, c.POINTER(Input), c.c_int)
user32.SendInput.restype = w.UINT
KEYS = set('enter esc backspace delete tab space up down left right home end pageup pagedown'.split())


def interactive():
    d = user32.OpenInputDesktop(0, False, 1)
    if not d:
        return False
    try:
        name = c.create_unicode_buffer(128)
        return bool(user32.GetUserObjectInformationW(d, 2, name, c.sizeof(name), None)) and name.value.lower() == 'default'
    finally:
        user32.CloseDesktop(d)


def unicode_input(text):
    if not isinstance(text, str) or not text.strip() or len(text) > 160 or any(ord(ch) < 32 or 127 <= ord(ch) <= 159 for ch in text):
        raise ValueError('invalid text')
    raw = text.encode('utf-16-le')
    units = [int.from_bytes(raw[i:i+2], 'little') for i in range(0, len(raw), 2)]
    events = (Input * (len(units)*2))(*(Input(1, Event(key=Key(0, unit, flags, 0, 0))) for unit in units for flags in (4, 6)))
    if user32.SendInput(len(events), events, c.sizeof(Input)) != len(events):
        raise RuntimeError('input not accepted')


class Desktop:
    def __init__(self):
        self.fresh = 0
        self.dimensions = None

    def frame(self):
        if not interactive():
            raise RuntimeError('not on unlocked user desktop')
        img = ImageGrab.grab(all_screens=False).convert('RGB')
        size = tuple(img.size)
        if size != tuple(ui.size()):
            raise RuntimeError('coordinate space mismatch')
        img.thumbnail((1440, 1080))
        buf = io.BytesIO()
        img.save(buf, 'JPEG', quality=75)
        if buf.tell() > 890_000:
            raise RuntimeError('frame too large')
        self.dimensions = size
        self.fresh = time.monotonic()+10
        return {'jpeg':base64.b64encode(buf.getvalue()).decode('ascii'),'width':img.width,'height':img.height}

    def input(self, a):
        if time.monotonic()>=self.fresh or not interactive() or self.dimensions!=tuple(ui.size()):
            raise RuntimeError('desktop not ready')
        if not isinstance(a, dict):
            raise ValueError('invalid input')
        def point(x, y):
            if not all(type(v) is int and 0<=v<=10000 for v in (x, y)):
                raise ValueError('invalid point')
            return round(x*(self.dimensions[0]-1)/10000), round(y*(self.dimensions[1]-1)/10000)
        k=a.get('kind')
        if k in {'pointer','drag','scroll'}:
            x,y=point(a.get('x'),a.get('y'))
            if k=='pointer' and a.get('button') in {'left','right','double'}:
                ui.click(x,y,clicks=2 if a['button']=='double' else 1,interval=0.1,button='right' if a['button']=='right' else 'left')
            elif k=='drag':
                end=point(a.get('toX'),a.get('toY'))
                ui.moveTo(x,y)
                try:
                    ui.dragTo(*end,duration=0.35,button='left')
                finally:
                    # A fail-safe error must not leave the physical button held.
                    user32.mouse_event(4,0,0,0,0)
            elif k=='scroll' and type(a.get('amount')) is int and 1<=abs(a['amount'])<=8:
                ui.scroll(a['amount'], x=x, y=y)
            else:
                raise ValueError('invalid pointer action')
        elif k=='key' and a.get('key') in KEYS:
            ui.press(a['key'])
        elif k=='text':
            unicode_input(a.get('text'))
        else:
            raise ValueError('unsupported operation')
