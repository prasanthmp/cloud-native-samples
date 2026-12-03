import base64
import binascii
import hashlib
import hmac
import io
import json
import logging
import re
import socket
import ssl
from contextlib import ExitStack

import oci
import oracledb
from fdk import response


logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)

# Reuse SDK connections only. Secret values remain local to each invocation.
_secrets_client = None

DENIED = {
    "active": False,
    "wwwAuthenticate": 'Basic realm="api", charset="UTF-8"',
}


def database_error_code(exc):
    """Extract a driver code without logging its potentially sensitive message."""
    detail = exc.args[0] if exc.args else None
    code = getattr(detail, "full_code", None)
    if isinstance(code, str) and re.fullmatch(r"(?:ORA|DPY|DPI)-[0-9]{4,5}", code):
        return code
    # Older driver versions may expose the code only at the start of message.
    message = getattr(detail, "message", None)
    if isinstance(message, str):
        match = re.match(r"(?:ORA|DPY|DPI)-[0-9]{4,5}\b", message)
        if match:
            return match.group()
    return "unknown"


def connection_failure_reason(exc):
    """Classify wrapped connection errors using fixed, non-sensitive labels."""
    seen = set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        if isinstance(exc, ssl.SSLCertVerificationError):
            return "tls_certificate_verification"
        if isinstance(exc, ssl.SSLError):
            return "tls_handshake"
        if isinstance(exc, socket.gaierror):
            return "dns_resolution"
        if isinstance(exc, TimeoutError):
            return "connection_timeout"
        if isinstance(exc, ConnectionRefusedError):
            return "connection_refused"
        if isinstance(exc, ConnectionResetError):
            return "connection_reset"
        exc = exc.__cause__ if exc.__cause__ is not None else exc.__context__
    return "unknown"


def connection_error_signals(exc):
    """Read flattened driver diagnostics; emit only allowlisted tokens."""
    signals = set()
    seen = set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        detail = exc.args[0] if exc.args else None
        message = getattr(detail, "message", None)
        if not isinstance(message, str):
            message = str(exc)
        # The driver may flatten the original exception into its message.
        signals.update(re.findall(r"\b(?:ORA-[0-9]{5}|DPY-[0-9]{4}|DPI-[0-9]{4})\b", message))
        for number in re.findall(r"\[Errno (-?[0-9]{1,3})\]", message):
            signals.add("errno_" + number)
        for token in (
            "CERTIFICATE_VERIFY_FAILED", "TLSV13_ALERT_CERTIFICATE_REQUIRED",
            "SSLV3_ALERT_HANDSHAKE_FAILURE", "TLSV1_ALERT_UNKNOWN_CA",
            "UNEXPECTED_EOF_WHILE_READING", "WRONG_VERSION_NUMBER",
        ):
            if token in message:
                signals.add(token)
        for text, label in (
            ("timed out", "timeout"),
            ("Connection refused", "connection_refused"),
            ("Connection reset", "connection_reset"),
            ("Name or service not known", "dns_resolution"),
            ("Temporary failure in name resolution", "dns_resolution"),
            ("Network is unreachable", "network_unreachable"),
            ("No route to host", "no_route_to_host"),
        ):
            if text in message:
                signals.add(label)
        exc = exc.__cause__ if exc.__cause__ is not None else exc.__context__
    return ",".join(sorted(signals)) or "unknown"


def reply(ctx, body, status=200):
    """Build an API Gateway authorizer response."""
    return response.Response(
        ctx,
        status_code=status,
        response_data=json.dumps(body),
        headers={"Content-Type": "application/json"},
    )


def get_secrets_client():
    """Use the function's resource principal to access OCI Secrets."""
    global _secrets_client

    if _secrets_client is None:
        signer = oci.auth.signers.get_resource_principals_signer()
        _secrets_client = oci.secrets.SecretsClient(
            config={},
            signer=signer,
            timeout=(3, 5),  # Connect and read timeouts in seconds.
            retry_strategy=oci.retry.NoneRetryStrategy(),
        )

    return _secrets_client


def read_secret_json(secret_ocid):
    """Retrieve a CURRENT JSON secret without logging its contents."""
    bundle = get_secrets_client().get_secret_bundle(
        secret_id=secret_ocid,
        stage="CURRENT",
    ).data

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
    return credentials


def read_credentials(secret_ocid):
    """Retrieve and validate the database login from the secret."""
    credentials = read_secret_json(secret_ocid)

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

    return username, password


# Fixed work factor also used for unknown users to avoid a cheap user-existence probe.
PASSWORD_ITERATIONS = 600_000


def check_database_credentials(config, username, password):
    """Look up one application user using a read-only database account."""
    secret_id = config.get("ORACLE_DB_SECRET_OCID")
    if not secret_id:
        raise ValueError("Missing ORACLE_DB_SECRET_OCID")
    dsn = config.get("ORACLE_DB_DSN")
    if not isinstance(dsn, str) or not dsn.strip():
        raise ValueError("Missing or invalid ORACLE_DB_DSN")
    db_user, db_password = read_credentials(secret_id)
    with ExitStack() as stack:
        # Parse first: values embedded in a DSN override create_pool keywords.
        # Passing only params below keeps DSN retries from exceeding the function limit.
        params = oracledb.PoolParams()
        params.parse_connect_string(dsn)
        params.set(
            min=1, max=1, increment=1,
            tcp_connect_timeout=3, retry_count=0, retry_delay=0,
            ssl_server_dn_match=True,
        )
        logger.info(
            "Database stage=pool_create; help=Opening the database pool. If this fails, "
            "check ORACLE_DB_DSN, the Vault database login, network access and TLS settings."
        )
        pool = oracledb.create_pool(
            user=db_user,
            password=db_password,
            params=params,
        )
        stack.callback(pool.close)
        logger.info(
            "Database stage=pool_acquire; help=Acquiring a database connection. "
            "If this fails, check database availability and connection limits."
        )
        connection = stack.enter_context(pool.acquire())
        connection.call_timeout = 5000
        logger.info(
            "Database stage=query; help=Looking up the API user in AUTH_USERS. "
            "If this fails, check the table or synonym and the runtime login's SELECT permission."
        )
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT password_salt, password_hash, enabled "
                "FROM auth_users WHERE username = :username",
                username=username,
            )
            row = cursor.fetchone()

    salt, expected_hash, enabled = row if row else (b"\0" * 16, b"\0" * 32, 0)
    if not isinstance(salt, bytes) or len(salt) != 16:
        raise ValueError("Invalid stored salt")
    if not isinstance(expected_hash, bytes) or len(expected_hash) != 32:
        raise ValueError("Invalid stored password hash")
    actual_hash = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS
    )
    matches = hmac.compare_digest(actual_hash, expected_hash)
    logger.info(
        "Authentication stage=credential_check user_found=%s account_enabled=%s "
        "password_matches=%s; help=These flags show whether the API user exists, "
        "has enabled=1, and supplied a matching password. No password match is reported for a missing user.",
        row is not None,
        enabled == 1,
        matches if row is not None else False,
    )
    if row is None:
        reason = "user_not_found"
        help_message = (
            "No matching API user exists. Check username spelling and case, commit the INSERT, "
            "and confirm the runtime login reads the intended AUTH_USERS table."
        )
    elif enabled != 1:
        reason = "account_disabled"
        help_message = "The API account is disabled. Set enabled=1 and commit if access should be restored."
    elif not matches:
        reason = "incorrect_password"
        help_message = (
            "The supplied password does not match the stored hash. Check case and unintended whitespace; "
            "Base64-encode username:password using printf rather than echo to avoid a trailing newline. "
            "If needed, regenerate the salt and hash together using PBKDF2-HMAC-SHA256 with 600000 iterations."
        )
    else:
        return True
    logger.warning("Authentication result=denied reason=%s; help=%s", reason, help_message)
    return False


def handler(ctx, data: io.BytesIO = None):
    # Validate input before making a Secrets API request.
    try:
        raw = data.getvalue() if data is not None else b""
        if not raw or len(raw) > 16384:
            logger.info(
                "Authentication denied reason=invalid_request_size; help=Send a nonempty JSON request "
                "of at most 16384 bytes containing data.authorization."
            )
            return reply(ctx, DENIED)

        payload = json.loads(raw)
        header = payload["data"]["authorization"]

        # Reject missing/non-string values and duplicate header arrays.
        if not isinstance(header, str) or len(header) > 8192:
            logger.info(
                "Authentication denied reason=invalid_authorization_header; help=data.authorization "
                "must be one string of at most 8192 characters, not an array or null."
            )
            return reply(ctx, DENIED)

        scheme, encoded = header.split()
        if scheme.lower() != "basic":
            logger.info(
                "Authentication denied reason=unsupported_auth_scheme; help=Use the Basic scheme: "
                "data.authorization must contain Basic followed by a space and Base64(username:password)."
            )
            return reply(ctx, DENIED)

        decoded = base64.b64decode(
            encoded, validate=True
        ).decode("utf-8")

        # Passwords may contain colons, so split only once.
        username, password = decoded.split(":", 1)
        if not username or not password:
            logger.info(
                "Authentication denied reason=empty_credentials; help=The decoded Basic credentials "
                "must contain a nonempty username and password separated by a colon."
            )
            return reply(ctx, DENIED)

    except (ValueError, KeyError, TypeError, binascii.Error):
        logger.info(
            "Authentication denied reason=malformed_request_or_credentials; help=Password verification "
            "has not run. Send valid JSON with data.authorization set to Basic followed by a space and "
            "valid Base64 of UTF-8 username:password. Check for missing fields, extra header tokens, "
            "invalid Base64 or a missing colon in the decoded credentials."
        )
        return reply(ctx, DENIED)

    logger.info(
        "Authentication stage=request_validated; help=The request and Basic credentials parsed successfully. "
        "The database credential check runs next; this does not yet mean the password is correct."
    )
    try:
        if check_database_credentials(ctx.Config(), username, password):
            logger.info(
                "Authentication result=allowed; help=The API user exists, is enabled and supplied "
                "a matching password. Returning active=true."
            )
            return reply(ctx, {
                "active": True,
                "context": {"username": username},
            })

        return reply(ctx, DENIED)

    except oci.exceptions.ServiceError as exc:
        # Log service diagnostics only, never secret contents, auth headers,
        # SDK exception messages, or request/response bodies.
        logger.error(
            "Database authentication failed; exception_type=ServiceError "
            "status=%s code=%s opc_request_id=%s; help=OCI secret access failed. Check the service status "
            "and code, ORACLE_DB_SECRET_OCID, its region, and the function dynamic group's permission "
            "to read secret-bundles. Use opc_request_id when investigating the OCI request.",
            exc.status,
            exc.code,
            exc.request_id,
        )
        return reply(ctx, {"error": "Authentication unavailable"}, 500)

    except Exception as exc:
        # Fail closed without logging credentials or secret contents.
        logger.error(
            "Database authentication or validation failed; exception_type=%s "
            "database_error_code=%s connection_failure_reason=%s "
            "connection_error_signals=%s; help=Authentication could not complete; returning HTTP 500. "
            "Check the last database stage and diagnostic codes. Verify function configuration, "
            "Vault JSON username/password fields, database reachability and TLS, AUTH_USERS permissions, "
            "and stored salt/hash lengths (16/32 bytes). Exception messages are omitted to protect credentials.",
            type(exc).__name__,
            database_error_code(exc),
            connection_failure_reason(exc),
            connection_error_signals(exc),
        )
        return reply(ctx, {"error": "Authentication unavailable"}, 500)
