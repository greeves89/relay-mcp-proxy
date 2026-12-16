import base64
import contextlib
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import install as w


class Wizard(unittest.TestCase):
    def setUp(self):
        old = Path.cwd()
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, old)
        os.chdir(temp.name)
        for f in ('compose.yaml', 'register.js', 'Dockerfile', 'pending.js'):
            Path(f).touch()
        self.env = Path('.env')

    def test_origins(self):
        self.assertEqual(w.origin('https://RELAY.example.com/'), 'https://relay.example.com')
        for s in ['https://localhost', 'http://example.com', 'https://a.example.com/a',
                  'https://x@y.example.com', 'https://relay.example.com\nX=1', 'https://127.0.0.1',
                  'https://example.com?x=3', 'https://example.com:99999']:
            with self.assertRaises(ValueError):
                w.origin(s)

    def test_protect(self):
        for f in ['.env', '.env.rovo', 'relay-data']:
            p = Path(f)
            p.write_text('Bestand')
            with self.assertRaises(w.Stop):
                w.prepared()
            self.assertEqual(p.read_text(), 'Bestand')
            p.unlink()
        self.env.symlink_to('nicht-vorhanden')
        with self.assertRaises(w.Stop):
            w.prepared()

    def test_create(self):
        pin = '1234567890123456'
        with contextlib.redirect_stdout(io.StringIO()) as out:
            w.write_config('https://relay.example.com', 'https://chat.example.com', pin)
        fields = dict(line.split('=', 1) for line in self.env.read_text().splitlines())
        self.assertEqual(self.env.stat().st_mode & 0o777, 0o600)
        self.assertEqual(len(base64.b64decode(fields['RELAY_STATE_KEY'])), 32)
        self.assertEqual(fields['RELAY_REGISTRATION_OPEN'], 'false')
        self.assertTrue(fields['WEBUI_REDIRECT_URI'].endswith('/mcp:relay-atlassian/callback'))
        self.assertNotIn(pin, out.getvalue())
        with self.assertRaises(FileExistsError):
            w.write_config('https://relay.example.com', 'https://chat.example.com', pin)

    @patch('install.run')
    @patch('install.health')
    def test_registration_closed_on_interrupt(self, health, run):
        with patch('install.wait_for_enter', side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                w.window()
        self.assertIn('up', run.call_args_list[-1].args[0])
        self.assertNotIn('-', run.call_args_list[-1].args[0])
        self.assertTrue(run.call_args_list[0].kwargs['data'])

    def test_interactive_install(self):
        pin = '1234567890123456'
        commands = []
        def docker(args, **opts):
            commands.append(args)
            if args[1] == 'ps':
                self.assertFalse(self.env.exists())
                return ''
            if 'exec' in args:
                return 'https://relay.example.com'
            return ''
        with patch('install.run', side_effect=docker), patch('os.geteuid',return_value=1000), \
                patch('builtins.input',side_effect=['https://relay.example.com','https://chat.example.com','j','n']), \
                patch('getpass.getpass',side_effect=['123',pin,pin]), contextlib.redirect_stdout(io.StringIO()) as out:
            w.install()
        self.assertIn('lokal bereit',out.getvalue())
        self.assertNotIn(pin,out.getvalue())
        self.assertNotIn(pin,str(commands))
        self.assertTrue(Path('relay-data').is_dir())
        self.assertEqual(Path('relay-data').stat().st_mode & 0o777,0o700)
        self.assertTrue(Path(w.MARK).exists())
        self.assertTrue(any('build' in cmd for cmd in commands))
        self.assertTrue(any('up' in cmd for cmd in commands))

    def test_abort(self):
        with patch('install.run', return_value=''), patch('os.geteuid',return_value=1000), \
                patch('builtins.input',side_effect=['https://relay.example.com','https://chat.example.com','n']), \
                patch('getpass.getpass',return_value='1234567890123456'), self.assertRaises(w.Stop):
            w.install()
        self.assertFalse(self.env.exists())

    def test_atlassian(self):
        self.env.touch()
        def docker(args):
            output = Path(args[args.index('-v')+1].split(':')[0])
            (output/'.env.rovo').write_text('ROVO_ID=test\nROVO_SECRET=sample\nROVO_AUTHORIZE=https://auth.example.com/authorize\nROVO_TOKEN=https://auth.example.com/token\n')
        with patch('install.run',side_effect=docker), patch('builtins.input',side_effect=[
                'https://mcp.example.com','https://auth.example.com','j']), contextlib.redirect_stdout(io.StringIO()) as out:
            w.atlassian('https://relay.example.com')
        self.assertNotIn('sample',out.getvalue())
        self.assertIn('ROVO_MCP=https://mcp.example.com/v2/mcp',self.env.read_text())
        self.assertFalse(list(Path('.').glob('.env.registration-*')))

    def test_prepared(self):
        pin = '1234567890123456'
        key = base64.b64encode(os.urandom(32)).decode()
        original = 'PUBLIC_ORIGIN=https://relay.example.com\nADMIN_PIN='+pin+'\nRELAY_STATE_KEY='+key+'\nROVO_ID=\n'
        self.env.write_text(original)
        Path('relay-data').mkdir()
        with patch('install.run', side_effect=lambda args,**kw:'https://proxy.example.com' if 'exec' in args else ''), \
                patch('os.geteuid',return_value=1000), patch('os.chown'), \
                patch('builtins.input',side_effect=['j','https://proxy.example.com','https://chat.example.com','j','n']), \
                patch('getpass.getpass',side_effect=AssertionError), contextlib.redirect_stdout(io.StringIO()) as out:
            w.install()
        backup, = Path('.').glob('.env.backup-*')
        self.assertEqual(backup.read_text(),original)
        self.assertEqual(backup.stat().st_mode & 0o777,0o600)
        self.assertIn('ADMIN_PIN='+pin,self.env.read_text())
        self.assertIn('RELAY_STATE_KEY='+key,self.env.read_text())
        self.assertNotIn(pin,out.getvalue())
        self.assertNotIn(key,out.getvalue())

    def test_prepared_refuse(self):
        for line in ['RELAY_STATE_KEY=ungültig','ROVO_ID=existing','RELAY_REGISTRATION_OPEN=true','FOO=unknown','ADMIN_PIN=123','ADMIN_PIN=\nADMIN_PIN=']:
            self.env.write_text(line)
            with self.assertRaises(w.Stop):
                w.prepared()
            self.assertEqual(self.env.read_text(),line)
        self.env.write_text('ADMIN_PIN=')
        Path('relay-data').mkdir()
        Path('relay-data/services.json').touch()
        with self.assertRaises(w.Stop):
            w.prepared()

    def test_local_only(self):
        w.write_config("https://relay.example.com", "", "1234567890123456")
        config = self.env.read_text().splitlines()
        self.assertIn('WEBUI_REDIRECT_URI=', config)
        self.assertIn('RELAY_DIRECT=true', config)

    def test_issuer_repeated(self):
        with patch('install.run') as docker, patch('builtins.input',side_effect=[
                'https://mcp.example.com','https://mcp.example.com','https://auth.example.com','n']), contextlib.redirect_stdout(io.StringIO()) as out:
            w.atlassian('https://relay.example.com')
        docker.assert_not_called()
        self.assertIn('andere Adresse',out.getvalue())
