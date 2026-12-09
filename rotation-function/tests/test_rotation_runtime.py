import os
import importlib.util
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).parents[2]
CHECKER = ROOT / "scripts" / "check-rotation-runtime.py"


class RotationRuntimePackageValidation(unittest.TestCase):
    def run_checker(self, archive: Path, timeout: float = 60) -> subprocess.CompletedProcess[str]:
        environment = os.environ.copy()
        environment.pop("ROTATION_RUNTIME_PYTHON", None)
        return subprocess.run(
            [sys.executable, str(CHECKER), str(archive)],
            capture_output=True,
            text=True,
            env=environment,
            timeout=timeout,
        )

    def output(self, result: subprocess.CompletedProcess[str]) -> str:
        return (result.stdout + result.stderr).lower()

    def test_missing_archive_fails_closed(self):
        with tempfile.TemporaryDirectory() as temporary:
            result = self.run_checker(Path(temporary) / "missing.zip")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not exist", self.output(result))

    def test_malformed_archive_fails_closed(self):
        with tempfile.TemporaryDirectory() as temporary:
            archive = Path(temporary) / "malformed.zip"
            archive.write_bytes(b"not a zip archive")
            result = self.run_checker(archive)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not a readable zip", self.output(result))

    def test_empty_archive_fails_closed(self):
        with tempfile.TemporaryDirectory() as temporary:
            archive = Path(temporary) / "empty.zip"
            with zipfile.ZipFile(archive, "w"):
                pass
            result = self.run_checker(archive)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("contains no files", self.output(result))

    def test_unsafe_member_names_are_rejected_before_extraction(self):
        cases = {
            "traversal": "../escape.py",
            "absolute": "/tmp/escape.py",
            "windows_absolute": "C:/escape.py",
            "backslash": "..\\escape.py",
        }
        for name, member in cases.items():
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temporary:
                archive = Path(temporary) / "unsafe.zip"
                with zipfile.ZipFile(archive, "w") as package:
                    package.writestr(member, "escape")
                result = self.run_checker(archive)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("unsafe", self.output(result))

    def test_duplicate_members_are_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            archive = Path(temporary) / "duplicate.zip"
            with zipfile.ZipFile(archive, "w") as package:
                package.writestr("rotate.py", "first")
                package.writestr("rotate.py", "second")
            result = self.run_checker(archive)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("duplicate archive member", self.output(result))

    def test_symlink_members_are_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            archive = Path(temporary) / "symlink.zip"
            member = zipfile.ZipInfo("linked.py")
            member.external_attr = (stat.S_IFLNK | 0o777) << 16
            with zipfile.ZipFile(archive, "w") as package:
                package.writestr(member, "/tmp/outside.py")
            result = self.run_checker(archive)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("symlink", self.output(result))

    def test_missing_bundled_dependency_fails_closed(self):
        with tempfile.TemporaryDirectory() as temporary:
            archive = Path(temporary) / "missing-dependency.zip"
            with zipfile.ZipFile(archive, "w") as package:
                package.write(ROOT / "rotation-function" / "rotate.py", "rotate.py")
                package.write(ROOT / "rotation-function" / "global-bundle.pem", "global-bundle.pem")
            result = self.run_checker(archive)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("boto3", self.output(result))

    def test_missing_handler_or_ca_fails_before_dependency_import(self):
        for missing in ("rotate.py", "global-bundle.pem"):
            with self.subTest(missing=missing), tempfile.TemporaryDirectory() as temporary:
                archive = Path(temporary) / "missing.zip"
                with zipfile.ZipFile(archive, "w") as package:
                    for name in ("rotate.py", "global-bundle.pem"):
                        if name != missing:
                            package.writestr(name, "placeholder")
                result = self.run_checker(archive)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"required package file is missing: {missing}", self.output(result))

    def test_stalled_import_times_out_and_removes_staging(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / "stalled.zip"
            with zipfile.ZipFile(archive, "w") as package:
                package.writestr("rotate.py", "placeholder")
                package.writestr("global-bundle.pem", "placeholder")
                package.writestr("boto3/__init__.py", "import time; time.sleep(20)")
            environment = os.environ.copy()
            environment.pop("ROTATION_RUNTIME_PYTHON", None)
            environment["TMPDIR"] = str(root)
            result = subprocess.run(
                [sys.executable, str(CHECKER), str(archive), "--timeout", "0.1"],
                env=environment,
                capture_output=True,
                text=True,
                timeout=5,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("exceeded", self.output(result))
            self.assertEqual(list(root.glob("studup-rotation-runtime-*")), [])

    def test_child_environment_does_not_inherit_credentials_or_python_paths(self):
        spec = importlib.util.spec_from_file_location("rotation_package_checker", CHECKER)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        environment = module.synthetic_environment(Path("/tmp/synthetic-staging"))
        for key in ("AWS_SESSION_TOKEN", "AWS_PROFILE", "AWS_WEB_IDENTITY_TOKEN_FILE", "PYTHONPATH", "HOME"):
            self.assertNotIn(key, environment)
        self.assertEqual(environment["AWS_EC2_METADATA_DISABLED"], "true")
        self.assertEqual(environment["AWS_ACCESS_KEY_ID"], "synthetic-rotation-runtime")

    def test_interpreter_that_exits_without_running_validation_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / "unvalidated.zip"
            with zipfile.ZipFile(archive, "w") as package:
                package.writestr("rotate.py", "placeholder")
                package.writestr("global-bundle.pem", "placeholder")
            interpreter = root / "misconfigured-python"
            interpreter.write_text("#!/bin/sh\nexit 0\n")
            interpreter.chmod(0o755)
            result = subprocess.run(
                [sys.executable, str(CHECKER), str(archive)],
                env={**os.environ, "ROTATION_RUNTIME_PYTHON": str(interpreter)},
                capture_output=True,
                text=True,
                timeout=5,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("did not confirm completion", self.output(result))


if __name__ == "__main__":
    unittest.main()
