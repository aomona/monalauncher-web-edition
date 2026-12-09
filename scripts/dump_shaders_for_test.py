#!/usr/bin/env python3
"""Extract the local client's shaders and optionally serve the bundle to the Vite test page."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path, PurePosixPath
import re
from zipfile import ZipFile

ROOT = Path("/tmp/mc263_inspect")
SHADER_PATH = re.compile(r"assets/[^/]+/shaders/.+\.(?:vsh|fsh|glsl)$")
INCLUDE = re.compile(r'^[ \t]*#[ \t]*include[ \t]+(?:<([^>\n]+)>|"([^"\n]+)")[ \t]*(?://[^\n]*)?$', re.MULTILINE)


def expand_includes(path, sources, stack=()):
    if path in stack:
        raise ValueError(f"cyclic shader include: {' -> '.join((*stack, path))}")

    def include(match):
        angle_path, relative_path = match.groups()
        if angle_path:
            namespace, _, name = angle_path.rpartition(":")
            target = f"assets/{namespace or 'minecraft'}/shaders/include/{name}"
        else:
            target = str(PurePosixPath(path).parent / relative_path)
        if target not in sources:
            raise ValueError(f"{path}: missing shader include {target}")
        return expand_includes(target, sources, (*stack, path))

    return INCLUDE.sub(include, sources[path])


def extract(jar, output):
    with ZipFile(jar) as archive:
        version = json.loads(archive.read("version.json"))["id"]
        sources = {
            path: archive.read(path).decode("utf-8-sig")
            for path in sorted(archive.namelist())
            if SHADER_PATH.fullmatch(path)
        }

    stages = [
        {"path": path, "source": expand_includes(path, sources)}
        for path in sources
        if path.endswith((".vsh", ".fsh"))
    ]
    includes = {path: source for path, source in sources.items() if path.endswith(".glsl")}
    if not stages:
        raise ValueError(f"No shader stages found in {jar}")
    output.write_text(json.dumps({"version": version, "stages": stages, "includes": includes}), encoding="utf-8")
    print(f"Minecraft {version}: {len(stages)} shader stages and {len(includes)} includes -> {output}", flush=True)


def serve_bundle(output, port):
    class BundleHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/shaders_bundle.json":
                self.send_error(404)
                return

            data = output.read_bytes()
            self.send_response(200)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    with ThreadingHTTPServer(("127.0.0.1", port), BundleHandler) as server:
        print(f"Serving shader bundle at http://127.0.0.1:{port}/shaders_bundle.json", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jar", type=Path, default=ROOT / "client.jar")
    parser.add_argument("--port", type=int, default=5179)
    parser.add_argument("--serve", action="store_true")
    args = parser.parse_args()
    output = ROOT / "shaders_bundle.json"
    ROOT.mkdir(parents=True, exist_ok=True)
    extract(args.jar, output)
    if args.serve:
        serve_bundle(output, args.port)


if __name__ == "__main__":
    main()

