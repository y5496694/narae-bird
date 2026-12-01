"""Outbound, device-scoped Narae Bird status connector; never proxies HTTP."""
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
            delay = 1
            while True:
                m = json.loads(ws.recv())
                if m.get('t') != 'check' or not isinstance(m.get('nonce'), str):
                    raise RuntimeError('invalid message')
                ws.send(json.dumps({'t': 'check-result', 'nonce': m['nonce'], 'studio': healthy(cfg['port'], '/'), 'desktop': sys.platform == 'win32' and healthy(8090, '/ping')}))
        except Exception as exc:
            print(f'Bird link disconnected: {type(exc).__name__}', flush=True)
        finally:
            if ws:
                ws.close()
        time.sleep(delay)
        delay = min(30, delay * 2)


if __name__ == '__main__':
    main(Path(sys.argv[1]))
