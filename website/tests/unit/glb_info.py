"""Stdlib-only .glb reader: byte size, triangle count and node names (struct + json)."""
import json
import struct
from pathlib import Path


def glb_info(path) -> dict:
    data = Path(path).read_bytes()
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or length != len(data):
        raise ValueError(f"{path}: not a complete GLB")
    clen, ctype = struct.unpack_from("<II", data, 12)
    if ctype != 0x4E4F534A:
        raise ValueError(f"{path}: first chunk is not JSON")
    doc = json.loads(data[20:20 + clen].decode("utf-8"))
    accessors = doc.get("accessors", [])
    tris = 0
    for mesh in doc.get("meshes", []):
        for prim in mesh.get("primitives", []):
            if prim.get("mode", 4) != 4:
                continue
            idx = prim.get("indices")
            count = accessors[idx]["count"] if idx is not None else accessors[prim["attributes"]["POSITION"]]["count"]
            tris += count // 3
    return {"bytes": len(data), "triangles": tris, "nodes": [n.get("name", "") for n in doc.get("nodes", [])]}
