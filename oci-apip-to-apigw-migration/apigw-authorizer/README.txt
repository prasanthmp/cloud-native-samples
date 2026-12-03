DATABASE AUTHORIZER SETUP
=========================

An OCI API Gateway Basic authorizer backed by Oracle Database. Handler:
main.handler. The existing implementation is copied to main.py unchanged.
requirements.txt includes oci and oracledb; the managed runtime supplies fdk.
The driver uses Thin mode, so no Oracle Instant Client is bundled.

Prerequisites
-------------
Prepare a reachable Oracle Database, OCI Vault secret, IAM access and API
Gateway configuration before invocation. This template creates none of them.
Use TLS for Basic authentication at the gateway.

Create an Oracle Autonomous Database (ADB)
-----------------------------------------
In OCI Console, create an Autonomous Database. Under Network access, select
Secure access from allowed IPs and VCNs only. Add your public IP addresses
and the VCN used by the OCI function. Ensure that VCN has the routing needed
to reach ADB. Set and retain the database ADMIN password.

Function configuration
----------------------
Set these deployed function configuration values:
  ORACLE_DB_SECRET_OCID  OCID of a secret in the function's region. Its CURRENT
                        JSON value contains the database login:
                        {"username":"auth_reader","password":"<db-password>"}
  ORACLE_DB_DSN          Oracle connect string with host, port and service name,
                        for example db.example.com:1521/service_name.
                        Use your database's TLS connect string when required.

The Vault login is a database service account, not an API user's credentials.
Grant the function's resource principal permission to read this secret's
secret-bundles using an appropriate dynamic group and IAM policy. Ensure the
function subnet can reach both OCI Secrets and the database, including DNS,
security rules and routing. TLS server certificate verification stays enabled.
This starter does not configure client wallets or mutual TLS credentials.

Database table
--------------
Create the table in an appropriate schema, for example:

CREATE TABLE auth_users (
  username VARCHAR2(256) PRIMARY KEY,
  password_salt RAW(16) NOT NULL,
  password_hash RAW(32) NOT NULL,
  enabled NUMBER(1) DEFAULT 1 NOT NULL CHECK (enabled IN (0, 1))
);

The runtime login needs SELECT access only. The unqualified AUTH_USERS name
must resolve in that login's schema, or through a synonym with SELECT granted
on the underlying table. Provision API users separately; never store plaintext
API passwords. Generate a random 16-byte salt per user and a 32-byte password
hash with Python hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt,
600000). Insert salt and hash as binary RAW values (or use HEXTORAW with their
hex encodings) and commit. Usernames and passwords are case-sensitive.

Deploy and invoke
-----------------
Check OCI Connection and complete CLI setup if needed. After uploading a public
API key, wait 1-2 minutes before testing. Keep private keys on your computer.
Run Deploy and select an application whose network can reach the database.
Match the Python runtime and dependency architecture to the application.
Build Deployment ZIP uses the bundled packager; no local script is required.

The sample test-request.json contains data.authorization with a demonstration
Basic header for demo:change-me. It will authenticate only after you provision
that API user with a matching hash and enabled=1. Replace the example via Edit
Request Payload. Commands prefer test data.json when present. Do not commit
real credential-bearing payloads.

Run Invoke Function after deploying and configuring the function. Success is
{"active":true,"context":{"username":"demo"}}. Missing, malformed, disabled
or incorrect credentials return active=false. Infrastructure, secret, database
or configuration errors return HTTP 500 with Authentication unavailable.
Deploy again after local code changes; Invoke Function runs deployed code.

Configure API Gateway's multi-argument authorizer to pass the Authorization
header as data.authorization, grant gateway invocation permission, and protect
the intended routes. Consider authorizer caching when testing changed users.

Troubleshooting
---------------
Enable application invocation logging, then use View Function Logs. View Logs
on a failed connection opens the extension's connection diagnostics. Database
stage and diagnostic codes help identify secret, connection, query or password
verification failures. Check network/TLS, secret access, table resolution,
SELECT grants, committed rows and the 16/32-byte salt/hash sizes. The template
omits exception messages and credentials from logs, but logs authentication
outcomes; restrict access to these logs appropriately.
