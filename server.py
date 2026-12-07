#!/usr/bin/env python3
"""Fearless Draft Room — local dev server (Python stdlib only, no deps).

Serves public/ at / and data/ at /data/. Run from the app/ directory:
    python3 server.py            # http://localhost:8765
    python3 server.py 9000       # custom port
"""
import http.server, os, socketserver, sys

HERE = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=HERE, **kw)

    def translate_path(self, path):
        # map "/" and bare asset names onto public/
        clean = path.split("?")[0].split("#")[0]
        if clean == "/" or clean == "":
            return os.path.join(HERE, "public", "index.html")
        if clean.startswith("/data/"):
            return os.path.join(HERE, clean.lstrip("/"))
        return os.path.join(HERE, "public", clean.lstrip("/"))

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    with socketserver.ThreadingTCPServer(("", port), Handler) as httpd:
        print(f"Fearless Draft Room running at http://localhost:{port}")
        httpd.serve_forever()
