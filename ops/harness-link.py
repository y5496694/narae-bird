"""Outbound, device-scoped Narae Bird status connector; never proxies HTTP."""
import importlib.util
import json
import sys
import time
import urllib.request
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


def main(auth):
    delay = 1
    while True:
        ws = None
        try:
            cfg = json.loads(auth.read_text(encoding='utf-8-sig'))
            ws = websocket.create_connection(BASE, header={'Authorization': 'Bearer ' + cfg['token']}, suppress_origin=True, timeout=45)
            hello = json.loads(ws.recv())
            if hello != {'t': 'registered', 'id': cfg['id']}:
                raise RuntimeError('wrong registration')
            desktop = load_desktop(cfg)
            if desktop:
                ws.send('{"t":"desktop-ready"}')
            delay = 1
            while True:
                m = json.loads(ws.recv())
                op, nonce = m.get('t'), m.get('nonce')
                if op not in {'check', 'screen', 'input'} or not isinstance(nonce, str) or len(nonce)!=36:
                    raise RuntimeError('invalid message')
                result = {'t':op+'-result','nonce':nonce}
                if op == 'check':
                    result.update(studio=healthy(cfg['port'], '/'), desktop=sys.platform == 'win32' and healthy(8090, '/ping'))
                else:
                    try:
                        if not desktop: raise RuntimeError('desktop disabled')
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
            if ws:
                ws.close()
        time.sleep(delay)
        delay = min(30, delay * 2)


if __name__ == '__main__':
    main(Path(sys.argv[1]))
