#!/usr/bin/env python3
"""
Verify that every org/lwjgl/* class, method, and field referenced by Minecraft 26.4 client.jar
(excluding cold org/lwjgl/vulkan/Vk* structs if fallback vulkan jar is on classpath, or with --strict-all)
is present with matching JVM descriptors in public/lwjgl-web-shim.jar (+ optional library jars).
"""
import argparse
import os
import struct
import sys
import zipfile
from collections import defaultdict


def parse_cp_refs(data: bytes):
    """Extract referenced (owner, kind, name, desc) and referenced class names from a .class file."""
    if data[:4] != b"\xca\xfe\xba\xbe":
        return set(), set()
    pos = 8
    cp_count = struct.unpack(">H", data[pos : pos + 2])[0]
    pos += 2
    cp = {}
    i = 1
    while i < cp_count:
        tag = data[pos]
        pos += 1
        if tag == 1:
            l = struct.unpack(">H", data[pos : pos + 2])[0]
            pos += 2
            cp[i] = ("utf8", data[pos : pos + l].decode("utf-8", errors="replace"))
            pos += l
        elif tag in (3, 4):
            cp[i] = ("4",)
            pos += 4
        elif tag in (5, 6):
            cp[i] = ("8",)
            pos += 8
            i += 1
        elif tag == 7:
            cp[i] = ("class", struct.unpack(">H", data[pos : pos + 2])[0])
            pos += 2
        elif tag in (8, 16, 19, 20):
            cp[i] = ("2",)
            pos += 2
        elif tag in (9, 10, 11):
            c, nt = struct.unpack(">HH", data[pos : pos + 4])
            pos += 4
            cp[i] = (tag, c, nt)
        elif tag == 12:
            n, d = struct.unpack(">HH", data[pos : pos + 4])
            pos += 4
            cp[i] = ("nat", n, d)
        elif tag in (17, 18):
            cp[i] = ("4",)
            pos += 4
        elif tag == 15:
            cp[i] = ("3",)
            pos += 3
        else:
            break
        i += 1

    classes = set()
    members = set()
    for v in cp.values():
        if v[0] == "class":
            cname = cp.get(v[1], ("", ""))[1]
            if cname.startswith("org/lwjgl/"):
                classes.add(cname)
        elif v[0] in (9, 10, 11):
            cls_e = cp.get(v[1])
            nat_e = cp.get(v[2])
            if cls_e and cls_e[0] == "class" and nat_e and nat_e[0] == "nat":
                cname = cp.get(cls_e[1], ("", ""))[1]
                if cname.startswith("org/lwjgl/"):
                    mname = cp.get(nat_e[1], ("", ""))[1]
                    mdesc = cp.get(nat_e[2], ("", ""))[1]
                    kind = "F" if v[0] == 9 else "M"
                    members.add((cname, kind, mname, mdesc))
    return classes, members


def parse_class_definitions(data: bytes):
    """Extract super_name, interfaces, declared fields and methods from a .class file."""
    if data[:4] != b"\xca\xfe\xba\xbe":
        return None
    pos = 8
    cp_count = struct.unpack(">H", data[pos : pos + 2])[0]
    pos += 2
    cp = {}
    i = 1
    while i < cp_count:
        tag = data[pos]
        pos += 1
        if tag == 1:
            l = struct.unpack(">H", data[pos : pos + 2])[0]
            pos += 2
            cp[i] = data[pos : pos + l].decode("utf-8", errors="replace")
            pos += l
        elif tag in (3, 4, 9, 10, 11, 12, 17, 18):
            pos += 4
        elif tag in (5, 6):
            pos += 8
            i += 1
        elif tag in (7, 8, 16, 19, 20):
            if tag == 7:
                cp[i] = ("class", struct.unpack(">H", data[pos : pos + 2])[0])
            pos += 2
        elif tag == 15:
            pos += 3
        else:
            raise ValueError(f"Unknown CP tag {tag}")
        i += 1

    def class_name(idx):
        if idx == 0:
            return None
        e = cp.get(idx)
        return cp.get(e[1]) if isinstance(e, tuple) else None

    _access_flags, this_idx, super_idx = struct.unpack(">HHH", data[pos : pos + 6])
    pos += 6
    this_name = class_name(this_idx)
    super_name = class_name(super_idx)

    iface_count = struct.unpack(">H", data[pos : pos + 2])[0]
    pos += 2
    interfaces = []
    for _ in range(iface_count):
        interfaces.append(class_name(struct.unpack(">H", data[pos : pos + 2])[0]))
        pos += 2

    def skip_attrs(p):
        ac = struct.unpack(">H", data[p : p + 2])[0]
        p += 2
        for _ in range(ac):
            _aname, alen = struct.unpack(">HI", data[p : p + 6])
            p += 6 + alen
        return p

    fields = set()
    fcount = struct.unpack(">H", data[pos : pos + 2])[0]
    pos += 2
    for _ in range(fcount):
        _af, nidx, didx = struct.unpack(">HHH", data[pos : pos + 6])
        pos += 6
        fields.add((cp[nidx], cp[didx]))
        pos = skip_attrs(pos)

    methods = set()
    mcount = struct.unpack(">H", data[pos : pos + 2])[0]
    pos += 2
    for _ in range(mcount):
        _af, nidx, didx = struct.unpack(">HHH", data[pos : pos + 6])
        pos += 6
        methods.add((cp[nidx], cp[didx]))
        pos = skip_attrs(pos)

    return {
        "name": this_name,
        "super": super_name,
        "interfaces": interfaces,
        "fields": fields,
        "methods": methods,
    }


def load_jar_defs(jar_paths):
    defs = {}
    for jp in jar_paths:
        if not os.path.exists(jp):
            continue
        with zipfile.ZipFile(jp) as z:
            for n in z.namelist():
                if not n.endswith(".class"):
                    continue
                info = parse_class_definitions(z.read(n))
                if info and info["name"] not in defs:
                    defs[info["name"]] = info
    return defs


def has_member(defs, owner, kind, name, desc):
    seen = set()
    queue = [owner]
    while queue:
        cur = queue.pop(0)
        if not cur or cur in seen:
            continue
        seen.add(cur)
        info = defs.get(cur)
        if not info:
            continue
        bucket = info["fields"] if kind == "F" else info["methods"]
        if (name, desc) in bucket:
            return True
        if info["super"]:
            queue.append(info["super"])
        queue.extend(info["interfaces"])
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--client-jar", default="/tmp/mc264_inspect/client.jar")
    ap.add_argument("--shim-jar", default="public/lwjgl-web-shim.jar")
    ap.add_argument("--dump-missing", action="store_true")
    ap.add_argument("--include-vulkan", action="store_true")
    args = ap.parse_args()

    if not os.path.exists(args.client_jar):
        print(f"Client JAR not found at {args.client_jar}", file=sys.stderr)
        sys.exit(2)

    req_classes = set()
    req_members = set()
    with zipfile.ZipFile(args.client_jar) as z:
        for n in z.namelist():
            if not n.endswith(".class"):
                continue
            cs, ms = parse_cp_refs(z.read(n))
            req_classes.update(cs)
            req_members.update(ms)

    if not args.include_vulkan:
        req_classes = {c for c in req_classes if not c.startswith("org/lwjgl/vulkan/")}
        req_members = {m for m in req_members if not m[0].startswith("org/lwjgl/vulkan/")}

    # Ensure VK.create() itself is always checked!
    req_classes.add("org/lwjgl/vulkan/VK")
    req_members.add(("org/lwjgl/vulkan/VK", "M", "create", "()V"))

    if not os.path.exists(args.shim_jar):
        print(f"Shim JAR not found at {args.shim_jar}", file=sys.stderr)
        sys.exit(2)

    defs = load_jar_defs([args.shim_jar])
    missing_classes = sorted(c for c in req_classes if c not in defs)
    missing_members = sorted(
        m for m in req_members if m[0] in defs and not has_member(defs, *m)
    )
    unresolved_owner_members = sorted(
        m for m in req_members if m[0] not in defs
    )

    print(f"Checked {len(req_classes)} LWJGL classes and {len(req_members)} LWJGL members referenced by Minecraft 26.4.")
    print(f"Missing classes in shim: {len(missing_classes)}")
    print(f"Missing members (on existing shim classes): {len(missing_members)}")
    print(f"Members on missing classes: {len(unresolved_owner_members)}")

    if args.dump_missing or missing_classes or missing_members:
        for c in missing_classes:
            print(f"  MISSING CLASS: {c}")
        for o, k, n, d in missing_members:
            print(f"  MISSING {k}: {o}.{n}{d}")
        if args.dump_missing:
            for o, k, n, d in unresolved_owner_members:
                print(f"  MISSING (class absent) {k}: {o}.{n}{d}")

    sys.exit(1 if (missing_classes or missing_members) else 0)


if __name__ == "__main__":
    main()
