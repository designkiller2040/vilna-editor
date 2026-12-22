#!/usr/bin/env python3
"""Local server for the Logo -> 3D poster app.

It serves the page AND saves your project automatically to a folder on this computer,
so the work is not tied to one browser:

    exports/                every file you export (MOV, GIF, WebM, PNG, GLB, STL) is saved here automatically
    project.json            settings, texts and their times, timeline, logo, ...
    project.prev.json       the version before the last save (a safety copy)
    background-video.<ext>  the background video
    video.json              the video's original name

Start it with:   python3 server.py
Open:            http://localhost:8765/index.html

Optional environment variables:
    LOGO3D_SAVE_DIR   where to save (default: ~/Logo3D Poster)
    PORT              port (default 8765)

It only listens on this computer (127.0.0.1), never on the network.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

APP_DIR = os.path.dirname(os.path.abspath(__file__))
SAVE_DIR = os.environ.get("LOGO3D_SAVE_DIR") or os.path.join(os.path.expanduser("~"), "Logo3D Poster")
PORT = int(os.environ.get("PORT", "8765"))
MAX_BODY = 8 * 1024 ** 3                      # 8 GB, plenty for a video
PROJECT = os.path.join(SAVE_DIR, "project.json")
PREV = os.path.join(SAVE_DIR, "project.prev.json")
VIDEO_META = os.path.join(SAVE_DIR, "video.json")
EXPORT_DIR = os.path.join(SAVE_DIR, "exports")
STUDIO = os.path.join(SAVE_DIR, "studio.json")          # the redesigned app (studio.html) keeps its own project
MEDIA_DIR = os.path.join(SAVE_DIR, "media")
PROJECTS_DIR = os.path.join(SAVE_DIR, "projects")        # parked projects: "save this one and start another"

os.makedirs(SAVE_DIR, exist_ok=True)
os.makedirs(EXPORT_DIR, exist_ok=True)
os.makedirs(MEDIA_DIR, exist_ok=True)
os.makedirs(PROJECTS_DIR, exist_ok=True)


PROJECT_FILE = re.compile(r"[0-9]{8}-[0-9]{6}-[a-z0-9-]{0,40}\.json")


def list_projects():
    out = []
    for name in sorted(os.listdir(PROJECTS_DIR), reverse=True):
        if not PROJECT_FILE.fullmatch(name):
            continue
        try:
            with open(os.path.join(PROJECTS_DIR, name), encoding="utf-8") as f:
                d = json.load(f)
            clips = json.loads((d.get("keys") or {}).get("logo3d.studio.clips") or "[]")
            pv = next(({"id": c.get("id"), "kind": c.get("kind")} for c in clips if c.get("kind") in ("image", "video") and re.fullmatch(r"[a-z0-9]{6,32}", str(c.get("id") or ""))), None)
            out.append({"file": name, "name": d.get("name") or "Untitled", "saved": d.get("saved"), "clips": len(clips), "preview": pv})
        except Exception:                                           # noqa: BLE001  (a broken file is just skipped)
            continue
    return out


def media_path(path):
    m = re.fullmatch(r"/api/media/([a-z0-9]{6,32})", path)
    return os.path.join(MEDIA_DIR, m.group(1)) if m else None


def video_info():
    try:
        with open(VIDEO_META, encoding="utf-8") as f:
            meta = json.load(f)
        path = os.path.join(SAVE_DIR, meta["file"])
        if os.path.isfile(path):
            return meta, path
    except Exception:
        pass
    return None, None


def remove_videos():
    for name in os.listdir(SAVE_DIR):
        if name.startswith("background-video") or name == "video.json":
            try:
                os.remove(os.path.join(SAVE_DIR, name))
            except OSError:
                pass


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=APP_DIR, **kwargs)

    # never let the browser keep an old copy of the page
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        if args and "/api/" in str(args[0]):
            return
        super().log_message(fmt, *args)

    def _json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path, ctype):
        size = os.path.getsize(path)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.end_headers()
        with open(path, "rb") as f:
            shutil.copyfileobj(f, self.wfile, 1 << 20)

    def _receive(self, dest):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise ValueError("file too large")
        left = n
        with open(dest, "wb") as f:
            while left > 0:
                chunk = self.rfile.read(min(1 << 20, left))
                if not chunk:
                    break
                f.write(chunk)
                left -= len(chunk)
        return n

    def do_GET(self):
        _o = urlparse(self.path)
        _m = re.fullmatch(r"/open/([0-9a-z.-]+)", _o.path)
        if _m and PROJECT_FILE.fullmatch(_m.group(1)) and os.path.isfile(os.path.join(PROJECTS_DIR, _m.group(1))):
            # /open/<project file>: make that saved project the current one, then show the editor with an empty browser copy
            if os.path.isfile(STUDIO):
                shutil.copyfile(STUDIO, os.path.join(SAVE_DIR, "studio.prev.json"))
            shutil.copyfile(os.path.join(PROJECTS_DIR, _m.group(1)), STUDIO)
            self.send_response(302); self.send_header("Location", "/studio.html?reset=1"); self.send_header("Cache-Control", "no-store"); self.end_headers()
            return
        path = urlparse(self.path).path
        if path == "/api/info":
            meta, _ = video_info()
            return self._json(200, {
                "dir": SAVE_DIR,
                "exportDir": EXPORT_DIR,
                "studio": True,
                "hasProject": os.path.isfile(PROJECT),
                "hasVideo": bool(meta),
                "videoName": meta["name"] if meta else None,
                "videoType": meta["type"] if meta else None,
            })
        if path == "/api/project":
            if not os.path.isfile(PROJECT):
                return self._json(404, {"error": "no saved project yet"})
            return self._send_file(PROJECT, "application/json")
        if path == "/api/projects":
            return self._json(200, {"projects": list_projects()})
        if path == "/api/studio":
            if not os.path.isfile(STUDIO):
                return self._json(404, {"error": "no saved project yet"})
            return self._send_file(STUDIO, "application/json")
        if media_path(path):
            if not os.path.isfile(media_path(path)):
                return self._json(404, {"error": "no such file"})
            return self._send_file(media_path(path), "application/octet-stream")
        if path == "/api/video":
            meta, vpath = video_info()
            if not meta:
                return self._json(404, {"error": "no saved video"})
            return self._send_file(vpath, meta.get("type") or "application/octet-stream")
        return super().do_GET()

    def do_PUT(self):
        path = urlparse(self.path).path
        try:
            if path == "/api/project":
                tmp = PROJECT + ".tmp"
                self._receive(tmp)
                with open(tmp, encoding="utf-8") as f:
                    json.load(f)                                   # refuse anything that is not valid JSON
                if os.path.isfile(PROJECT):
                    shutil.copyfile(PROJECT, PREV)
                os.replace(tmp, PROJECT)
                return self._json(200, {"ok": True})
            if path == "/api/studio":
                tmp = STUDIO + ".tmp"
                self._receive(tmp)
                with open(tmp, encoding="utf-8") as f:
                    json.load(f)
                if os.path.isfile(STUDIO):
                    shutil.copyfile(STUDIO, os.path.join(SAVE_DIR, "studio.prev.json"))
                os.replace(tmp, STUDIO)
                return self._json(200, {"ok": True})
            if media_path(path):
                tmp = media_path(path) + ".part"
                self._receive(tmp)
                os.replace(tmp, media_path(path))
                return self._json(200, {"ok": True})
            if path == "/api/export":                               # an exported file: saved straight into the exports folder
                name = os.path.basename(unquote(self.headers.get("X-Filename") or "export"))
                stem, ext = os.path.splitext(name)
                stem = re.sub(r"[^A-Za-z0-9._ -]+", "_", stem).strip(" .") or "export"
                ext = ext.lower() if re.fullmatch(r"\.[a-z0-9]{1,6}", ext.lower() or "") else ""
                final = f"{stem}-{time.strftime('%Y%m%d-%H%M%S')}{ext}"
                n = 1
                while os.path.exists(os.path.join(EXPORT_DIR, final)):
                    n += 1
                    final = f"{stem}-{time.strftime('%Y%m%d-%H%M%S')}-{n}{ext}"
                tmp = os.path.join(EXPORT_DIR, final + ".part")
                size = self._receive(tmp)
                os.replace(tmp, os.path.join(EXPORT_DIR, final))
                return self._json(200, {"ok": True, "name": final, "path": os.path.join(EXPORT_DIR, final), "size": size})
            if path == "/api/video":
                name = os.path.basename(unquote(self.headers.get("X-Filename") or "background"))
                ext = os.path.splitext(name)[1].lower()
                if not re.fullmatch(r"\.[a-z0-9]{1,6}", ext or ""):
                    ext = ".mp4"
                tmp = os.path.join(SAVE_DIR, "upload-video.tmp")        # (must not start with "background-video": remove_videos() would delete it)
                self._receive(tmp)
                remove_videos()
                final = "background-video" + ext
                os.replace(tmp, os.path.join(SAVE_DIR, final))
                with open(VIDEO_META, "w", encoding="utf-8") as f:
                    json.dump({"file": final, "name": name, "type": self.headers.get("Content-Type") or ""}, f)
                return self._json(200, {"ok": True})
        except Exception as e:                                      # noqa: BLE001
            return self._json(500, {"error": str(e)})
        return self._json(404, {"error": "unknown path"})

    def do_HEAD(self):
        path = urlparse(self.path).path
        if media_path(path):
            self.send_response(200 if os.path.isfile(media_path(path)) else 404)
            self.send_header("Content-Length", "0")
            return self.end_headers()
        return super().do_HEAD()

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/open-exports":                             # show the exports folder in Finder / Explorer
            try:
                if sys.platform == "darwin":
                    subprocess.Popen(["open", EXPORT_DIR])
                elif sys.platform.startswith("win"):
                    os.startfile(EXPORT_DIR)                        # noqa: S606
                else:
                    subprocess.Popen(["xdg-open", EXPORT_DIR])
                return self._json(200, {"ok": True})
            except Exception as e:                                  # noqa: BLE001
                return self._json(500, {"error": str(e)})
        if path == "/api/projects/copy":
            fn = (parse_qs(urlparse(self.path).query).get("file") or [""])[0]
            src = os.path.join(PROJECTS_DIR, fn)
            if not PROJECT_FILE.fullmatch(fn) or not os.path.isfile(src):
                return self._json(404, {"error": "no such project"})
            try:
                with open(src, encoding="utf-8") as f:
                    d = json.load(f)
                d["name"] = (d.get("name") or "Untitled")[:50] + " copy"
                slug = re.sub(r"[^a-z0-9]+", "-", d["name"].lower()).strip("-")[:40]
                new = time.strftime("%Y%m%d-%H%M%S") + "-" + slug + ".json"
                with open(os.path.join(PROJECTS_DIR, new), "w", encoding="utf-8") as f:
                    json.dump(d, f)
                return self._json(200, {"ok": True, "file": new})
            except Exception as e:                                  # noqa: BLE001
                return self._json(500, {"error": str(e)})
        if path == "/api/projects/rename":
            q = parse_qs(urlparse(self.path).query)
            fn = (q.get("file") or [""])[0]; nm = ((q.get("name") or [""])[0]).strip()[:50]
            fp = os.path.join(PROJECTS_DIR, fn)
            if not PROJECT_FILE.fullmatch(fn) or not os.path.isfile(fp) or not nm:
                return self._json(404, {"error": "no such project or empty name"})
            try:
                with open(fp, encoding="utf-8") as f:
                    d = json.load(f)
                d["name"] = nm
                tmp = fp + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(d, f)
                os.replace(tmp, fp)
                return self._json(200, {"ok": True, "name": nm})
            except Exception as e:                                  # noqa: BLE001
                return self._json(500, {"error": str(e)})
        if path in ("/api/projects/park", "/api/projects/restore"):
            q = parse_qs(urlparse(self.path).query)
            try:
                if path.endswith("park"):
                    if not os.path.isfile(STUDIO):
                        return self._json(404, {"error": "nothing to save"})
                    with open(STUDIO, encoding="utf-8") as f:
                        d = json.load(f)
                    name = (q.get("name") or ["Untitled"])[0][:60] or "Untitled"
                    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40]
                    d["name"] = name
                    fn = time.strftime("%Y%m%d-%H%M%S") + "-" + slug + ".json"
                    with open(os.path.join(PROJECTS_DIR, fn), "w", encoding="utf-8") as f:
                        json.dump(d, f)
                    return self._json(200, {"ok": True, "file": fn})
                fn = (q.get("file") or [""])[0]
                if not PROJECT_FILE.fullmatch(fn) or not os.path.isfile(os.path.join(PROJECTS_DIR, fn)):
                    return self._json(404, {"error": "no such project"})
                if os.path.isfile(STUDIO):
                    shutil.copyfile(STUDIO, os.path.join(SAVE_DIR, "studio.prev.json"))
                shutil.copyfile(os.path.join(PROJECTS_DIR, fn), STUDIO)
                return self._json(200, {"ok": True})
            except Exception as e:                                  # noqa: BLE001
                return self._json(500, {"error": str(e)})
        return self._json(404, {"error": "unknown path"})

    def do_DELETE(self):
        path = urlparse(self.path).path
        if path == "/api/studio":
            if os.path.isfile(STUDIO):
                os.replace(STUDIO, os.path.join(SAVE_DIR, "studio.prev.json"))
            return self._json(200, {"ok": True})
        m = re.fullmatch(r"/api/projects/([0-9a-z.-]+)", path)
        if m and PROJECT_FILE.fullmatch(m.group(1)):
            p = os.path.join(PROJECTS_DIR, m.group(1))
            if os.path.isfile(p):
                os.remove(p)
            return self._json(200, {"ok": True})
        if path == "/api/video":
            remove_videos()
            return self._json(200, {"ok": True})
        if path == "/api/project":
            for p in (PROJECT,):
                if os.path.isfile(p):
                    os.remove(p)                                    # project.prev.json stays as a safety copy
            return self._json(200, {"ok": True})
        return self._json(404, {"error": "unknown path"})


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Logo -> 3D is running:  http://localhost:{PORT}/index.html")
    print(f"Your exported files are saved automatically in:  {EXPORT_DIR}")
    print(f"Your project is saved automatically in:  {SAVE_DIR}")
    print("Leave this window open while you work. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
