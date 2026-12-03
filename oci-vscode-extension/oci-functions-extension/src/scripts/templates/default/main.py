import io
import json
import logging

from fdk import response


ENABLE_INFO_LOGS = False  # Set to True, then rebuild and redeploy, for stage logs.
logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)


def log_info(message, *args):
    """Log stage information only; never include payload or credential values."""
    if ENABLE_INFO_LOGS:
        logger.info(message, *args)


def handler(ctx, data: io.BytesIO = None):
    log_info("Invocation started")
    payload = json.loads(data.getvalue()) if data and data.getvalue() else {}
    log_info("Request parsed")
    result = response.Response(
        ctx,
        response_data=json.dumps({"message": f"Hello, {payload.get('name', 'World')}!"}),
        headers={"Content-Type": "application/json"},
    )
    log_info("Response prepared")
    log_info("Invocation completed")
    return result
