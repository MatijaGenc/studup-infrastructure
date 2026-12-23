import importlib.util
from pathlib import Path
import ssl
import sys
import types
import unittest
from unittest.mock import MagicMock, patch


class RotationValidation(unittest.TestCase):
    def setUp(self):
        self.client = MagicMock()
        boto = types.ModuleType("boto3")
        boto.client = MagicMock(return_value=self.client)
        pg = types.ModuleType("pg8000")
        pg.connect = MagicMock()
        pg.DatabaseError = type("DatabaseError", (Exception,), {})
        native = types.ModuleType("pg8000.native")
        native.literal = MagicMock()
        native.identifier = MagicMock()
        spec = importlib.util.spec_from_file_location("rotation_under_test", Path(__file__).parents[1] / "rotate.py")
        with patch.dict(sys.modules, {"boto3": boto, "pg8000": pg, "pg8000.native": native}):
            self.module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(self.module)
        self.event = {"SecretId": "synthetic-secret", "ClientRequestToken": "token", "Step": "testSecret"}

    def test_disabled_rotation_rejects_without_database_access(self):
        self.client.describe_secret.return_value = {"RotationEnabled": False}
        with self.assertRaises(ValueError):
            self.module.lambda_handler(self.event, None)
        self.client.get_secret_value.assert_not_called()

    def test_unknown_token_rejects_without_reading_secret(self):
        self.client.describe_secret.return_value = {"RotationEnabled": True, "VersionIdsToStages": {}}
        with self.assertRaises(ValueError):
            self.module.lambda_handler(self.event, None)
        self.client.get_secret_value.assert_not_called()

    def test_current_token_is_idempotent(self):
        self.client.describe_secret.return_value = {"RotationEnabled": True, "VersionIdsToStages": {"token": ["AWSCURRENT"]}}
        self.module.lambda_handler(self.event, None)
        self.client.get_secret_value.assert_not_called()

    def test_generated_password_has_required_character_classes(self):
        password = self.module.generate_password()
        self.assertEqual(len(password), 32)
        self.assertTrue(any(c.islower() for c in password))
        self.assertTrue(any(c.isupper() for c in password))
        self.assertTrue(any(c.isdigit() for c in password))

    def test_ssl_context_requires_certificate_and_hostname_verification(self):
        context = self.module.build_ssl_context()
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(context.check_hostname)

    def test_ssl_context_uses_bundled_rds_ca(self):
        bundle = Path(self.module.__file__).with_name("global-bundle.pem")
        self.assertEqual(self.module.CA_BUNDLE, bundle)
        with patch("ssl.create_default_context") as create_default_context:
            context = self.module.build_ssl_context()
        create_default_context.assert_called_once_with(cafile=str(bundle))
        self.assertIs(context, create_default_context.return_value)

    def test_get_connection_passes_ssl_context_to_pg8000(self):
        sentinel = self.module.build_ssl_context()
        with patch.object(self.module, "build_ssl_context", return_value=sentinel):
            self.module.get_connection("not-a-real-password")
        self.module.pg8000.connect.assert_called_once_with(
            host=self.module.DB_HOST,
            port=self.module.DB_PORT,
            user=self.module.DB_USER,
            password="not-a-real-password",
            database=self.module.DB_NAME,
            ssl_context=sentinel,
        )

    def test_missing_ca_bundle_raises_clear_error(self):
        missing = Path(self.module.__file__).with_name("missing-global-bundle.pem")
        with patch.object(self.module, "CA_BUNDLE", missing):
            with self.assertRaises(FileNotFoundError) as caught:
                self.module.build_ssl_context()
        self.assertIn("RDS CA bundle not found", str(caught.exception))
        self.assertIn(str(missing), str(caught.exception))

    def pending_metadata(self):
        self.client.describe_secret.return_value = {
            "RotationEnabled": True,
            "VersionIdsToStages": {"token": ["AWSPENDING"], "old-version": ["AWSCURRENT"]},
        }

    def set_passwords(self):
        self.pending_metadata()
        self.client.get_secret_value.side_effect = lambda **kwargs: {
            "SecretString": "synthetic-old" if kwargs["VersionStage"] == "AWSCURRENT" else "synthetic-pending"
        }

    def invalid_password(self):
        return self.module.pg8000.DatabaseError({"C": "28P01", "M": "synthetic authentication failure"})

    def test_non_pending_token_rejects_every_step_before_secret_or_database_access(self):
        for step in ("createSecret", "setSecret", "testSecret", "finishSecret"):
            with self.subTest(step=step):
                self.client.describe_secret.return_value = {
                    "RotationEnabled": True,
                    "VersionIdsToStages": {"token": ["AWSPREVIOUS"]},
                }
                self.event["Step"] = step
                with self.assertRaisesRegex(ValueError, "AWSPENDING"):
                    self.module.lambda_handler(self.event, None)
        self.client.get_secret_value.assert_not_called()
        self.client.update_secret_version_stage.assert_not_called()
        self.module.pg8000.connect.assert_not_called()

    def test_current_membership_short_circuits_every_step_with_multiple_labels(self):
        self.client.describe_secret.return_value = {
            "RotationEnabled": True,
            "VersionIdsToStages": {"token": ["AWSPENDING", "AWSCURRENT", "custom-label"]},
        }
        for step in ("createSecret", "setSecret", "testSecret", "finishSecret"):
            self.event["Step"] = step
            self.module.lambda_handler(self.event, None)
        self.client.get_secret_value.assert_not_called()
        self.client.update_secret_version_stage.assert_not_called()
        self.module.pg8000.connect.assert_not_called()

    def test_invalid_step_rejected(self):
        self.pending_metadata()
        self.event["Step"] = "invalid"
        with self.assertRaisesRegex(ValueError, "Invalid step"):
            self.module.lambda_handler(self.event, None)

    def test_create_secret_existing_pending_is_unchanged(self):
        self.pending_metadata()
        self.event["Step"] = "createSecret"
        self.module.lambda_handler(self.event, None)
        self.client.get_secret_value.assert_called_once_with(
            SecretId="synthetic-secret", VersionId="token", VersionStage="AWSPENDING"
        )
        self.client.put_secret_value.assert_not_called()

    def test_create_secret_stores_generated_password_once_with_pending_stage(self):
        self.pending_metadata()
        missing = type("ResourceNotFoundException", (Exception,), {})
        self.client.exceptions.ResourceNotFoundException = missing
        self.client.get_secret_value.side_effect = missing()
        self.event["Step"] = "createSecret"
        with patch.object(self.module, "generate_password", return_value="synthetic-generated"):
            self.module.lambda_handler(self.event, None)
        self.client.put_secret_value.assert_called_once_with(
            SecretId="synthetic-secret",
            ClientRequestToken="token",
            VersionStages=["AWSPENDING"],
            SecretString="synthetic-generated",
        )

    def test_create_secret_does_not_replace_pending_after_unexpected_read_failure(self):
        self.pending_metadata()
        self.client.exceptions.ResourceNotFoundException = type("ResourceNotFoundException", (Exception,), {})
        self.client.get_secret_value.side_effect = TimeoutError("synthetic timeout")
        self.event["Step"] = "createSecret"
        with self.assertRaises(TimeoutError):
            self.module.lambda_handler(self.event, None)
        self.client.put_secret_value.assert_not_called()

    def test_set_secret_retry_after_commit_uses_pending_without_second_alter(self):
        self.set_passwords()
        self.event["Step"] = "setSecret"
        database = {"password": "synthetic-old"}
        connections = []
        attempts = []

        def connect(password):
            attempts.append(password)
            if password != database["password"]:
                raise self.invalid_password()
            conn = MagicMock()
            conn.commit.side_effect = lambda: database.update(password="synthetic-pending")
            connections.append(conn)
            return conn

        self.module.literal.return_value = "'synthetic-pending'"
        with (
            patch.object(self.module, "get_connection", side_effect=connect),
            patch.object(self.module, "identifier", return_value='"postgres"', create=True),
            self.assertLogs(level="INFO") as logs,
        ):
            self.module.lambda_handler(self.event, None)
            # Secrets Manager still exposes the old current password after the DB commit.
            self.assertEqual(self.module._get_current_password("synthetic-secret"), "synthetic-old")
            self.module.lambda_handler(self.event, None)
        self.assertEqual(database["password"], "synthetic-pending")
        self.assertEqual(attempts, ["synthetic-pending", "synthetic-old", "synthetic-pending"])
        self.assertEqual(len(connections), 2)
        connections[0].cursor.return_value.__enter__.return_value.execute.assert_called_once_with(
            "ALTER USER \"postgres\" WITH PASSWORD 'synthetic-pending'"
        )
        connections[0].commit.assert_called_once_with()
        connections[1].cursor.assert_not_called()
        connections[1].commit.assert_not_called()
        for conn in connections:
            conn.close.assert_called_once_with()
        for password in ("synthetic-old", "synthetic-pending"):
            self.assertNotIn(password, " ".join(logs.output))

    def test_set_secret_uses_identifier_and_password_quoting(self):
        self.set_passwords()
        self.module.DB_USER = 'user"; SELECT 1; --'
        self.client.get_secret_value.side_effect = lambda **kwargs: {
            "SecretString": "synthetic-old" if kwargs["VersionStage"] == "AWSCURRENT" else "pass'word"
        }
        self.module.identifier.return_value = '"user""; SELECT 1; --"'
        self.module.literal.return_value = "'pass''word'"
        conn = MagicMock()
        with patch.object(self.module, "get_connection", side_effect=[self.invalid_password(), conn]):
            self.module._set_secret("synthetic-secret", "token")
        self.module.identifier.assert_called_once_with('user"; SELECT 1; --')
        self.module.literal.assert_called_once_with("pass'word")
        conn.cursor.return_value.__enter__.return_value.execute.assert_called_once_with(
            "ALTER USER \"user\"\"; SELECT 1; --\" WITH PASSWORD 'pass''word'"
        )
        conn.close.assert_called_once_with()

    def test_set_secret_preserves_non_authentication_pending_errors_without_fallback(self):
        failures = [
            ssl.SSLCertVerificationError("synthetic TLS failure"),
            TimeoutError("synthetic timeout"),
            self.module.pg8000.DatabaseError({"C": "28000"}),
            self.module.pg8000.DatabaseError({"C": "08006"}),
            self.module.pg8000.DatabaseError("unstructured error"),
            self.module.pg8000.DatabaseError(),
            RuntimeError("unknown failure"),
        ]
        for failure in failures:
            with self.subTest(failure=repr(failure)):
                self.set_passwords()
                self.client.get_secret_value.reset_mock()
                with patch.object(self.module, "get_connection", side_effect=failure) as connect:
                    with self.assertRaises(type(failure)) as caught:
                        self.module._set_secret("synthetic-secret", "token")
                self.assertIs(caught.exception, failure)
                connect.assert_called_once_with("synthetic-pending")
                self.client.get_secret_value.assert_called_once_with(
                    SecretId="synthetic-secret", VersionId="token", VersionStage="AWSPENDING"
                )

    def test_set_secret_current_authentication_failure_is_propagated(self):
        self.set_passwords()
        failure = self.invalid_password()
        with patch.object(self.module, "get_connection", side_effect=[self.invalid_password(), failure]) as connect:
            with self.assertRaises(self.module.pg8000.DatabaseError) as caught:
                self.module._set_secret("synthetic-secret", "token")
        self.assertIs(caught.exception, failure)
        self.assertEqual(connect.call_count, 2)

    def test_set_secret_closes_current_connection_on_cursor_execute_and_commit_failures(self):
        for location in ("cursor", "execute", "commit"):
            with self.subTest(location=location):
                self.set_passwords()
                conn = MagicMock()
                target = {
                    "cursor": conn.cursor,
                    "execute": conn.cursor.return_value.__enter__.return_value.execute,
                    "commit": conn.commit,
                }[location]
                failure = RuntimeError("synthetic operation failure")
                target.side_effect = failure
                with patch.object(self.module, "get_connection", side_effect=[self.invalid_password(), conn]):
                    with self.assertRaises(RuntimeError) as caught:
                        self.module._set_secret("synthetic-secret", "token")
                self.assertIs(caught.exception, failure)
                conn.close.assert_called_once_with()
                if location != "commit":
                    conn.commit.assert_not_called()

    def test_pending_probe_close_failure_does_not_trigger_current_fallback(self):
        self.set_passwords()
        conn = MagicMock()
        conn.close.side_effect = RuntimeError("synthetic close failure")
        with patch.object(self.module, "get_connection", return_value=conn) as connect:
            with self.assertRaises(RuntimeError):
                self.module._set_secret("synthetic-secret", "token")
        connect.assert_called_once_with("synthetic-pending")
        conn.close.assert_called_once_with()

    def test_test_secret_verifies_pending_and_closes_connection(self):
        self.set_passwords()
        conn = MagicMock()
        with patch.object(self.module, "get_connection", return_value=conn) as connect:
            self.module.lambda_handler(self.event, None)
        connect.assert_called_once_with("synthetic-pending")
        conn.close.assert_called_once_with()
        conn.cursor.assert_not_called()

    def test_test_secret_preserves_authentication_and_transport_errors(self):
        self.set_passwords()
        for failure in (self.invalid_password(), TimeoutError("synthetic timeout")):
            with self.subTest(failure=repr(failure)):
                with patch.object(self.module, "get_connection", side_effect=failure):
                    with self.assertRaises(type(failure)) as caught:
                        self.module.lambda_handler(self.event, None)
                self.assertIs(caught.exception, failure)

    def test_finish_secret_promotes_pending_and_removes_current_label_from_old_version(self):
        self.pending_metadata()
        self.event["Step"] = "finishSecret"
        self.module.lambda_handler(self.event, None)
        self.client.update_secret_version_stage.assert_called_once_with(
            SecretId="synthetic-secret", VersionStage="AWSCURRENT", MoveToVersionId="token", RemoveFromVersionId="old-version"
        )
        self.client.get_secret_value.assert_not_called()
        self.module.pg8000.connect.assert_not_called()

    def test_finish_secret_concurrent_promotion_is_idempotent(self):
        self.pending_metadata()
        pending = self.client.describe_secret.return_value
        current = {"RotationEnabled": True, "VersionIdsToStages": {"token": ["AWSCURRENT", "AWSPENDING"]}}
        self.client.describe_secret.side_effect = [pending, current]
        self.event["Step"] = "finishSecret"
        self.module.lambda_handler(self.event, None)
        self.client.update_secret_version_stage.assert_not_called()

    def test_finish_secret_stage_update_failure_propagates(self):
        self.pending_metadata()
        self.event["Step"] = "finishSecret"
        failure = RuntimeError("synthetic stage update failure")
        self.client.update_secret_version_stage.side_effect = failure
        with self.assertRaises(RuntimeError) as caught:
            self.module.lambda_handler(self.event, None)
        self.assertIs(caught.exception, failure)
