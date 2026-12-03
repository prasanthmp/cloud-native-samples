import base64
import binascii
import hashlib
import hmac
import io
import json
import logging

import oci
from fdk import response


ENABLE_INFO_LOGS = False  # Set to True, then rebuild and redeploy, for stage logs.
logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)


def log_info(message, *args):
    """Log stage information only; never include payload or credential values."""
    if ENABLE_INFO_LOGS:
        logger.info(message, *args)

# Reuse SDK connections only. Secret values remain local to each invocation.
_secrets_client = None

DENIED = {
    "active": False,
    "wwwAuthenticate": 'Basic realm="api", charset="UTF-8"',
}


def reply(ctx, body, status=200):
    """Build an API Gateway authorizer response."""
    log_info("Authorization response prepared")
    log_info("Authorization completed")
    return response.Response(
        ctx,
        status_code=status,
        response_data=json.dumps(body),
        headers={"Content-Type": "application/json"},
    )


def get_secrets_client():
    """Use the function's resource principal to access OCI Secrets."""
    global _secrets_client

    log_info("Preparing OCI Secrets client")
    if _secrets_client is None:
        signer = oci.auth.signers.get_resource_principals_signer()
        _secrets_client = oci.secrets.SecretsClient(
            config={},
            signer=signer,
            timeout=(3, 5),  # Connect and read timeouts in seconds.
            retry_strategy=oci.retry.NoneRetryStrategy(),
        )

    log_info("OCI Secrets client ready")
    return _secrets_client


def read_credentials(secret_ocid):
    """Retrieve CURRENT secret and validate its JSON credential fields."""
    log_info("Retrieving Vault secret")
    bundle = get_secrets_client().get_secret_bundle(
        secret_id=secret_ocid,
        stage="CURRENT",
    ).data

    log_info("Vault secret retrieved")
    content = bundle.secret_bundle_content
    if content.content_type != "BASE64":
        raise ValueError("Unsupported secret content type")

    # Decode the SDK response; do not strip whitespace from credentials.
    secret_text = base64.b64decode(
        content.content, validate=True
    ).decode("utf-8")

    credentials = json.loads(secret_text)
    if not isinstance(credentials, dict):
        raise ValueError("Secret must contain a JSON object")

    username = credentials.get("username")
    password = credentials.get("password")

    if (
        not isinstance(username, str)
        or not isinstance(password, str)
        or not username
        or not password
        or ":" in username
    ):
        raise ValueError("Secret contains invalid credential fields")

    log_info("Vault credential fields validated")
    return username, password


def credentials_match(supplied, expected):
    """Compare fixed-length digests using a constant-time comparison."""
    return hmac.compare_digest(
        hashlib.sha256(supplied.encode("utf-8")).digest(),
        hashlib.sha256(expected.encode("utf-8")).digest(),
    )


def handler(ctx, data: io.BytesIO = None):
    log_info("Authorization started")
    # Validate input before making a Secrets API request.
    try:
        raw = data.getvalue() if data is not None else b""
        if not raw or len(raw) > 16384:
            log_info("Authorization denied: request is empty or exceeds the size limit.")
            return reply(ctx, DENIED)

        payload = json.loads(raw)
        log_info("Request parsed")
        header = payload["data"]["authorization"]

        # Reject missing/non-string values and duplicate header arrays.
        if not isinstance(header, str) or len(header) > 8192:
            log_info("Authorization denied: authorization header is invalid.")
            return reply(ctx, DENIED)

        scheme, encoded = header.split()
        if scheme.lower() != "basic":
            log_info("Authorization denied: Basic authentication is required.")
            return reply(ctx, DENIED)

        decoded = base64.b64decode(
            encoded, validate=True
        ).decode("utf-8")

        # Passwords may contain colons, so split only once.
        username, password = decoded.split(":", 1)
        if not username or not password:
            log_info("Authorization denied: credentials are missing.")
            return reply(ctx, DENIED)

    except (ValueError, KeyError, TypeError, binascii.Error):
        log_info("Authorization denied: request or authorization header is malformed.")
        return reply(ctx, DENIED)

    log_info("Authorization header processed")
    try:
        log_info("Reading authorizer configuration")
        secret_ocid = ctx.Config().get("BASIC_AUTH_SECRET_OCID")
        if not secret_ocid:
            logger.error("BASIC_AUTH_SECRET_OCID configuration missing")
            return reply(ctx, {"error": "Authentication unavailable"}, 500)

        log_info("Authorizer configuration loaded")
        # One secret retrieval per validly formatted invocation; no cache.
        expected_user, expected_password = read_credentials(secret_ocid)

        # Evaluate both comparisons, regardless of whether the username matches.
        log_info("Comparing credentials")
        user_ok = credentials_match(username, expected_user)
        password_ok = credentials_match(password, expected_password)

        if user_ok and password_ok:
            log_info("Authorization succeeded: credentials matched.")
            return reply(ctx, {
                "active": True,
                "context": {"username": username},
            })

        log_info("Authorization denied: supplied credentials did not match.")
        return reply(ctx, DENIED)

    except oci.exceptions.ServiceError as exc:
        # Log service diagnostics only, never secret contents, auth headers,
        # SDK exception messages, or request/response bodies.
        logger.error(
            "Credential retrieval failed; exception_type=ServiceError "
            "status=%s code=%s opc_request_id=%s",
            exc.status,
            exc.code,
            exc.request_id,
        )
        return reply(ctx, {"error": "Authentication unavailable"}, 500)

    except Exception as exc:
        # Fail closed without logging credentials or secret contents.
        logger.error(
            "Credential retrieval or validation failed; exception_type=%s",
            type(exc).__name__,
        )
        return reply(ctx, {"error": "Authentication unavailable"}, 500)
