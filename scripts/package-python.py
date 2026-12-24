"""Write a fresh ZIP with normalized timestamps; never retain stale archive entries."""

from pathlib import Path
import base64
import csv
import hashlib
import io
import os
import re
import sys
import tempfile
import zipfile

source = Path(sys.argv[1])
output = Path(sys.argv[2])
canonicalize_rotation = sys.argv[3:] == ["--canonicalize-rotation-script"]
if sys.argv[3:] and not canonicalize_rotation:
    raise ValueError("Unsupported package option")
if source.is_symlink() or not source.is_dir():
    raise ValueError("Package source must be an existing directory")
paths = sorted(source.rglob("*"))
if any(path.is_symlink() for path in paths):
    raise ValueError("Package source cannot contain symlinks")
files = [path for path in paths if path.is_file() and "__pycache__" not in path.parts]
if not files:
    raise ValueError("Refusing an empty package")


def record_hash(content):
    return "sha256=" + base64.urlsafe_b64encode(hashlib.sha256(content).digest()).rstrip(b"=").decode("ascii")


def rotation_script_overrides():
    """Normalize only pip's known wheel-script mapping, without traversing RECORD paths."""
    script = source / "bin/jp.py"
    if script not in files:
        raise ValueError("Expected rotation wheel script is missing")
    owners = []
    for record in files:
        if record.name != "RECORD" or not record.parent.name.endswith(".dist-info"):
            continue
        lines = record.read_bytes().splitlines(keepends=True)
        for index, line in enumerate(lines):
            row = next(csv.reader([line.decode("utf8")]))
            if row and row[0] in {"../../bin/jp.py", "bin/jp.py", "../bin/jp.py"}:
                owners.append((record, lines, index, row))
    if len(owners) != 1:
        raise ValueError("Rotation script must have exactly one RECORD owner")
    record, lines, index, row = owners[0]
    # pip --target retains the wheel installation key; it is opaque metadata here.
    if (
        record.parent.parent != source
        or not re.fullmatch(r"jmespath-[0-9.]+\.dist-info", record.parent.name)
        or len(row) != 3
        or row[0] != "../../bin/jp.py"
    ):
        raise ValueError("Unsupported rotation wheel-script RECORD mapping")
    original = script.read_bytes()
    if row[1:] != [record_hash(original), str(len(original))]:
        raise ValueError("Rotation script RECORD integrity mismatch")
    first, separator, body = original.partition(b"\n")
    if not separator or not re.fullmatch(rb"#![^\r\n]*[/\\]python(?:[0-9]+(?:\.[0-9]+)*)?[ \t]*", first):
        raise ValueError("Unsupported Python wheel-script launcher")
    normalized = b"#!/usr/bin/env python3\n" + body
    stream = io.StringIO(newline="")
    csv.writer(stream, lineterminator="\r\n" if lines[index].endswith(b"\r\n") else "\n").writerow(
        [row[0], record_hash(normalized), str(len(normalized))]
    )
    lines[index] = stream.getvalue().encode("utf8")
    return {script: normalized, record: b"".join(lines)}


overrides = rotation_script_overrides() if canonicalize_rotation else {}
descriptor, temporary = tempfile.mkstemp(dir=output.parent, prefix=f".{output.name}.", suffix=".tmp")
os.close(descriptor)
try:
    with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in files:
            info = zipfile.ZipInfo(path.relative_to(source).as_posix(), date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, overrides[path] if path in overrides else path.read_bytes())
    os.replace(temporary, output)
except BaseException:
    Path(temporary).unlink(missing_ok=True)
    raise
