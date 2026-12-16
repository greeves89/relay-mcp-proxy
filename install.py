"""Interaktive Erstinstallation im Direktbetrieb. Keine fremden .env-Dateien ausführen."""
import argparse
import base64
import getpass
import json
import os
from pathlib import Path
import re
import secrets
import select
import signal
import subprocess
import sys
import tempfile
import time
import warnings

COMPOSE = ['docker', 'compose', '-f', 'compose.yaml']
UP = ['up', '-d', '--no-deps', '--force-recreate', 'relay']
MARK = '.relay-installiert'


class Stop(Exception):
    pass


def origin(value):
    match = re.fullmatch(r'https://([a-z0-9.-]+)(?::([0-9]{1,5}))?/?', value, re.I)
    if not match:
        raise ValueError()
    host, port = match.groups()
    labels = host.lower().split('.')
    if (len(host) > 253 or len(labels) < 2 or not labels[-1].isalpha()
            or labels[-1] == 'localhost' or (port and not 1 <= int(port) <= 65535)
            or any(not re.fullmatch('[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', x) for x in labels)):
        raise ValueError()
    return 'https://' + host.lower() + (':' + str(int(port)) if port and int(port) != 443 else '')


def ask_url(label):
    while True:
        try:
            return origin(input(label + ' (https://… ohne Pfad) > ').strip())
        except ValueError:
            print('Bitte eine gültige HTTPS-Adresse mit Domain eingeben.')


def yes(label):
    return input(label + ' [j/N] > ').strip().lower() in ('j', 'ja')


def prepared():
    for path in ('.env.rovo', MARK):
        if os.path.lexists(path):
            raise Stop(path + ' vorhanden. Siehe INSTALLATION.md.')
    folder = Path('relay-data')
    if os.path.lexists(folder) and (folder.is_symlink() or not folder.is_dir() or any(folder.iterdir())):
        raise Stop('Vorhandene Daten bleiben unverändert. Siehe INSTALLATION.md.')
    env = Path('.env')
    if not os.path.lexists(env):
        return None
    if env.is_symlink() or not env.is_file() or env.stat().st_nlink != 1:
        raise Stop('Nur eine reguläre .env kann übernommen werden.')
    fields = {}
    allowed = {'PUBLIC_ORIGIN', 'ADMIN_PIN', 'RELAY_STATE_KEY', 'WEBUI_REDIRECT_URI',
               'RELAY_ENTRYPOINT', 'RELAY_REGISTRATION_OPEN'}
    with env.open() as stream:
        for line in stream:
            if not line.strip() or line.lstrip().startswith('#'):
                continue
            name, sep, value = line.strip().partition('=')
            if not sep or name in fields or (value and name not in allowed):
                raise Stop('Vorhandene Sonderkonfiguration. Bitte manuell prüfen.')
            fields[name] = value
    if fields.get('RELAY_ENTRYPOINT') not in ('', None, 'pending.js') or fields.get('RELAY_REGISTRATION_OPEN') not in (None, '', 'false'):
        raise Stop('Für diese Betriebsart ist eine manuelle Prüfung erforderlich.')
    if fields.get('ADMIN_PIN') and not re.fullmatch('[0-9]{12,32}', fields['ADMIN_PIN']):
        raise Stop('ADMIN_PIN in .env prüfen. Erforderlich sind 12 bis 32 Ziffern.')
    try:
        if fields.get('RELAY_STATE_KEY') and len(base64.b64decode(fields['RELAY_STATE_KEY'], validate=True)) != 32:
            raise ValueError()
        if fields.get('PUBLIC_ORIGIN'):
            origin(fields['PUBLIC_ORIGIN'])
        callback = fields.get('WEBUI_REDIRECT_URI')
        if callback:
            suffix = '/oauth/clients/mcp:relay-atlassian/callback'
            if not callback.endswith(suffix):
                raise ValueError()
            origin(callback[:-len(suffix)])
    except ValueError:
        raise Stop('Schlüssel oder Adresse in .env ungültig. Keine Änderung.') from None
    return fields


def save_prepared(before, relay, chat, pin):
    import shutil
    if prepared() != before:
        raise Stop('Konfiguration während der Eingabe geändert. Bitte neu starten.')
    if before is None:
        write_config(relay, chat, pin)
        return
    suffix = secrets.token_hex(6)
    backup = '.env.backup-' + suffix
    with open('.env', 'rb') as src, os.fdopen(os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as dst:
        shutil.copyfileobj(src, dst)
        dst.flush()
        os.fsync(dst.fileno())
    print('Sicherung angelegt', backup)
    tmp = '.env.new-' + suffix
    write_config(relay, chat, pin, before.get('RELAY_STATE_KEY'), tmp)
    os.replace(tmp, '.env')


def run(args, data=None, capture=False):
    # Keine geerbten Relay-Variablen oder Compose-Overrides im Installationslauf.
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(('RELAY_', 'ROVO_', 'COMPOSE_'))
           and k not in ('PUBLIC_ORIGIN', 'ADMIN_PIN', 'WEBUI_REDIRECT_URI')}
    result = subprocess.run(args, input=data, text=True, env=env,
                            stdout=subprocess.PIPE if capture else None,
                            stderr=subprocess.PIPE if capture else None)
    if result.returncode:
        raise Stop('Docker-Schritt fehlgeschlagen. Docker-Dienst, Compose und Rechte prüfen.')
    return result.stdout


def write_config(relay, chat, pin, key=None, path='.env'):
    key = key or base64.b64encode(secrets.token_bytes(32)).decode()
    values = dict(RELAY_ENTRYPOINT='pending.js', PUBLIC_ORIGIN=relay, ADMIN_PIN=pin,
                  WEBUI_REDIRECT_URI=chat + '/oauth/clients/mcp:relay-atlassian/callback',
                  RELAY_STATE_KEY=key, RELAY_REGISTRATION_OPEN='false')
    if not chat:
        values.update(WEBUI_REDIRECT_URI='', RELAY_DIRECT='true')
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as f:
        for name, value in values.items():
            f.write(name + '=' + value + '\n')


def atlassian(relay):
    print('Vorher den Rückruf beim Anbieter freigeben:', relay + '/oauth/callback')
    print('Die Registrierung erzeugt einmalig einen OAuth-Client bei Atlassian.')
    mcp = ask_url('MCP-Ursprung von Atlassian') + '/v2/mcp'
    auth = ask_url('Freigegebener OAuth-Ursprung')
    while auth == mcp[:-7]:
        print('Der OAuth-Aussteller hat eine andere Adresse als der MCP-Server.')
        auth = ask_url('Freigegebener OAuth-Ursprung')
    print('Ziel', mcp, '· Aussteller', auth)
    if not yes('Rückruf freigegeben und Client jetzt registrieren?'):
        return
    # Node und register.js kommen aus dem bereits gebauten Relay-Image.
    folder = Path(tempfile.mkdtemp(prefix='.env.registration-', dir='.')).resolve()
    print('Geschützter Arbeitsordner für die Registrierung', folder.name)
    run(COMPOSE + ['run', '--rm', '--no-deps', '-T', '--user',
                   str(os.getuid()) + ':' + str(os.getgid()), '-v', str(folder) + ':/out',
                   '-w', '/out', '-e', 'ROVO_MCP=' + mcp, '-e', 'ROVO_AUTH_ORIGIN=' + auth,
                   'relay', 'node', '/app/register.js'])
    values = {}
    for line in (folder / '.env.rovo').read_text().splitlines():
        name, sep, value = line.partition('=')
        if not sep or not re.fullmatch(r"""[^\s'#$"\\]+""", value) or name in values:
            raise Stop('Registrierungsantwort prüfen. Keine automatische Wiederholung.')
        values[name] = value
    if set(values) != {'ROVO_ID', 'ROVO_SECRET', 'ROVO_AUTHORIZE', 'ROVO_TOKEN'}:
        raise Stop('Registrierungsantwort unvollständig.')
    values.update(ROVO_MCP=mcp, ROVO_AUTH_ORIGIN=auth)
    with open('.env', 'a') as f:
        f.write(''.join(k + '=' + v + '\n' for k, v in values.items()))
    # Die einzige Arbeitskopie enthält nur die eben erzeugte Registrierung.
    (folder / '.env.rovo').unlink()
    folder.rmdir()


def health(opened=False):
    # Die Anwendung prüft den öffentlichen Host auch bei lokalen Aufrufen.
    code = """const u=new URL(process.env.PUBLIC_ORIGIN);
    if ((process.env.RELAY_REGISTRATION_OPEN==='true')!==OPENED) process.exit(1);
    require('node:http').get({hostname:'127.0.0.1',port:3000,path:'/health',
      headers:{host:u.host}},r=>{let b='';r.on('data',x=>b+=x);r.on('end',()=>{
      const v=JSON.parse(b);if(r.statusCode!==200||!v.ready||v.mode!=='bridge')process.exit(1);
      console.log(u.origin)})}).setTimeout(2500,()=>process.exit(1));"""
    for _ in range(20):
        try:
            address = run(COMPOSE + ['exec', '-T', 'relay', 'node', '-e',
                          code.replace('OPENED', json.dumps(opened))], capture=True)
            return origin(address.strip())
        except (Stop, ValueError):
            time.sleep(1)
    print('Lokaler Healthcheck fehlgeschlagen. Keine erneute OAuth-Registrierung durchführen.')
    run(COMPOSE + ['ps', '-a', 'relay'])
    raise Stop('Containerstatus und Startmeldungen prüfen. Danach sh install.sh --check ausführen.')


def wait_for_enter():
    print('In Open WebUI „Client registrieren“ wählen und speichern. Danach Enter drücken.')
    if select.select([sys.stdin], [], [], 180)[0]:
        sys.stdin.readline()


def window():
    try:
        run(COMPOSE + ['-f', '-'] + UP,
            data='services:\n  relay:\n    environment:\n      RELAY_REGISTRATION_OPEN: "true"\n')
        health(True)
        wait_for_enter()
    finally:
        print('Registrierung wird geschlossen …')
        run(COMPOSE + UP)
        health(False)
        print('Registrierung geschlossen und geprüft.')


def install():
    before = prepared()
    if before is not None and not yes('Vorbereitete .env sichern und gültige Werte übernehmen?'):
        raise Stop('Keine Änderung.')
    values = before or {}
    if os.geteuid() not in (0, 1000):
        raise Stop('Erstinstallation als root oder mit UID 1000 ausführen.')
    project = re.sub('[^a-z0-9_-]', '', Path.cwd().name.lower()).lstrip('-_')
    if not project or run(['docker', 'ps', '-aq', '--filter',
                           'label=com.docker.compose.project=' + project], capture=True).strip():
        raise Stop('Für dieses Compose-Projekt gibt es bereits Container.')
    import socket
    with socket.socket() as test:
        try:
            test.bind(('127.0.0.1', 17321))
        except OSError:
            raise Stop('Port 17321 ist bereits belegt oder nicht nutzbar.')
    print('1/4  Adressen')
    relay = values.get('PUBLIC_ORIGIN')
    if not relay or relay.rstrip('/') == 'https://relay.example.com':
        relay = ask_url('Öffentliche Relay-Adresse')
    relay = origin(relay)
    print('Relay', relay)
    chat = values.get('WEBUI_REDIRECT_URI', '').split('/oauth/clients/')[0]
    while not chat:
        entered = input('Open-WebUI-Adresse mit https:// oder - für andere Clients > ').strip()
        if entered == '-':
            break
        try:
            chat = origin(entered)
        except ValueError:
            print('HTTPS-Adresse ohne Pfad oder - eingeben.')
    if relay == chat:
        raise Stop('Relay benötigt einen eigenen Ursprung.')
    print('2/4  Administration · PIN mit 12 bis 32 zufälligen Ziffern im Passwortmanager sichern.')
    warnings.simplefilter('error', getpass.GetPassWarning)
    pin = values.get('ADMIN_PIN')
    if pin:
        print('Vorbereitete PIN wird beibehalten.')
    while not pin:
        pin = getpass.getpass('Admin-PIN > ')
        if re.fullmatch('[0-9]{12,32}', pin) and pin == getpass.getpass('PIN wiederholen > '):
            break
        pin = None
        print('Länge, Ziffern und Übereinstimmung prüfen.')
    print('3/4  Erstinstallation', relay, '→ 127.0.0.1:17321 · Open WebUI', chat or 'deaktiviert')
    if not yes('Konfiguration erstellen, Image bauen und Relay starten?'):
        raise Stop('Abgebrochen. Keine Konfiguration angelegt.')
    save_prepared(before, relay, chat, pin)
    if not Path('relay-data').exists():
        os.mkdir('relay-data', 0o700)
    if os.geteuid() == 0:
        os.chown('relay-data', 1000, 1000)
    os.chmod('relay-data', 0o700)
    Path(MARK).touch(exist_ok=False)
    print('Bitte .env mit dem Zustandsschlüssel getrennt und verschlüsselt sichern.')
    run(COMPOSE + ['build', 'relay'])
    if yes('Atlassian Cloud jetzt einrichten?'):
        atlassian(relay)
    print('4/4  Start und Prüfung')
    run(COMPOSE + ['up', '-d', '--no-deps', 'relay'])
    address = health()
    print('Relay ist lokal bereit. Registrierung geschlossen.')
    print('Reverse-Proxy mit TLS und unverändertem Host-Header auf 127.0.0.1:17321 einrichten.')
    print('Extern prüfen', address + '/health', '· Administration', address)
    print('Für M365 im Portal „Server anlegen“ öffnen. Anleitung in M365.md.')
    print('Lokale Clients im Portal unter Einrichtung freigeben.')
    if chat:
        print('Bei vorbereitetem Open-WebUI-Dialog ./install.sh --register ausführen.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--register', action='store_true', help='Registrierung kurz öffnen')
    parser.add_argument('--check', action='store_true', help='Laufenden Direktbetrieb prüfen')
    args = parser.parse_args()
    os.umask(0o077)
    def cancel(*_):
        raise KeyboardInterrupt()
    for sig in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, cancel)
    if not all(Path(f).is_file() for f in ('compose.yaml', 'register.js', 'Dockerfile', 'pending.js')):
        raise Stop('Bitte beide Installationsdateien im Relay-Projektordner ablegen.')
    run(['docker', 'compose', 'version'], capture=True)
    run(['docker', 'info'], capture=True)
    if args.check:
        print('Direktbetrieb bereit, Registrierung geschlossen.', health())
    elif args.register:
        if not Path(MARK).is_file() or not Path('.env').is_file() or Path('.env').is_symlink():
            raise Stop('Nur für die vom Assistenten angelegte Installation.')
        print('Relay wird zweimal neu gestartet. Beide Neustarts unterbrechen laufende Anmeldungen.')
        print('Aktiver Dienst', health())
        if yes('Clientregistrierung jetzt für bis zu 180 Sekunden öffnen?'):
            window()
    else:
        install()


if __name__ == '__main__':
    try:
        main()
    except (Stop, EOFError, KeyboardInterrupt, OSError, getpass.GetPassWarning):
        error = sys.exc_info()[1]
        print(str(error) if isinstance(error, Stop) else 'Abbruch. Voraussetzungen und Rechte prüfen.',
              file=sys.stderr)
        sys.exit(1)
