import logging
import os
import secrets
import ssl
import string
from pathlib import Path

import boto3
import pg8000
from pg8000.native import identifier, literal

logger = logging.getLogger()
logger.setLevel(logging.INFO)

secrets_client = boto3.client("secretsmanager")

DB_HOST = os.environ.get("DB_HOST", "dev.cwkb6xgemtnz.eu-south-1.rds.amazonaws.com")
DB_PORT = int(os.environ.get("DB_PORT", "5432"))
DB_USER = os.environ.get("DB_USER", "postgres")
DB_NAME = os.environ.get("DB_NAME", "postgres")

CA_BUNDLE = Path(__file__).with_name("global-bundle.pem")


def generate_password(length=32):
    alphabet = string.ascii_letters + string.digits
    while True:
        password = "".join(secrets.choice(alphabet) for _ in range(length))
        if any(c.islower() for c in password) and any(c.isupper() for c in password) and any(c.isdigit() for c in password):
            return password


def build_ssl_context():
    if not CA_BUNDLE.is_file():
        raise FileNotFoundError(f"RDS CA bundle not found at {CA_BUNDLE}; refusing to connect without certificate verification")

    context = ssl.create_default_context(cafile=str(CA_BUNDLE))
    context.check_hostname = True
    context.verify_mode = ssl.CERT_REQUIRED
    return context


def get_connection(password):
    return pg8000.connect(
        host=DB_HOST,
        port=DB_PORT,
        user=DB_USER,
        password=password,
        database=DB_NAME,
        ssl_context=build_ssl_context(),
    )


def lambda_handler(event, context):
    arn = event["SecretId"]
    token = event["ClientRequestToken"]
    step = event["Step"]

    metadata = secrets_client.describe_secret(SecretId=arn)
    if not metadata["RotationEnabled"]:
        raise ValueError(f"Secret {arn} is not enabled for rotation")

    version_ids = list(metadata["VersionIdsToStages"].keys())
    if token not in version_ids:
        raise ValueError(f"Rotation token {token} not found in secret {arn}")

    stages = metadata["VersionIdsToStages"][token]
    if "AWSCURRENT" in stages:
        logger.info("Secret %s is already set to AWSCURRENT", arn)
        return
    if "AWSPENDING" not in stages:
        raise ValueError(f"Rotation token {token} is not set to AWSPENDING for secret {arn}")

    if step == "createSecret":
        _create_secret(arn, token)
    elif step == "setSecret":
        _set_secret(arn, token)
    elif step == "testSecret":
        _test_secret(arn, token)
    elif step == "finishSecret":
        _finish_secret(arn, token)
    else:
        raise ValueError(f"Invalid step {step}")


def _get_current_password(arn):
    response = secrets_client.get_secret_value(SecretId=arn, VersionStage="AWSCURRENT")
    return response["SecretString"]


def _create_secret(arn, token):
    try:
        secrets_client.get_secret_value(SecretId=arn, VersionId=token, VersionStage="AWSPENDING")
        logger.info("createSecret: AWSPENDING version %s already exists", token)
        return
    except secrets_client.exceptions.ResourceNotFoundException:
        pass

    new_password = generate_password()

    secrets_client.put_secret_value(
        SecretId=arn,
        ClientRequestToken=token,
        VersionStages=["AWSPENDING"],
        SecretString=new_password,
    )
    logger.info("createSecret: AWSPENDING version %s created", token)


def _set_secret(arn, token):
    pending = secrets_client.get_secret_value(SecretId=arn, VersionId=token, VersionStage="AWSPENDING")["SecretString"]

    # A previous invocation may have committed the new password before retrying.
    try:
        conn = get_connection(pending)
    except pg8000.DatabaseError as error:
        # Only a PostgreSQL invalid-password response permits the old-password fallback.
        # TLS, network, authorization and unrecognized failures must propagate.
        if not error.args or not isinstance(error.args[0], dict) or error.args[0].get("C") != "28P01":
            raise
    else:
        conn.close()
        logger.info("setSecret: AWSPENDING password is already set for user %s", DB_USER)
        return

    current = _get_current_password(arn)
    conn = get_connection(current)
    try:
        with conn.cursor() as cur:
            cur.execute("ALTER USER " + identifier(DB_USER) + " WITH PASSWORD " + literal(pending))
        conn.commit()
    finally:
        conn.close()
    logger.info("setSecret: password updated for user %s", DB_USER)


def _test_secret(arn, token):
    pending = secrets_client.get_secret_value(SecretId=arn, VersionId=token, VersionStage="AWSPENDING")["SecretString"]

    conn = get_connection(pending)
    conn.close()
    logger.info("testSecret: connection verified with new password")


def _finish_secret(arn, token):
    metadata = secrets_client.describe_secret(SecretId=arn)
    current_version = None
    for version, stages in metadata["VersionIdsToStages"].items():
        if "AWSCURRENT" in stages:
            if version == token:
                return
            current_version = version
            break

    secrets_client.update_secret_version_stage(
        SecretId=arn,
        VersionStage="AWSCURRENT",
        MoveToVersionId=token,
        RemoveFromVersionId=current_version,
    )
    logger.info("finishSecret: AWSCURRENT moved to version %s", token)
