BASIC AUTHORIZER SETUP
======================

A Vault-backed HTTP Basic authorizer for OCI API Gateway. The handler reads the
CURRENT version of a JSON secret using the function's resource principal.
Handler: main.handler

Files
-----
main.py            Multi-argument authorizer implementation.
requirements.txt   OCI Python SDK dependency.
test-request.json  Example Authorization header for demo:change-me.
build/             Generated ZIP and staging files; do not edit staged copies.

OCI prerequisites and secret access
-----------------------------------
1. Check the connection row. OCI Connection Failed automatically shows Setup
   OCI CLI... and View Logs. Complete setup if needed. Successful browser sign-in
   uploads the public key; manual setup requires uploading the PUBLIC PEM to
   your user's API Keys in OCI Console. Wait 1-2 minutes after the key is uploaded
   before checking.
   Keep the private PEM on your computer. Use More Actions -> Check OCI
   Connection, then select an existing application or Create Application...
   during Deploy using existing networking.
2. Create a secret in the function's region with this JSON structure:
   {"username":"demo","password":"change-me"}
   These are demonstration credentials. The function must be able to reach the
   OCI Secrets endpoint. This template does not create secrets or IAM policies.
3. Match ociFunctions.pythonVersion and ociFunctions.pipPlatform to the runtime
   and application architecture, then run OCI Functions Toolkit: Deploy.
   New-function defaults are python312.ol9, 256 MiB, and main.handler unless
   changed under More Actions -> New Function Defaults.
4. Set BASIC_AUTH_SECRET_OCID in the deployed function's configuration to the
   secret OCID, not the vault or encryption-key OCID. Do not set API credentials
   on the function; it uses its resource principal.
5. Include the function in a dynamic group. Example matching rule:
   ALL {resource.type = 'fnfunc', resource.compartment.id = '<function-compartment-ocid>'}
6. Grant that group access to the secret compartment. Example policy:
   Allow dynamic-group '<identity-domain>'/'<dynamic-group-name>' to read secret-bundles in compartment <secret-compartment-name>
   Replace every placeholder with your actual identity domain, group, and
   compartment. Allow time for IAM changes to propagate.

Direct invocation in VS Code
--------------------------
The bundled test-request.json contains:
{"data":{"authorization":"Basic ZGVtbzpjaGFuZ2UtbWU="}}

This header represents demo:change-me and matches the demonstration secret.
Use Edit Request Payload under More Actions to change the request. For other
credentials, use "Basic " followed by base64(username:password). Base64 is not
encryption. Do not commit credential-bearing payloads or share them in examples.

Commands prefer test data.json if it exists; otherwise they use test-
request.json. Keep the Basic authorizer shape above in either file. A default
Hello World payload such as {"name":"Oracle cloud"} cannot authenticate this
authorizer. Invoke Function uses the saved JSON directly; there is no need to
re-enter the header.

Run Invoke Function to invoke deployed code and open Test Results. After local
code edits, run Deploy first. Deploy and Invoke rebuilds, submits deployment,
waits for readiness, and invokes without prompts. It requires a saved target
from an initial Deploy and a valid saved JSON payload, and always uses the
deployment target even when a separate standalone invocation target has been
selected.

Expected responses
-------------------
Matching credentials:
{"active":true,"context":{"username":"demo"}}

Missing, malformed, or incorrect credentials return HTTP 200 with active=false
and a Basic challenge. Secret/configuration/access failures return HTTP 500
with {"error":"Authentication unavailable"}. A completed invocation does not
mean authentication succeeded: inspect active and the response details.

Test Results includes the function, profile, region, duration, and local completion
time. Copy Response copies the raw response. Invoke Again invokes the same target
with the latest saved payload; it does not deploy local edits.

API Gateway integration
------------------------
Configure the gateway's multi-argument authorizer to pass the Authorization
header as data.authorization. Allow the gateway to invoke the authorizer with
the required IAM policy, and protect the intended routes. The authorizer is
part of authentication, not the route's backend. Gateway rejection normally
becomes HTTP 401 depending on gateway configuration. Direct function testing
does not validate the gateway configuration or its invocation permissions.
Account for authorizer-result caching when testing changed credentials.

Commands, targets, and packaging
--------------------------------
Build Deployment ZIP, Deploy, Invoke Function, Deploy and Invoke, and View
Function Logs appear in that order directly under the function. Deployment
Details begins with the last known Status and shows the selected targets. Running commands show a colored spinner and current step;
progress ends when the work completes, even if its notification stays open.
Deploy to Another Target deploys elsewhere; Select Invocation Target affects only
standalone invocation. More Actions also includes Configure ZIP Cleanup.

Build Deployment ZIP creates build/<folder-name>.zip with function/ and python/
at its root. The extension bundles its packager, so no local generatezip.sh is
required. Dependencies from requirements.txt go in build/archive/python/; source
goes in build/archive/function/. The managed Python runtime supplies fdk; do not
add it to the archive. Use OCI Functions Toolkit: Build Deployment ZIP to
package locally.

Logs and troubleshooting
-------------------------
Enable invocation logging on the application and grant the selected identity
Logging read access. Use View Function Logs under the function to open Output -> OCI Function Logs.
Each click replaces the previous results and shows Fetched at and Showing N log
entries. Results show up to 100 individual events, newest first, from the last
24 hours by default. Event timestamps identify when messages were generated;
Fetched at identifies when the search completed.

If only invocation start and completion messages appear, allow time for OCI to
ingest the application output, then run View Function Logs again. Several stage
messages can share the same timestamp. Enable ENABLE_INFO_LOGS in main.py,
rebuild, and redeploy if stage messages are required; the default is False.

When comparing with OCI Console, refresh its search and check the same function
OCID, region, log compartment, and time window. Set ociFunctions.logCompartmentId
for another log compartment and ociFunctions.logLookbackHours for 1-24 hours.
View Logs under OCI Connection Failed shows connection diagnostics instead.
The handler logs service-error status, code, and request ID, not secret contents.

For Authentication unavailable, check BASIC_AUTH_SECRET_OCID, secret JSON shape,
CURRENT secret version, resource-principal group membership, IAM permissions,
and Secrets endpoint connectivity. If direct invocation succeeds but gateway
requests fail, check the gateway's payload mapping, invocation policy, route
protection, and cached decisions.

OCI connection and public PEM upload
------------------------------------
If a connection check fails, OCI Connection Failed expands automatically:
  Setup OCI CLI...
  View Logs
Each new failure reopens the group, even if you previously collapsed it. Click
its label to retry. Error, profile, region, and timestamp details are kept out of
the tree; View Logs opens the local connection diagnostic when needed.

Setup OCI CLI... is the single setup entry. If OCI CLI is missing, Install OCI
CLI opens Oracle's installation guide. Otherwise, Set Up OCI CLI runs the
interactive oci setup config wizard in the OCI CLI Setup terminal. Install tools
on the extension host, including remote SSH or WSL environments.

When setup finishes successfully, the completion dialog explains both cases:
- If you chose browser sign-in and it completed successfully, your public API
  key is already uploaded. No additional public-key upload is required.
- If you chose manual setup, upload the generated PUBLIC PEM file (public key)
  to your user's API Keys in OCI Console. Use the public-key file shown in the
  setup terminal. Keep the private PEM file on your computer.

After the key is uploaded, wait 1-2 minutes before testing the connection. The
same conditional guidance appears in the OCI Functions Toolkit Output channel.
Open OCI Console is optional and opens only when clicked. The extension does
not detect which setup path you used, and does not start a connection test
automatically after setup.

After waiting, click the connection row or run More Actions -> Check OCI
Connection. If you created another profile, select it in Setup OCI CLI... after
the wait; profile selection reconnects automatically. Select Existing Profile...
appears only when profiles exist. Open OCI Configuration appears only when the
config file exists; OCI_CLI_CONFIG_FILE is respected. The setup menu does not
include Check Connection or Retry Connection.

OCI Connected means the connection check succeeded. OCI Disconnected means a
manual disconnect. During a retry, View Logs keeps the previous diagnostic
available while setup is hidden. Success clears the diagnostic. Limited-access
responses keep OCI Connected and offer View Logs under the connection row.
Connection logs omit raw CLI output and credential values; View Function Logs
under a function instead reads that function's invocation logs from OCI.

Panel layout and icons
----------------------
Deployment Details and More Actions start collapsed. Deployment Details includes
last-known Status, saved targets, profile, and region; it is not continuously
polled from OCI. Ready uses a green filled checkmark. When known, check age appears
beside status, with the full time in a tooltip. Unknown times are identified in
Deployment Details. Long OCIDs are abbreviated; hover for full values and use the
Copy Function OCID or Copy Application OCID action on the corresponding row.

Main command icons use bundled colored SVGs for light, dark, and high-contrast
themes. For native icons and custom command colors, set
ociFunctions.commandIconStyle to theme; the default is colored. Running commands
show a spinner and the current step. If invocation uses a different target from
deployment, Invoke Function names that target and its tooltip gives the identity.
New Function Defaults changes future creates only; existing runtime and memory
settings are preserved. Configure ZIP Cleanup is under More Actions and affects
the shared deployment bucket's oci-functions/ objects, including deployed ZIPs.


Explorer shortcuts
------------------
Right-click main.py or a recognized function folder and open OCI Functions
Toolkit. Connected targets offer Build Deployment ZIP, Deploy, Invoke Function,
and Deploy and Invoke. Disconnected targets offer Build Deployment ZIP, Generate
Deployment Command, and Generate Test Command. Other folders offer only Create
Python Function. The submenu is available in trusted workspaces and recognizes
function folders by their main.py file. Recognition updates when that file is
created or deleted or when workspace folders change. Edit Request Payload and
View Function Logs are not included in the Explorer menu; use the Functions
panel or Command Palette for those actions and for target settings.

Optional information logging
----------------------------
main.py includes ENABLE_INFO_LOGS = False near the top. Set it to True, rebuild,
and redeploy to log each processing stage. Set it back to False and redeploy to
disable informational logs. Existing authorizer error diagnostics remain enabled.

The default starter logs invocation start, request parsing, response preparation,
and completion. The Basic Authorizer also logs header processing, configuration,
Vault access, credential validation, comparison, and the authorization result.
A mismatch produces this message when informational logging is enabled:
  Authorization denied: supplied credentials did not match.

Messages do not log payloads, authorization headers, usernames, passwords, tokens,
secret contents, or secret OCIDs. Enable invocation logging on the OCI application
and use View Function Logs to read stage messages. Updating the extension does
not rewrite existing main.py files; these switches are included in new functions.

Create an OCI Functions application
----------------------------------
During Deploy -> Create new function, choose Create Application... in the
application picker, including when no active applications exist. Enter a name
(default: <function-folder>-app), choose an existing VCN and 1-3 available
subnets in that VCN, and choose x86 or Arm. Optional compartment selectors let
you use networking from another compartment. Manual existing VCN/subnet OCIDs
are supported when listing is restricted; resource reads must still succeed.

Review the selected resources before confirming Create Application. The wizard
creates only the Functions application. VCNs, subnets, gateways, routes, security
rules, logging resources, and IAM policies are never created or changed. If no
suitable existing network is available, Open OCI Console opens the Console.

The extension saves the created application immediately and waits for ACTIVE
before continuing function deployment. A failure or timeout stops deployment
and retains the application for reuse in the picker with the same connection
and compartment. Canceling later prompts also retains it. Check OCI before
retrying if creation did not return an OCID. The application wait uses
ociFunctions.readinessTimeoutSeconds (default 300 seconds).

The selected dependency architecture is saved only for this function folder.
Other folders and workspace settings are unchanged. A compatible custom
ociFunctions.pipPlatform setting remains effective. The wizard creates only
single-architecture x86 or Arm applications, not multi-architecture ones.
