"""Run installed Google Chrome: python test/chrome_site_permissions.py (Playwright + OpenSSL)."""
import json
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def test(page, cdp, endpoints):
    origin, shell, content = (endpoints[k] for k in ('origin', 'shell', 'content'))
    path = '/narae-articulation/'
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(origin + '/domain')
    page.locator('#login-form [name=id]').fill('alpha')
    page.locator('#login-form [name=password]').fill('only-for-local-test')
    page.locator('#login-form button').click()
    card = page.locator('#sites .card').filter(has_text='나래 조음 사이트')
    card.get_by_role('button', name='수정').click()
    editor = page.locator('#site-form')
    assert editor.get_by_role('checkbox', name='마이크').is_enabled()
    assert not editor.get_by_role('checkbox', name='마이크').is_checked()
    editor.get_by_role('checkbox', name='마이크').check()
    with page.expect_response(lambda r: '/domain/api/sites/' in r.url and r.request.method == 'PUT') as saved:
        editor.locator('button[type=submit]').click()
    assert saved.value.ok, saved.value.text()
    assert saved.value.json()['browserPermissions'] == ['microphone']
    page.wait_for_selector('#editor', state='hidden')
    card.get_by_role('button', name='수정').click()
    assert editor.get_by_role('checkbox', name='마이크').is_checked()
    for label in ('카메라', '위치', '화면 공유'):
        assert not editor.get_by_role('checkbox', name=label, exact=True).is_checked()

    page.goto(origin + path)
    assert page.url == shell + path, page.url
    frame = page.frame(url=content + path)
    assert frame is not None
    assert frame.evaluate('self.origin') == content
    assert frame.evaluate('isSecureContext')
    assert frame.evaluate("['microphone','camera','geolocation','display-capture'].map(x => document.featurePolicy.allowsFeature(x))") == [True, False, False, False]
    state = "async () => (await navigator.permissions.query({name:'microphone'})).state"
    assert frame.evaluate(state) == 'prompt'
    assert frame.evaluate("async () => (await navigator.permissions.query({name:'camera'})).state") == 'denied'
    assert frame.evaluate("async () => (await navigator.permissions.query({name:'geolocation'})).state") == 'denied'
    frame.locator('#notify').click()
    assert frame.wait_for_function('window.notifyResult').json_value() == 'denied'
    assert frame.evaluate("async () => {try {await fetch('" + origin + "/domain/api/session');return false}catch{return true}}")
    browser_context_id = cdp.send('Target.getTargetInfo')['targetInfo']['browserContextId']
    params = {'permission': {'name': 'microphone'}, 'origin': shell,
              'browserContextId': browser_context_id}
    cdp.send('Browser.setPermission', {**params, 'setting': 'denied'})
    assert frame.evaluate(state) == 'denied'
    frame.locator('#record').click()
    assert frame.wait_for_function('window.result').json_value()['error'] == 'NotAllowedError'
    cdp.send('Browser.setPermission', {**params, 'setting': 'granted'})
    assert frame.evaluate(state) == 'granted', frame.evaluate(state)
    frame.evaluate('window.result=null')
    frame.locator('#record').click()
    recorded = frame.wait_for_function('window.result').json_value()
    assert recorded.get('bytes', 0) > 0 and recorded.get('playing'), recorded
    assert page.goto(content + path).status == 404
    for route in ('/domain', '/bird', '/domain/api/session'):
        assert page.goto(content + route).status == 404
        assert page.goto(shell + route).status == 404
    page.goto(origin + '/legacy-proxy/')
    assert page.evaluate('self.origin') == 'null'
    assert not page.evaluate("document.featurePolicy.allowsFeature('microphone')")
    page.locator('#record').click()
    legacy = page.wait_for_function('window.result').json_value()
    assert legacy.get('error') in ('NotAllowedError', 'SecurityError', 'TypeError'), legacy
    assert not errors, errors
    return recorded


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='narae-chrome-') as d:
        subprocess.run(['openssl', 'req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1',
                        '-subj', '/CN=manage.localhost', '-addext',
                        'subjectAltName=DNS:manage.localhost,DNS:view.localhost,DNS:content.localhost',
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
                    result = test(page, cdp, endpoints)
                    print(json.dumps({'chrome': browser.version, 'permissionBeforeApproval': 'prompt',
                                      'explicitDenial': 'NotAllowedError', 'recorded': result}))
                    browser.close()
            finally:
                fixture.terminate()
