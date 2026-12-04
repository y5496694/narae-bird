"""Outbound device-scoped connector; only named Studio actions reach loopback."""
import importlib.util
import json
import sys
import threading
import time
import urllib.request
import urllib.error
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID
from pathlib import Path
import websocket

BASE = 'wss://aiedue.ddns.net/domain/api/harness/connect'


def healthy(port, path):
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f'http://127.0.0.1:{port}{path}', timeout=1.5) as response:
            return response.status == 200
    except OSError:
        return False


def load_desktop(cfg):
    if sys.platform != 'win32' or cfg.get('control') is not True:
        return None
    try:
        spec = importlib.util.spec_from_file_location('harness_desktop', Path(__file__).with_name('harness-desktop.py'))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.Desktop()
    except (ImportError, OSError):
        return None


class LiveDesktop:
    def __init__(self, ws, desktop):
        self.ws, self.desktop = ws, desktop
        self.lock = threading.Lock()
        self.stop_event = None
        self.thread = None
        self.lease = None

    def stop(self, lease=None):
        if self.stop_event and (lease is None or lease == self.lease):
            self.stop_event.set()
            self.thread.join(timeout=1)

    def start(self, lease):
        if str(UUID(lease)) != lease:
            raise ValueError('invalid live desktop lease')
        self.stop()
        if self.thread and self.thread.is_alive():
            raise RuntimeError('desktop capture still busy')
        self.lease, self.stop_event = lease, threading.Event()
        self.thread = threading.Thread(target=self.push, args=(lease, self.stop_event), daemon=True)
        self.thread.start()

    def push(self, lease, stop):
        try:
            while not stop.is_set():
                started = time.monotonic()
                with self.lock:
                    if stop.is_set():
                        return
                    frame = self.desktop.frame()
                if not stop.is_set():
                    self.ws.send(json.dumps({'t':'live-frame', 'lease':lease, **frame}, separators=(',', ':')))
                stop.wait(max(0.012, 0.13-(time.monotonic()-started)))
        except Exception:
            if not stop.is_set():
                try:
                    self.ws.send(json.dumps({'t':'live-ended', 'lease':lease}))
                except OSError:
                    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def relay_studio(ws, cfg, nonce, args):
    status,result=503,{'detail':'대상 Studio 응답이 없습니다. 다시 보내기 전에 기록을 확인해 주세요.'}
    try:
        request=urllib.request.Request(f"http://127.0.0.1:{int(cfg['port'])}/api/internal/remote-studio",
            method='POST',data=json.dumps(args,ensure_ascii=False).encode(),headers={'Content-Type':'application/json','X-Harness-Device-Bridge':cfg['id'],'X-Harness-Device-Proof':cfg['token']})
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
        try:
            response=opener.open(request,timeout=9)
        except urllib.error.HTTPError as exc:
            response=exc
        with response:
            raw=response.read(450001)
            if response.status in (200,400,404,409,429,503) and len(raw)<=450000 and response.headers.get_content_type()=='application/json':
                parsed=json.loads(raw)
                if isinstance(parsed,dict):status,result=response.status,parsed
    except (ValueError,OSError):
        pass
    packet=json.dumps({'t':'studio-result','nonce':nonce,'status':status,'result':result},ensure_ascii=False,separators=(',',':'))
    if len(packet.encode())<=500000:ws.send(packet)


def main(auth):
    delay = 1
    while True:
        ws,stream,studio,slots=None,None,None,threading.BoundedSemaphore(4)
        try:
            cfg = json.loads(auth.read_text(encoding='utf-8-sig'))
            version='3' if cfg.get('studio') is True else '2'
            ws = websocket.create_connection(BASE, header={'Authorization': 'Bearer ' + cfg['token'], 'X-Harness-Protocol': version}, suppress_origin=True, timeout=45, enable_multithread=True)
            hello = json.loads(ws.recv())
            if hello.get('t') != 'registered' or hello.get('id') != cfg['id']:
                raise RuntimeError('wrong registration')
            desktop = load_desktop(cfg)
            if version=='3' and hello.get('studio') is True:
                studio=ThreadPoolExecutor(max_workers=4)
                ws.send('{"t":"studio-ready"}')
            if desktop:
                ws.send('{"t":"desktop-ready"}')
                if hello.get('liveScreen') is True:
                    stream = LiveDesktop(ws, desktop)
                    ws.send('{"t":"desktop-stream-ready"}')
            delay = 1
            while True:
                m = json.loads(ws.recv())
                op, nonce = m.get('t'), m.get('nonce')
                if studio and op=='studio' and isinstance(nonce,str) and len(nonce)==36:
                    if not slots.acquire(blocking=False):
                        ws.send(json.dumps({'t':'studio-result','nonce':nonce,'status':429,'result':{'detail':'요청이 너무 많습니다.'}}))
                        continue
                    work=studio.submit(relay_studio,ws,cfg,nonce,m.get('args'))
                    work.add_done_callback(lambda _,sem=slots:sem.release())
                    continue
                if stream and op == 'live-start':
                    stream.start(m['lease'])
                    continue
                if stream and op == 'live-stop':
                    stream.stop(m.get('lease'))
                    continue
                if op not in {'check', 'screen', 'input'} or not isinstance(nonce, str) or len(nonce)!=36:
                    raise RuntimeError('invalid message')
                result = {'t':op+'-result','nonce':nonce}
                if op == 'check':
                    result.update(studio=healthy(cfg['port'], '/'), desktop=sys.platform == 'win32' and healthy(8090, '/ping'))
                else:
                    try:
                        if not desktop: raise RuntimeError('desktop disabled')
                        from contextlib import nullcontext
                        with stream.lock if stream else nullcontext():
                            if op == 'screen': result.update(desktop.frame())
                            else: desktop.input(m.get('action'))
                        result['ok'] = True
                    except Exception:
                        result['ok'] = False
                ws.send(json.dumps(result))
        except Exception as exc:
            if sys.stdout:
                print(f'Bird link disconnected: {type(exc).__name__}', flush=True)
        finally:
            if studio:
                studio.shutdown(wait=False,cancel_futures=True)
            if stream:
                stream.stop()
            if ws:
                ws.close()
        time.sleep(delay)
        delay = min(30, delay * 2)


if __name__ == '__main__':
    main(Path(sys.argv[1]))
