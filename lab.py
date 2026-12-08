from contextlib import contextmanager
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from secrets import token_urlsafe
import sys
from threading import Event, Lock, Thread
from time import sleep
from urllib.parse import urlsplit


ROLES = {'alpha': ('R17', True), 'beta': ('R28', True), 'alpha-reader': ('R17', False)}
FILES = {'/notes.txt': ('R17', 'notes.txt', .46), '/r28.txt': ('R28', 'r28.txt', .08)}


@contextmanager
def hosting(root, host='127.0.0.1', port=0):
    root = Path(root).resolve()
    payloads = {name: (root / name).read_bytes() for _, name, _ in FILES.values()}
    sessions = {}
    withdrawn = set()
    lock = Lock()

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args):
            super().__init__(*args, directory=str(root))

        def log_message(self, *args):
            pass

        def reply(self, status, body=b'', mime='application/json', cookie=None, delay=0):
            self.send_response(status)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(body)))
            if cookie:
                self.send_header('Set-Cookie', cookie)
            self.end_headers()
            if delay:
                self.wfile.flush()
                sleep(delay)
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def role(self):
            cookie = SimpleCookie(self.headers.get('Cookie', '')).get('interview_session')
            return sessions.get(cookie.value) if cookie else None

        def do_POST(self):
            path = urlsplit(self.path).path
            if path == '/sample-session':
                try:
                    choice = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))))['role']
                    role = ROLES[choice]
                except (ValueError, KeyError, TypeError):
                    self.reply(400)
                    return
                with lock:
                    token = token_urlsafe(24)
                    sessions[token] = role
                cookie = f'interview_session={token}; Path=/; HttpOnly; SameSite=Strict'
                self.reply(200, b'{}', cookie=cookie)
            elif path == '/withdraw':
                with lock:
                    permitted = self.role() == ('R17', True)
                    if permitted:
                        withdrawn.add('R17')
                self.reply(200 if permitted else 403, b'{}')
            else:
                self.reply(404)

        def do_GET(self):
            path = urlsplit(self.path).path
            if path in FILES:
                person, name, delay = FILES[path]
                with lock:
                    permitted = self.role() == (person, True) and person not in withdrawn
                if permitted:
                    self.reply(200, payloads[name], 'text/plain', delay=delay)
                else:
                    self.reply(403)
            elif path in ('/', '/index.html', '/app.js'):
                super().do_GET()
            else:
                self.reply(404)

        def do_HEAD(self):
            path = urlsplit(self.path).path
            self.reply(405 if path in FILES else 404)

    with ThreadingHTTPServer((host, port), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}'
        finally:
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    import os
    with hosting(sys.argv[1] if len(sys.argv) > 1 else 'dist',
                 os.environ.get('LAB_HOST', '127.0.0.1'),
                 int(os.environ.get('LAB_PORT', '0'))) as url:
        print(url, flush=True)
        Event().wait()
