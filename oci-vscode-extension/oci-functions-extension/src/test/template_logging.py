import base64
import importlib.util
import io
import json
import logging
import sys
import types
import unittest
from unittest import mock

DEFAULT_FILE, AUTH_FILE = sys.argv[1:3]


class Response:
    def __init__(self, ctx, response_data, headers, status_code=200):
        self.body = json.loads(response_data)
        self.status = status_code


class ServiceError(Exception):
    status = 403
    code = "NotAuthorized"
    request_id = "safe-request-id"


class TemplateLogging(unittest.TestCase):
    def setUp(self):
        self.secret_user = "private-expected-user"
        self.secret_password = "private-expected-password"
        self.secret_body = json.dumps({"username": self.secret_user, "password": self.secret_password})
        self.client = mock.Mock()
        self.client.get_secret_bundle.return_value = types.SimpleNamespace(data=types.SimpleNamespace(
            secret_bundle_content=types.SimpleNamespace(content_type="BASE64", content=base64.b64encode(self.secret_body.encode()).decode())))
        self.sdk = types.SimpleNamespace(
            exceptions=types.SimpleNamespace(ServiceError=ServiceError),
            auth=types.SimpleNamespace(signers=types.SimpleNamespace(get_resource_principals_signer=lambda: object())),
            secrets=types.SimpleNamespace(SecretsClient=lambda **kwargs: self.client),
            retry=types.SimpleNamespace(NoneRetryStrategy=lambda: object()),
        )
        self.modules = mock.patch.dict(sys.modules, {"oci": self.sdk,
            "fdk": types.SimpleNamespace(response=types.SimpleNamespace(Response=Response))})
        self.modules.start()
        self.addCleanup(self.modules.stop)
        self.ctx = types.SimpleNamespace(Config=lambda: {"BASIC_AUTH_SECRET_OCID": "private-secret-ocid"})
        self.loggers = []

    def load(self, file, name):
        root_level = logging.getLogger().level
        spec = importlib.util.spec_from_file_location(name, file)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertFalse(module.ENABLE_INFO_LOGS)
        self.assertEqual(logging.getLogger().level, root_level)
        self.stream = io.StringIO()
        handler = logging.StreamHandler(self.stream)
        module.logger.addHandler(handler)
        module.logger.propagate = False
        self.addCleanup(module.logger.removeHandler, handler)
        return module

    def request(self, username=None, password=None):
        raw = f"{username or self.secret_user}:{password or self.secret_password}"
        header = "Basic " + base64.b64encode(raw.encode()).decode()
        return io.BytesIO(json.dumps({"data": {"authorization": header}}).encode())

    def assert_private(self, text):
        for value in [self.secret_user, self.secret_password, self.secret_body, "private-supplied-user",
                      "private-supplied-password", "private-secret-ocid", "private-exception-message",
                      base64.b64encode(self.secret_body.encode()).decode(), self.request().getvalue().decode()]:
            self.assertNotIn(value, text)

    def test_default_is_quiet_until_enabled_and_keeps_response(self):
        template = self.load(DEFAULT_FILE, "default_logging_test")
        for enabled in [False, True]:
            self.stream.seek(0)
            self.stream.truncate(0)
            template.ENABLE_INFO_LOGS = enabled
            result = template.handler(self.ctx, io.BytesIO(b'{"name":"private-person-name"}'))
            self.assertEqual(result.body, {"message": "Hello, private-person-name!"})
            logs = self.stream.getvalue()
            self.assertNotIn("private-person-name", logs)
            if enabled:
                for stage in ["Invocation started", "Request parsed", "Response prepared", "Invocation completed"]:
                    self.assertIn(stage, logs)
            else:
                self.assertEqual(logs, "")

    def test_authorizer_is_quiet_by_default_on_success_and_mismatch(self):
        template = self.load(AUTH_FILE, "authorizer_quiet_test")
        self.assertTrue(template.handler(self.ctx, self.request()).body["active"])
        self.assertFalse(template.handler(self.ctx, self.request(password="private-supplied-password")).body["active"])
        self.assertEqual(self.stream.getvalue(), "")

    def test_authorizer_success_logs_stages_without_values(self):
        template = self.load(AUTH_FILE, "authorizer_success_test")
        template.ENABLE_INFO_LOGS = True
        result = template.handler(self.ctx, self.request())
        self.assertTrue(result.body["active"])
        logs = self.stream.getvalue()
        for stage in ["Authorization started", "Request parsed", "Authorization header processed",
                      "Authorizer configuration loaded", "Preparing OCI Secrets client", "OCI Secrets client ready",
                      "Retrieving Vault secret", "Vault secret retrieved", "Vault credential fields validated",
                      "Comparing credentials", "Authorization succeeded: credentials matched.",
                      "Authorization response prepared", "Authorization completed"]:
            self.assertIn(stage, logs)
        self.assert_private(logs)

    def test_each_mismatch_logs_generic_result_and_still_compares_both_fields(self):
        template = self.load(AUTH_FILE, "authorizer_mismatch_test")
        template.ENABLE_INFO_LOGS = True
        for username, password in [(None, "private-supplied-password"), ("private-supplied-user", None),
                                   ("private-supplied-user", "private-supplied-password")]:
            self.stream.seek(0)
            self.stream.truncate(0)
            with mock.patch.object(template, "credentials_match", wraps=template.credentials_match) as compare:
                result = template.handler(self.ctx, self.request(username, password))
                self.assertEqual(compare.call_count, 2)
            self.assertEqual(result.status, 200)
            self.assertFalse(result.body["active"])
            logs = self.stream.getvalue()
            self.assertIn("Authorization denied: supplied credentials did not match.", logs)
            self.assertNotIn("Authorization succeeded", logs)
            self.assert_private(logs)

    def test_malformed_request_is_denied_without_secret_lookup_or_payload_logging(self):
        template = self.load(AUTH_FILE, "authorizer_malformed_test")
        template.ENABLE_INFO_LOGS = True
        result = template.handler(self.ctx, io.BytesIO(b'{"data":{"authorization":"private-supplied-password"}}'))
        self.assertFalse(result.body["active"])
        self.client.get_secret_bundle.assert_not_called()
        logs = self.stream.getvalue()
        self.assertIn("authorization header is malformed", logs)
        self.assert_private(logs)

    def test_errors_remain_visible_when_info_is_disabled_without_exception_contents(self):
        template = self.load(AUTH_FILE, "authorizer_error_test")
        for error in [ValueError("private-exception-message"), ServiceError("private-exception-message")]:
            self.stream.seek(0)
            self.stream.truncate(0)
            self.client.get_secret_bundle.side_effect = error
            result = template.handler(self.ctx, self.request())
            self.assertEqual(result.status, 500)
            logs = self.stream.getvalue()
            self.assertIn("failed", logs)
            self.assertNotIn("Authorization started", logs)
            self.assert_private(logs)


unittest.main(argv=[sys.argv[0]])
