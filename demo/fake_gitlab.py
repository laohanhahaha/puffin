"""Loopback GitLab API fixture. The recorder stores only the presence of authentication."""
import json
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from urllib.parse import quote


@contextmanager
def fake_gitlab(project, *, status=201):
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))))
            authorized = self.headers.get('Authorization') == 'Bearer offline-gitlab-fixture'
            record = dict(path=self.path, authorized=authorized, **body)
            requests.append(record)
            target = '/api/v4/projects/' + quote(project, safe='') + '/merge_requests'
            code = status if authorized and self.path == target and body['title'].startswith('Draft: ') else 400
            data = json.dumps(dict(iid=7, web_url=f'{endpoint}/{project}/-/merge_requests/7')).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            if code == 302:
                self.send_header('Location', endpoint + '/unexpected')
            self.end_headers()
            self.wfile.write(data)

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    endpoint = f'http://127.0.0.1:{server.server_port}'
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield endpoint, requests
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
