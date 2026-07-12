#!/usr/bin/env python3
"""GEODE — filesystem server.

Zero-dependency local server: serves the web client and exposes the Mac's
filesystem as JSON for the 3D explorer. Binds to 127.0.0.1 only.
"""

import argparse
import hashlib
import json
import mimetypes
import os
import platform
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")

MAX_ENTRIES = 500        # max entries returned per folder listing
MAX_COUNT_SCAN = 2000    # stop counting a huge folder's total past this
CHILD_COUNT_CAP = 500    # stop counting a subdir's items past this

THUMB_CACHE = os.path.expanduser("~/Library/Caches/geode-thumbs")
SEARCH_MAX_SCAN = 30000  # max entries examined per search
SEARCH_MAX_SECS = 3.0    # max wall-clock time per search
SEARCH_PRUNE = {"node_modules", "__pycache__"}

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".map": "application/json",
}


def count_children(path, include_hidden):
    """(count, capped) — how many entries a directory has, capped for speed."""
    try:
        with os.scandir(path) as it:
            n = 0
            for e in it:
                if not include_hidden and e.name.startswith("."):
                    continue
                n += 1
                if n >= CHILD_COUNT_CAP:
                    return n, True
            return n, False
    except (PermissionError, OSError):
        return 0, False


def entry_info(e, include_hidden):
    """One directory entry -> JSON-able dict. Never raises."""
    info = {
        "name": e.name,
        "path": e.path,
        "is_dir": False,
        "is_link": False,
        "size": 0,
        "mtime": 0,
        "items": 0,
        "items_capped": False,
        "denied": False,
    }
    try:
        info["is_link"] = e.is_symlink()
        info["is_dir"] = e.is_dir(follow_symlinks=False)
        st = e.stat(follow_symlinks=False)
        info["size"] = st.st_size
        info["mtime"] = int(st.st_mtime)
    except (PermissionError, OSError):
        info["denied"] = True
        return info
    if info["is_dir"]:
        if os.access(e.path, os.R_OK | os.X_OK):
            n, capped = count_children(e.path, include_hidden)
            info["items"], info["items_capped"] = n, capped
        else:
            info["denied"] = True
    return info


def list_dir(path, include_hidden):
    path = os.path.abspath(path)
    if not os.path.isdir(path):
        return {"error": "not a directory", "path": path}
    if not os.access(path, os.R_OK | os.X_OK):
        return {"error": "permission denied", "path": path, "denied": True}
    entries = []
    total = 0
    try:
        with os.scandir(path) as it:
            for e in it:
                if not include_hidden and e.name.startswith("."):
                    continue
                total += 1
                if total <= MAX_ENTRIES:
                    entries.append(entry_info(e, include_hidden))
                if total >= MAX_COUNT_SCAN:
                    break
    except (PermissionError, OSError) as ex:
        return {"error": str(ex), "path": path, "denied": True}
    entries.sort(key=lambda d: (not d["is_dir"], d["name"].lower()))
    parent = os.path.dirname(path)
    return {
        "path": path,
        "name": os.path.basename(path) or path,
        "parent": parent if parent != path else None,
        "entries": entries,
        "total": total,
        "truncated": total > MAX_ENTRIES,
        "total_capped": total >= MAX_COUNT_SCAN,
    }


def roots():
    """Top-level 'galaxy': home, the drive, apps, and any mounted volumes."""
    home = os.path.expanduser("~")
    out = []

    def add(path, label=None):
        if not os.path.isdir(path):
            return
        n, capped = count_children(path, False)
        out.append({
            "name": label or (os.path.basename(path) or path),
            "path": path,
            "is_dir": True,
            "is_link": False,
            "size": 0,
            "mtime": 0,
            "items": n,
            "items_capped": capped,
            "denied": not os.access(path, os.R_OK | os.X_OK),
        })

    add(home, "Home")
    add("/", "Macintosh HD")
    add("/Applications", "Applications")
    try:
        with os.scandir("/Volumes") as it:
            for e in it:
                if e.name.startswith("."):
                    continue
                try:
                    target = os.path.realpath(e.path)
                except OSError:
                    continue
                if target == "/":  # the boot volume symlink; already listed
                    continue
                if e.is_dir(follow_symlinks=True):
                    add(e.path, e.name)
    except (PermissionError, OSError):
        pass
    return {"home": home, "entries": out, "host": platform.node()}


def make_thumbnail(path, size):
    """Return the path to a cached PNG thumbnail for `path`, or None."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    os.makedirs(THUMB_CACHE, exist_ok=True)
    key = hashlib.md5(f"{path}|{st.st_mtime}|{size}".encode("utf-8")).hexdigest()
    cachefile = os.path.join(THUMB_CACHE, key + ".png")
    if os.path.isfile(cachefile) and os.path.getsize(cachefile) > 0:
        return cachefile

    # First choice: sips (fast, handles most image formats).
    try:
        subprocess.run(
            ["sips", "-Z", str(size), "-s", "format", "png", path, "--out", cachefile],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        pass
    if os.path.isfile(cachefile) and os.path.getsize(cachefile) > 0:
        return cachefile

    # Fallback: Quick Look (PDFs, movies, documents, ...).
    tmpdir = tempfile.mkdtemp(prefix="geode-ql-")
    try:
        subprocess.run(
            ["qlmanage", "-t", "-s", str(size), "-o", tmpdir, path],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        produced = os.path.join(tmpdir, os.path.basename(path) + ".png")
        if os.path.isfile(produced) and os.path.getsize(produced) > 0:
            shutil.move(produced, cachefile)
            return cachefile
    except (OSError, subprocess.TimeoutExpired):
        pass
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)
    return None


def search_names(root, q, limit):
    """Case-insensitive substring search of entry names under root."""
    root = os.path.abspath(root)
    q = (q or "").strip().lower()
    if not q or not os.path.isdir(root):
        return {"results": [], "scanned": 0, "truncated": False}
    results = []
    scanned = 0
    truncated = False
    deadline = time.monotonic() + SEARCH_MAX_SECS
    for dirpath, dirnames, filenames in os.walk(root, topdown=True, followlinks=False):
        dirnames[:] = [d for d in dirnames
                       if not d.startswith(".") and d not in SEARCH_PRUNE]
        for name, is_dir in [(d, True) for d in dirnames] + [(f, False) for f in filenames]:
            scanned += 1
            if q in name.lower():
                full = os.path.join(dirpath, name)
                size = mtime = 0
                try:
                    st = os.stat(full, follow_symlinks=False)
                    size, mtime = st.st_size, int(st.st_mtime)
                except OSError:
                    pass
                results.append({
                    "name": name,
                    "path": full,
                    "parent": dirpath,
                    "is_dir": is_dir,
                    "size": size,
                    "mtime": mtime,
                })
            if scanned >= SEARCH_MAX_SCAN or time.monotonic() > deadline or len(results) >= limit:
                truncated = True
                break
        if truncated:
            break
    return {"results": results, "scanned": scanned, "truncated": truncated}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # quiet
        pass

    # ---- helpers ----
    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def query(self):
        return urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)

    # ---- routes ----
    def do_GET(self):
        route = urllib.parse.urlparse(self.path).path
        try:
            if route == "/api/raw":
                q = self.query()
                self.serve_raw(q.get("path", [""])[0])
            elif route == "/api/list":
                q = self.query()
                path = q.get("path", [os.path.expanduser("~")])[0]
                hidden = q.get("hidden", ["0"])[0] == "1"
                self.send_json(list_dir(path, hidden))
            elif route == "/api/roots":
                self.send_json(roots())
            elif route == "/api/thumb":
                q = self.query()
                path = os.path.abspath(q.get("path", [""])[0])
                try:
                    size = int(q.get("size", ["256"])[0])
                except ValueError:
                    size = 256
                self.serve_thumb(path, max(64, min(512, size)))
            elif route == "/api/search":
                q = self.query()
                root_dir = q.get("root", [""])[0]
                needle = q.get("q", [""])[0]
                try:
                    limit = int(q.get("limit", ["100"])[0])
                except ValueError:
                    limit = 100
                self.send_json(search_names(root_dir, needle, max(1, limit)))
            else:
                self.serve_static(route)
        except BrokenPipeError:
            pass
        except Exception as ex:  # never let one request kill the server
            try:
                self.send_json({"error": str(ex)}, 500)
            except Exception:
                pass

    def do_POST(self):
        route = urllib.parse.urlparse(self.path).path
        try:
            length = int(self.headers.get("Content-Length") or 0)
            data = json.loads(self.rfile.read(length) or b"{}")
            if route in ("/api/open", "/api/reveal", "/api/trash"):
                path = os.path.abspath(data.get("path", ""))
                if not os.path.exists(path):
                    return self.send_json({"error": "no such path"}, 404)
                if route == "/api/open":
                    subprocess.Popen(["open", path])
                    self.send_json({"ok": True})
                elif route == "/api/reveal":
                    subprocess.Popen(["open", "-R", path])
                    self.send_json({"ok": True})
                else:
                    self.api_trash(path)
            elif route == "/api/mv":
                self.api_mv(data)
            elif route == "/api/mkdir":
                self.api_mkdir(data)
            else:
                self.send_json({"error": "unknown route"}, 404)
        except BrokenPipeError:
            pass
        except Exception as ex:
            try:
                self.send_json({"error": str(ex)}, 500)
            except Exception:
                pass

    def serve_thumb(self, path, size):
        """Serve a cached PNG thumbnail of any file (sips, then Quick Look)."""
        if not os.path.isfile(path):
            return self.send_json({"error": "not a file"}, 404)
        cachefile = make_thumbnail(path, size)
        if not cachefile:
            return self.send_json({"error": "no thumbnail"}, 404)
        with open(cachefile, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=86400")
        self.end_headers()
        self.wfile.write(body)

    def api_mv(self, data):
        src = os.path.abspath(data.get("src", ""))
        dst_dir = os.path.abspath(data.get("dst_dir", ""))
        if not os.path.exists(src):
            return self.send_json({"error": "no such path"}, 404)
        if not os.path.isdir(dst_dir):
            return self.send_json({"error": "destination is not a directory"}, 400)
        dst = os.path.join(dst_dir, os.path.basename(src))
        if os.path.exists(dst):
            return self.send_json({"error": "destination already exists"}, 409)
        if dst == src or dst.startswith(src + os.sep):
            return self.send_json({"error": "cannot move a folder into itself"}, 400)
        shutil.move(src, dst)
        self.send_json({"ok": True, "path": dst})

    def api_trash(self, path):
        """Move to the macOS Trash (recoverable) via Finder."""
        escaped = path.replace("\\", "\\\\").replace('"', '\\"')
        try:
            proc = subprocess.run(
                ["osascript", "-e",
                 f'tell application "Finder" to delete POSIX file "{escaped}"'],
                capture_output=True, text=True, timeout=15)
        except subprocess.TimeoutExpired:
            return self.send_json(
                {"error": "Finder did not respond (automation permission?)"}, 500)
        if proc.returncode == 0:
            self.send_json({"ok": True})
        else:
            self.send_json({"error": proc.stderr.strip() or "trash failed"}, 500)

    def api_mkdir(self, data):
        parent = os.path.abspath(data.get("parent", ""))
        name = (data.get("name") or "").strip()
        if not name or "/" in name or "\0" in name or name in (".", ".."):
            return self.send_json({"error": "invalid name"}, 400)
        if not os.path.isdir(parent):
            return self.send_json({"error": "parent is not a directory"}, 400)
        path = os.path.join(parent, name)
        try:
            os.mkdir(path)
        except FileExistsError:
            return self.send_json({"error": "already exists"}, 409)
        self.send_json({"ok": True, "path": path})

    def serve_raw(self, path):
        """Stream any file on disk for in-app previews, with Range support."""
        path = os.path.abspath(path)
        if not os.path.isfile(path):
            return self.send_json({"error": "not a file"}, 404)
        size = os.path.getsize(path)
        ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
        if path.lower().endswith((".md", ".log")):
            ctype = "text/plain; charset=utf-8"
        start, end = 0, size - 1
        status = 200
        m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range") or "")
        if m and size > 0:
            if m.group(1):
                start = min(int(m.group(1)), size - 1)
            if m.group(2):
                end = min(int(m.group(2)), size - 1)
            status = 206
        length = max(0, end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Disposition", "inline")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(65536, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def serve_static(self, route):
        route = posixpath.normpath(urllib.parse.unquote(route))
        if route in ("/", "."):
            route = "/index.html"
        fpath = os.path.abspath(os.path.join(WEB, route.lstrip("/")))
        if not fpath.startswith(WEB + os.sep) and fpath != WEB:
            return self.send_json({"error": "forbidden"}, 403)
        if not os.path.isfile(fpath):
            return self.send_json({"error": "not found", "path": route}, 404)
        ext = os.path.splitext(fpath)[1].lower()
        ctype = MIME.get(ext, "application/octet-stream")
        with open(fpath, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)


def main():
    ap = argparse.ArgumentParser(description="GEODE filesystem server")
    ap.add_argument("--port", type=int, default=4747)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()

    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    url = f"http://127.0.0.1:{args.port}/"
    print(f"◆ GEODE flying at {url}   (ctrl-c to land)")
    if not args.no_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n◆ landed.")


if __name__ == "__main__":
    main()
