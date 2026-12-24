from pathlib import Path
import base64
import csv
import hashlib
import io
import os
import shutil
import subprocess
import tempfile
import unittest
import venv
import zipfile


ROOT = Path(__file__).parents[2]


class Packaging(unittest.TestCase):
    @staticmethod
    def digest(content):
        return "sha256=" + base64.urlsafe_b64encode(hashlib.sha256(content).digest()).rstrip(b"=").decode("ascii")

    def test_real_pip_interpreter_roots_produce_identical_rotation_packages(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            wheel = root / "jmespath-1.1.0-py3-none-any.whl"
            contents = {
                "jmespath/__init__.py": b"# library unchanged\n",
                "jmespath-1.1.0.data/scripts/jp.py": b"#!python\nprint('fixture')\n",
                "jmespath-1.1.0.dist-info/METADATA": b"Metadata-Version: 2.1\nName: jmespath\nVersion: 1.1.0\n",
                "jmespath-1.1.0.dist-info/WHEEL": b"Wheel-Version: 1.0\nGenerator: fixture\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
                "jmespath-1.1.0.dist-info/LICENSE.txt": b"fixture license\n",
            }
            rows = [[name, self.digest(data), str(len(data))] for name, data in contents.items()]
            rows.append(["jmespath-1.1.0.dist-info/RECORD", "", ""])
            record = io.StringIO(newline="")
            csv.writer(record).writerows(rows)
            contents["jmespath-1.1.0.dist-info/RECORD"] = record.getvalue().encode()
            with zipfile.ZipFile(wheel, "w") as archive:
                for name, data in contents.items():
                    archive.writestr(name, data)
            packages, original_scripts = [], []
            for name in ("python-root-a", "python-root-b"):
                environment = root / name
                venv.EnvBuilder(with_pip=True).create(environment)
                source = root / (name + "-target")
                subprocess.run(
                    [
                        str(environment / "bin/python"),
                        "-m",
                        "pip",
                        "--isolated",
                        "install",
                        "--no-index",
                        "--no-deps",
                        "--no-compile",
                        "--target",
                        str(source),
                        str(wheel),
                    ],
                    check=True,
                    capture_output=True,
                )
                before = {p.relative_to(source).as_posix(): p.read_bytes() for p in source.rglob("*") if p.is_file()}
                original_scripts.append(before["bin/jp.py"])
                output = root / (name + ".zip")
                subprocess.run(
                    [
                        "python3",
                        str(ROOT / "scripts/package-python.py"),
                        str(source),
                        str(output),
                        "--canonicalize-rotation-script",
                    ],
                    check=True,
                )
                packages.append(output.read_bytes())
                self.assertEqual(
                    before, {p.relative_to(source).as_posix(): p.read_bytes() for p in source.rglob("*") if p.is_file()}
                )
                with zipfile.ZipFile(output) as archive:
                    script = archive.read("bin/jp.py")
                    self.assertEqual(script, b"#!/usr/bin/env python3\nprint('fixture')\n")
                    record_name = "jmespath-1.1.0.dist-info/RECORD"
                    rows = list(csv.reader(io.StringIO(archive.read(record_name).decode())))
                    row = next(row for row in rows if row[0] == "../../bin/jp.py")
                    self.assertEqual(row[1:], [self.digest(script), str(len(script))])
                    for member in archive.namelist():
                        if member not in {"bin/jp.py", record_name}:
                            self.assertEqual(archive.read(member), before[member])
            self.assertNotEqual(original_scripts[0], original_scripts[1])
            self.assertEqual(packages[0], packages[1])

    def test_rotation_canonicalization_rejects_bad_integrity_or_launcher(self):
        for case in ("missing", "hash", "size", "ambiguous", "mapping", "launcher"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "source"
                (source / "bin").mkdir(parents=True)
                script = b"#!/owned/python3\nprint('unchanged')\n"
                if case == "launcher":
                    script = b"#!/bin/sh\nexec python3 script\n"
                (source / "bin/jp.py").write_bytes(script)
                metadata = source / "jmespath-1.1.0.dist-info"
                metadata.mkdir()
                row = ["../../bin/jp.py", self.digest(script), str(len(script))]
                if case == "hash":
                    row[1] = "sha256=incorrect"
                if case == "size":
                    row[2] = "0"
                if case == "mapping":
                    row[0] = "bin/jp.py"
                value = io.StringIO(newline="")
                csv.writer(value).writerow(row)
                if case != "missing":
                    (metadata / "RECORD").write_text(value.getvalue())
                if case == "ambiguous":
                    other = source / "foreign-1.0.dist-info"
                    other.mkdir()
                    (other / "RECORD").write_text(value.getvalue())
                output = root / "package.zip"
                output.write_bytes(b"previous")
                result = subprocess.run(
                    [
                        "python3",
                        str(ROOT / "scripts/package-python.py"),
                        str(source),
                        str(output),
                        "--canonicalize-rotation-script",
                    ],
                    capture_output=True,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(output.read_bytes(), b"previous")
                self.assertEqual((source / "bin/jp.py").read_bytes(), script)
                self.assertEqual(list(root.glob(".*.tmp")), [])

    def test_zip_is_fresh_and_normalizes_timestamps(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source"
            source.mkdir()
            (source / "rotate.py").write_text("pass\n")
            output = root / "package.zip"
            with zipfile.ZipFile(output, "w") as archive:
                archive.writestr("stale.py", "stale")
            subprocess.run(["python3", str(ROOT / "scripts/package-python.py"), str(source), str(output)], check=True)
            first = output.read_bytes()
            os.utime(source / "rotate.py", (100000, 100000))
            subprocess.run(["python3", str(ROOT / "scripts/package-python.py"), str(source), str(output)], check=True)
            self.assertEqual(first, output.read_bytes())
            with zipfile.ZipFile(output) as archive:
                self.assertEqual(archive.namelist(), ["rotate.py"])

    def test_migration_placeholder_package_is_fresh_and_deterministic(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "migration-runner-placeholder.zip"
            with zipfile.ZipFile(output, "w") as archive:
                archive.writestr("stale.mjs", "stale")
            subprocess.run(
                ["python3", str(ROOT / "scripts/package-python.py"), str(ROOT / "migration-runner"), str(output)],
                check=True,
            )
            first = output.read_bytes()
            subprocess.run(
                ["python3", str(ROOT / "scripts/package-python.py"), str(ROOT / "migration-runner"), str(output)],
                check=True,
            )
            self.assertEqual(first, output.read_bytes())
            with zipfile.ZipFile(output) as archive:
                self.assertEqual(archive.namelist(), ["global-bundle.pem", "run.mjs"])
                self.assertIn(b"export const handler", archive.read("run.mjs"))
                self.assertTrue(archive.read("global-bundle.pem").startswith(b"-----BEGIN CERTIFICATE-----"))

    def test_packaging_failure_preserves_the_previous_archive(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source"
            source.mkdir()
            blocked = source / "blocked.py"
            blocked.write_text("blocked\n")
            output = root / "package.zip"
            output.write_bytes(b"previous")
            blocked.chmod(0)
            try:
                result = subprocess.run(
                    ["python3", str(ROOT / "scripts/package-python.py"), str(source), str(output)],
                    capture_output=True,
                )
            finally:
                blocked.chmod(0o644)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(output.read_bytes(), b"previous")

    def test_missing_empty_or_symlink_sources_preserve_previous_archive(self):
        for case in ("missing", "empty", "symlink"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "source"
                output = root / "package.zip"
                output.write_bytes(b"previous")
                if case != "missing":
                    source.mkdir()
                if case == "symlink":
                    outside = root / "outside.txt"
                    outside.write_text("must not package")
                    (source / "escape.txt").symlink_to(outside)
                result = subprocess.run(
                    ["python3", str(ROOT / "scripts/package-python.py"), str(source), str(output)],
                    capture_output=True,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(output.read_bytes(), b"previous")
                self.assertEqual(list(root.glob(".*.tmp")), [])

    def test_dependency_install_failure_cannot_report_a_successful_build(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            function = root / "rotation-function"
            function.mkdir()
            shutil.copyfile(ROOT / "rotation-function/build.sh", function / "build.sh")
            binary = root / "python3"
            binary.write_text("#!/bin/sh\nexit 23\n")
            binary.chmod(0o755)
            result = subprocess.run(
                ["bash", str(function / "build.sh")],
                env={**os.environ, "PATH": str(root) + os.pathsep + os.environ["PATH"]},
                capture_output=True,
            )
            self.assertEqual(result.returncode, 23)
            self.assertFalse((root / "rotation-function.zip").exists())

    def test_rotation_build_explicitly_opts_into_normalization(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            function = root / "rotation-function"
            function.mkdir()
            shutil.copyfile(ROOT / "rotation-function/build.sh", function / "build.sh")
            for name in ("rotate.py", "global-bundle.pem"):
                (function / name).write_text("fixture\n")
            binary = root / "python3"
            binary.write_text('#!/bin/sh\nif [ "$1" = "-m" ]; then exit 0; fi\nprintf "%s\\n" "$@" > "$PACKAGE_CALL"\n')
            binary.chmod(0o755)
            calls = root / "package-call"
            subprocess.run(
                ["bash", str(function / "build.sh")],
                env={**os.environ, "PATH": str(root) + os.pathsep + os.environ["PATH"], "PACKAGE_CALL": str(calls)},
                check=True,
                capture_output=True,
            )
            arguments = calls.read_text().splitlines()
            self.assertEqual(arguments[-1], "--canonicalize-rotation-script")
            self.assertTrue(arguments[0].endswith("/scripts/package-python.py"))
