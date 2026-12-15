"""Run installed Chrome with temporary HTTPS: python test/chrome_site_permissions.py."""
import json
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
TOOLS = '/domain/permissions/narae-articulation'


def record(page, cdp, origin, output):
    response = page.goto(origin + TOOLS)
    assert response.ok, response.status
    assert 'microphone=(self), camera=(), geolocation=(), display-capture=()' in response.headers['permissions-policy']
    assert 'frame-ancestors \'none\'' in response.headers['content-security-policy']
    button = page.get_by_role('button', name='마이크 녹음', exact=True)
    expect(button).to_be_enabled()
    state = "async () => (await navigator.permissions.query({name:'microphone'})).state"
    assert page.evaluate(state) == 'prompt'
    assert page.evaluate("['microphone','camera','geolocation','display-capture'].map(x=>document.featurePolicy.allowsFeature(x))") == [True, False, False, False]
    context_id = cdp.send('Target.getTargetInfo')['targetInfo']['browserContextId']
    params = {'permission': {'name': 'microphone'}, 'origin': origin, 'browserContextId': context_id}
    cdp.send('Browser.setPermission', {**params, 'setting': 'denied'})
    button.click()
    expect(page.locator('#permission-status')).to_contain_text('거부')
    cdp.send('Browser.setPermission', {**params, 'setting': 'granted'})
    button.click()
    expect(page.locator('#permission-status')).to_contain_text('녹음 중')
    page.wait_for_timeout(850)  # collect a bounded slice of synthetic input
    page.locator('#stop-capture').click()
    audio = page.locator('#permission-result audio')
    expect(audio).to_be_visible()
    audio.evaluate('(a)=>a.play()')
    assert audio.evaluate('(a)=>!a.paused')
    with page.expect_download() as downloaded:
        page.get_by_role('link', name='파일 다운로드').click()
    downloaded.value.save_as(output)
    size = Path(output).stat().st_size
    assert size > 512 and Path(output).read_bytes()[:4] == bytes.fromhex('1a45dfa3'), size
    return size


def test(page, cdp, origin, output):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    assert page.goto(origin + TOOLS).status == 404
    page.goto(origin + '/domain')
    page.locator('#login-form [name=id]').fill('alpha')
    page.locator('#login-form [name=password]').fill('only-for-local-test')
    page.locator('#login-form button').click()
    card = page.locator('#sites .card').filter(has_text='나래 조음 사이트')
    card.get_by_role('button', name='수정').click()
    editor = page.locator('#site-form')
    mic = editor.get_by_role('checkbox', name='마이크', exact=True)
    assert mic.is_enabled() and not mic.is_checked()
    mic.check()
    with page.expect_response(lambda r: '/domain/api/sites/' in r.url and r.request.method == 'PUT') as saved:
        editor.locator('button[type=submit]').click()
    assert saved.value.ok, saved.value.text()
    site = saved.value.json()
    assert site['browserPermissions'] == ['microphone']
    expect(page.locator('#directory a[href="'+TOOLS+'"]')).to_be_visible()
    size = record(page, cdp, origin, output)
    for route in ('/legacy-proxy/', '/narae-articulation/'):
        page.goto(origin + route)
        assert page.evaluate('self.origin') == 'null'
        # A real click must be able to lock inside an opaque connector document.
        page.evaluate('''() => {
            const canvas = document.body.appendChild(document.createElement('canvas'));
            canvas.onclick = () => canvas.requestPointerLock();
            document.onpointerlockerror = () => { window.lockFailed = true; };
            document.onmousemove = e => {
                if (document.pointerLockElement === canvas && (e.movementX || e.movementY))
                    window.relativeMotion = true;
            };
        }''')
        page.locator('canvas').click()
        page.wait_for_function('window.lockFailed || document.pointerLockElement')
        assert page.evaluate("document.pointerLockElement === document.querySelector('canvas')")
        page.mouse.move(50, 45, steps=3)
        page.wait_for_function('window.relativeMotion')
        page.evaluate('document.exitPointerLock()')
        page.wait_for_function('document.pointerLockElement === null')
        page.locator('#record').click()
        assert page.wait_for_function('window.result').json_value() in ('NotAllowedError','SecurityError','TypeError')
    assert page.goto(origin + '/domain/permissions/legacy-proxy').status == 404
    page.goto(origin + TOOLS)
    expect(page.get_by_role('button', name='마이크 녹음', exact=True)).to_be_enabled()
    assert page.evaluate("()=>fetch('/domain/api/session').then(()=>false,()=>true)")
    # Let Chrome resolve *.localhost even on hosts where Node's DNS cannot.
    admin = page.context.new_page()
    admin.goto(origin + '/domain')
    body = {name: site[name] for name in ('revision', 'slug', 'title', 'content', 'kind', 'device')}
    status = admin.evaluate('''async ({id, body}) => {
        const {csrf} = await (await fetch('/domain/api/session')).json();
        const response = await fetch('/domain/api/sites/' + id, {
            method: 'PUT', headers: {'Content-Type':'application/json', 'X-CSRF-Token':csrf},
            body: JSON.stringify({...body, browserPermissions: []})
        });
        return response.status;
    }''', {'id': site['id'], 'body': body})
    admin.close()
    assert status == 200, status
    expect(page.get_by_role('button', name='마이크 녹음', exact=True)).to_be_disabled(timeout=6500)
    assert page.reload().status == 404
    assert not errors, errors
    return size


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='narae-chrome-') as d:
        subprocess.run(['openssl', 'req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1',
                        '-subj', '/CN=manage.localhost', '-addext', 'subjectAltName=DNS:manage.localhost',
                        '-keyout', str(Path(d) / 'key.pem'), '-out', str(Path(d) / 'cert.pem')],
                       capture_output=True, check=True)
        with subprocess.Popen(['node', 'test/site-permission-browser-fixture.mjs', d], cwd=ROOT,
                              stdout=subprocess.PIPE, encoding='utf-8') as fixture:
            try:
                endpoints = json.loads(fixture.stdout.readline())
                with sync_playwright() as p:
                    browser = p.chromium.launch(channel='chrome', args=['--use-fake-device-for-media-stream'])
                    context = browser.new_context(ignore_https_errors=True)
                    context.set_default_timeout(8000)
                    page = context.new_page()
                    cdp = context.new_cdp_session(page)
                    size = test(page, cdp, endpoints['origin'], Path(d) / 'qa.webm')
                    print(json.dumps({'chrome': browser.version, 'beforeApproval': 'prompt', 'explicitDenial': True,
                                      'recordedWebMBytes': size, 'playback': True, 'revocation': True}))
                    browser.close()
            finally:
                fixture.terminate()
