"""Prüft die drei angegebenen HTTPS-Dienste ohne Anmeldung oder Registrierung."""
import argparse
import json
import sys
import urllib.error
import urllib.parse
import urllib.request


class OhneUmleitung(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def basis(text):
    url = urllib.parse.urlsplit(text)
    if (url.scheme != 'https' or not url.hostname or url.username is not None
            or url.path not in ('', '/') or url.query or url.fragment):
        raise argparse.ArgumentTypeError('HTTPS-Basisadresse ohne Pfad und Zugangsdaten angeben')
    return 'https://' + url.netloc


def holen(url, start=False):
    data = None
    if start:
        data = json.dumps(dict(jsonrpc='2.0', id=1, method='initialize', params={
            'protocolVersion': '2025-06-18', 'capabilities': {},
            'clientInfo': {'name': 'Relay-Pruefung', 'version': '0.7.0'}
        })).encode()
    req = urllib.request.Request(url, data=data, headers={
        'User-Agent': 'Relay-Pruefung/0.7.0', 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream'
    })
    try:
        result = urllib.request.build_opener(OhneUmleitung).open(req, timeout=8)
    except urllib.error.HTTPError as error:
        if error.code != 401 or not start:
            raise
        result = error
    with result:
        if start:
            return result.status, result.headers.get('WWW-Authenticate', '')
        if result.status != 200:
            raise ValueError('HTTP-Status')
        value = json.loads(result.read(65537))
        if not isinstance(value, dict):
            raise ValueError('JSON')
        return value


def pruefen(chat, relay, agents, get=holen):
    def schutz(base, path, meta):
        code, header = get(base + path, True)
        return code == 401 and ('resource_metadata="' + base + meta + '"') in header

    def ressource(base, path, meta, scope):
        doc = get(base + meta)
        return (doc.get('resource') == base + path and
                doc.get('authorization_servers') == [base] and
                doc.get('scopes_supported') == [scope])

    def oauth(base, prefix):
        doc = get(base + '/.well-known/oauth-authorization-server')
        return (doc.get('issuer') == base and
                all(doc.get(name + '_endpoint') == base + prefix + path for name, path in
                    [('authorization', 'authorize'), ('token', 'token'), ('registration', 'register')]) and
                'S256' in doc.get('code_challenge_methods_supported', []) and
                'refresh_token' in doc.get('grant_types_supported', []) and
                'none' in doc.get('token_endpoint_auth_methods_supported', []))

    def zustand():
        doc = get(relay + '/health')
        return doc.get('ready') is True and doc.get('mode') == 'bridge'

    meta = '/.well-known/oauth-protected-resource'
    route = '/mcp/m365'
    ms = '/api/v1/mcp/msgraph'
    tests = [
        ('Open WebUI antwortet', lambda: get(chat + '/health').get('status') is True),
        ('Relay im Direktbetrieb', zustand),
        ('Relay verlangt Anmeldung', lambda: schutz(relay, route, meta + route)),
        ('Relay veröffentlicht mcp:read', lambda: ressource(relay, route, meta + route, 'mcp:read')),
        ('Relay OAuth und PKCE', lambda: oauth(relay, '/')),
        ('AI Employee verlangt Anmeldung', lambda: schutz(agents, ms, meta)),
        ('AI Employee veröffentlicht msgraph', lambda: ressource(agents, ms, meta, 'msgraph')),
        ('AI Employee OAuth und PKCE', lambda: oauth(agents, '/api/v1/oauth/')),
    ]
    failed = 0
    for name, test in tests:
        try:
            ok = test()
            reason = 'unerwartete Antwort'
        except urllib.error.HTTPError as error:
            ok, reason = False, 'HTTP ' + str(error.code)
        except (OSError, ValueError, TypeError) as error:
            ok, reason = False, type(error).__name__
        print(('OK' if ok else 'PRÜFEN (' + reason + ')'), name)
        failed += int(not ok)
    print('Keine Anmeldung, keine Registrierung, kein Abruf von M365-Inhalten.')
    return int(bool(failed))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['chat', 'relay', 'agents']:
        parser.add_argument(name, type=basis)
    args = parser.parse_args()
    sys.exit(pruefen(args.chat, args.relay, args.agents))
