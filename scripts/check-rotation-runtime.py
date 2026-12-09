#!/usr/bin/env python3
"""Validate the built rotation Lambda archive without contacting AWS or RDS."""

from __future__ import annotations

import argparse
import math
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile

DEFAULT_ARCHIVE = Path(__file__).resolve().parent.parent / "rotation-function.zip"
COMPLETION_MARKER = "STUDUP_ROTATION_RUNTIME_OK"
CHILD_TIMEOUT_SECONDS = 60
MAX_MEMBER_BYTES = 256 * 1024 * 1024
MAX_TOTAL_BYTES = 1024 * 1024 * 1024


class PackageError(Exception):
    """The archive or its runtime behavior is not acceptable."""


def _safe_parts(name: str) -> tuple[str, ...]:
    if not name or "\x00" in name:
        raise PackageError(f"unsafe archive member name: {name!r}")
    if "\\" in name:
        raise PackageError(f"unsafe path separator in archive member: {name!r}")
    if name.startswith("/") or re.match(r"^[A-Za-z]:", name):
        raise PackageError(f"unsafe absolute archive member: {name!r}")
    trimmed = name[:-1] if name.endswith("/") else name
    parts = trimmed.split("/")
    if not trimmed or any(part in ("", ".", "..") for part in parts):
        raise PackageError(f"unsafe path traversal in archive member: {name!r}")
    return tuple(parts)


def safe_extract(archive_path: Path, destination: Path) -> None:
    if archive_path.is_symlink():
        raise PackageError(f"archive must not be a symlink: {archive_path}")
    if not archive_path.is_file():
        raise PackageError(f"archive does not exist or is not a file: {archive_path}")

    try:
        archive = zipfile.ZipFile(archive_path)
    except (OSError, zipfile.BadZipFile) as error:
        raise PackageError(f"archive is not a readable ZIP file: {error}") from error

    with archive:
        seen: set[str] = set()
        total = 0
        files = 0
        for info in archive.infolist():
            parts = _safe_parts(info.filename)
            key = "/".join(parts)
            if key in seen:
                raise PackageError(f"duplicate archive member: {info.filename!r}")
            seen.add(key)

            mode = info.external_attr >> 16
            if stat.S_ISLNK(mode):
                raise PackageError(f"archive contains a symlink: {info.filename!r}")

            target = destination.joinpath(*parts)
            is_directory = info.is_dir() or stat.S_ISDIR(mode)
            if is_directory:
                if target.is_symlink() or (target.exists() and not target.is_dir()):
                    raise PackageError(f"archive member collides with an existing path: {info.filename!r}")
                target.mkdir(parents=True, exist_ok=True)
                continue
            if target.exists() or target.is_symlink():
                raise PackageError(f"archive member collides with an existing path: {info.filename!r}")

            if info.file_size > MAX_MEMBER_BYTES:
                raise PackageError(f"archive member is too large: {info.filename!r}")
            total += info.file_size
            if total > MAX_TOTAL_BYTES:
                raise PackageError("archive expands beyond the allowed total size")
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(info) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)
            files += 1

        if not files:
            raise PackageError("archive contains no files")


def resolve_child_python() -> str:
    configured = os.environ.get("ROTATION_RUNTIME_PYTHON")
    if configured:
        return configured
    found = shutil.which("python3.12")
    if found:
        return found
    alongside = Path(sys.executable).with_name("python3.12")
    if alongside.is_file():
        return str(alongside)
    if sys.version_info[:2] == (3, 12):
        return sys.executable
    raise PackageError(
        "Python 3.12 is required for the rotation runtime child; install python3.12 or set ROTATION_RUNTIME_PYTHON"
    )


def synthetic_environment(stage: Path) -> dict[str, str]:
    return {
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "LANG": "C",
        "LC_ALL": "C",
        "AWS_ACCESS_KEY_ID": "synthetic-rotation-runtime",
        "AWS_SECRET_ACCESS_KEY": "synthetic-rotation-runtime",
        "AWS_DEFAULT_REGION": "eu-south-1",
        "AWS_REGION": "eu-south-1",
        "AWS_EC2_METADATA_DISABLED": "true",
        "AWS_CONFIG_FILE": str(stage.parent / (stage.name + "-missing-config")),
        "AWS_SHARED_CREDENTIALS_FILE": str(stage.parent / (stage.name + "-missing-credentials")),
        "AWS_MAX_ATTEMPTS": "1",
        "DB_HOST": "synthetic-rotation-db.invalid",
        "DB_PORT": "5432",
        "DB_USER": "synthetic_rotation_user",
        "DB_NAME": "synthetic_rotation_database",
    }


CHILD_SCRIPT = r"""
import socket
import ssl
import sys
from pathlib import Path

STAGE = Path(sys.argv[1]).resolve()
if sys.version_info[:2] != (3, 12):
    raise RuntimeError("The rotation runtime check requires Python 3.12")
sys.path.insert(0, str(STAGE))


def blocked(*args, **kwargs):
    raise RuntimeError("network access is blocked during rotation package validation")


socket.socket.connect = blocked
socket.socket.connect_ex = blocked
socket.create_connection = blocked
socket.getaddrinfo = blocked


def require_origin(module, name):
    origin = Path(getattr(module, "__file__", "")).resolve()
    if not origin.is_relative_to(STAGE):
        raise AssertionError(f"{name} imported from {origin}, outside the staged package {STAGE}")
    return origin


import boto3
import botocore
import botocore.client
import botocore.stub
import pg8000

require_origin(boto3, "boto3")
require_origin(botocore, "botocore")
require_origin(pg8000, "pg8000")
for dependency in ("asn1crypto", "dateutil", "jmespath", "s3transfer", "scramp", "urllib3"):
    try:
        module = __import__(dependency)
    except Exception as error:
        raise AssertionError(f"bundled dependency {dependency} is missing: {error!r}") from error
    require_origin(module, dependency)

import rotate

if not callable(getattr(rotate, "lambda_handler", None)):
    raise AssertionError("rotate.lambda_handler is missing")
require_origin(rotate, "rotate")

ca_path = Path(rotate.CA_BUNDLE).resolve()
if not ca_path.is_relative_to(STAGE):
    raise AssertionError(f"RDS CA bundle resolved outside the staged package: {ca_path}")
if not ca_path.is_file():
    raise AssertionError(f"bundled RDS CA bundle is missing: {ca_path}")
if b"-----BEGIN CERTIFICATE-----" not in ca_path.read_bytes():
    raise AssertionError("bundled RDS CA bundle contains no PEM certificate")

context = rotate.build_ssl_context()
if context.verify_mode != ssl.CERT_REQUIRED:
    raise AssertionError("rotation SSL context does not require certificates")
if not context.check_hostname:
    raise AssertionError("rotation SSL context does not verify hostnames")
if not context.get_ca_certs():
    raise AssertionError("rotation SSL context loaded no CA certificates")

client = rotate.secrets_client
if not isinstance(client, botocore.client.BaseClient):
    raise AssertionError("packaged boto3 did not create a botocore client")
if client.meta.service_model.service_name != "secretsmanager":
    raise AssertionError("packaged botocore did not load the Secrets Manager service model")

arn = "arn:aws:secretsmanager:eu-south-1:123456789012:secret:synthetic-rotation-runtime"
token = "00000000-0000-4000-8000-000000000002"
pending = "Synthetic-Pending-Password-123"
stubber = botocore.stub.Stubber(client)
stubber.add_response(
    "describe_secret",
    {
        "ARN": arn,
        "Name": "synthetic-rotation-runtime",
        "RotationEnabled": True,
        "VersionIdsToStages": {token: ["AWSPENDING"]},
    },
    {"SecretId": arn},
)
stubber.add_response(
    "get_secret_value",
    {
        "ARN": arn,
        "Name": "synthetic-rotation-runtime",
        "SecretString": pending,
        "VersionId": token,
        "VersionStages": ["AWSPENDING"],
    },
    {"SecretId": arn, "VersionId": token, "VersionStage": "AWSPENDING"},
)

connections = []


class Connection:
    def __init__(self):
        self.closed = False

    def close(self):
        self.closed = True


def fake_connect(**kwargs):
    connection = Connection()
    connections.append((kwargs, connection))
    return connection


pg8000.connect = fake_connect
with stubber:
    rotate.lambda_handler({"SecretId": arn, "ClientRequestToken": token, "Step": "testSecret"}, None)
    stubber.assert_no_pending_responses()

if len(connections) != 1:
    raise AssertionError(f"expected one pg8000 connection attempt, got {len(connections)}")
kwargs, connection = connections[0]
if kwargs.get("password") != pending:
    raise AssertionError("pg8000 did not receive the synthetic pending password")
if (kwargs.get("host"), kwargs.get("port"), kwargs.get("user"), kwargs.get("database")) != (
    "synthetic-rotation-db.invalid", 5432, "synthetic_rotation_user", "synthetic_rotation_database"
):
    raise AssertionError("pg8000 did not receive the synthetic database settings")
connection_context = kwargs.get("ssl_context")
if not isinstance(connection_context, ssl.SSLContext):
    raise AssertionError("pg8000 did not receive an SSL context")
if connection_context.verify_mode != ssl.CERT_REQUIRED or not connection_context.check_hostname:
    raise AssertionError("pg8000 SSL context is not CA-backed and hostname-verifying")
if not connection_context.get_ca_certs():
    raise AssertionError("pg8000 SSL context loaded no CA certificates")
if not connection.closed:
    raise AssertionError("the synthetic pg8000 connection was not closed")

print("Packaged rotation function imported bundled dependencies, used the real CA-backed SSL context, and completed testSecret through a stubbed Secrets Manager client")
print("STUDUP_ROTATION_RUNTIME_OK")
"""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", nargs="?", default=str(DEFAULT_ARCHIVE), help="rotation function ZIP to validate")
    parser.add_argument("--timeout", type=float, default=CHILD_TIMEOUT_SECONDS, help="child process timeout in seconds")
    arguments = parser.parse_args(argv)
    if not math.isfinite(arguments.timeout) or arguments.timeout <= 0:
        parser.error("--timeout must be a positive finite number")
    archive_path = Path(arguments.archive)

    stage = Path(tempfile.mkdtemp(prefix="studup-rotation-runtime-"))
    try:
        safe_extract(archive_path, stage)
        for required in ("rotate.py", "global-bundle.pem"):
            if not (stage / required).is_file():
                raise PackageError(f"required package file is missing: {required}")
        child_python = resolve_child_python()
        try:
            result = subprocess.run(
                [child_python, "-I", "-S", "-c", CHILD_SCRIPT, str(stage)],
                cwd=stage,
                env=synthetic_environment(stage),
                capture_output=True,
                text=True,
                timeout=arguments.timeout,
            )
        except subprocess.TimeoutExpired as error:
            raise PackageError(f"rotation runtime child exceeded {arguments.timeout} seconds") from error
        except OSError as error:
            raise PackageError(f"cannot start rotation runtime child: {error}") from error
        if result.returncode != 0:
            detail = (result.stdout + result.stderr).strip()
            raise PackageError(f"rotation runtime child failed:\n{detail}")
        if not result.stdout.splitlines() or result.stdout.splitlines()[-1] != COMPLETION_MARKER:
            raise PackageError("rotation runtime child did not confirm completion")
        sys.stdout.write(result.stdout)
        return 0
    except PackageError as error:
        sys.stderr.write(f"{error}\n")
        return 1
    finally:
        shutil.rmtree(stage)


if __name__ == "__main__":
    raise SystemExit(main())
