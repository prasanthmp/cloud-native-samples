DEFAULT PYTHON FUNCTION
=======================

A Hello World sample for OCI code-only Functions.
Handler: main.handler

Files
-----
main.py          Function source. Add Python source subfolders beside it.
test data.json   Default test payload: {"name":"Oracle cloud"}
requirements.txt Optional third-party Python dependencies; create if needed.
build/           Generated ZIP and staging files; do not edit staged copies.

With the default payload, the response is:
{"message":"Hello, Oracle cloud!"}

Get started in VS Code
---------------------
1. Open the function folder in a trusted workspace. Install Python 3.10+.
2. Check the connection row. OCI Connection Failed opens automatically with
   Setup OCI CLI... and View Logs. Use setup if needed. Successful browser sign-in
   uploads the public key; manual setup requires uploading the PUBLIC PEM to
   your user's API Keys in OCI Console. Wait 1-2 minutes after the key is uploaded
   before checking. Keep the private PEM on your computer. Check OCI Connection
   is under More Actions; the row must show OCI Connected before cloud actions.
3. Choose an existing OCI Functions application, or use Create Application...
   during Deploy with the required permissions and existing networking.
4. Match ociFunctions.pythonVersion and ociFunctions.pipPlatform to the managed
   Python runtime and the application's Linux architecture.
5. Edit main.py, then run OCI Functions Toolkit: Deploy. On first use, select
   the deployment target and supply the requested function details. Later Deploy
   runs rebuild and update the saved target for this folder.
6. Run Invoke Function. It reads test data.json and invokes deployed code. Local code edits
   take effect only after deployment.

New-function defaults are python312.ol9, 256 MiB, and main.handler unless changed
in More Actions -> New Function Defaults. Existing function runtime and
memory settings are preserved when updating.

Commands directly under the function
------------------------------------
Build Deployment ZIP  Package locally without OCI CLI or OCI SDK access.
Deploy                Build, upload, and submit deployment to the saved target.
Invoke Function       Invoke the selected target and open Test Results.
Deploy and Invoke     Rebuild, deploy, wait for readiness, and invoke.
View Function Logs    Read recent invocation logs for the selected target.

Before using Deploy and Invoke, run Deploy once to save a target and keep valid
JSON in test data.json. Missing target settings or invalid/missing JSON stop the
combined command before deployment. It invokes the deployment target even when a
separate invocation target has been selected.

Test payloads and results
-------------------------
Use More Actions -> Edit Request Payload to edit the request. Commands prefer
test data.json; an existing test-request.json is used only if test data.json is
absent. An invalid preferred file is not replaced with a different payload.

Test Results shows the invoked function, profile, region, completion time,
duration, and response or error. Copy Response copies the raw response. Invoke
Again invokes the same target with the latest payload; it does not redeploy.
An invocation completing does not establish that application behavior is correct.
Review the response. Completion and log timestamps use local time settings.

Targets and progress
--------------------
The function row shows last-known status and available check age. Deployment
Details starts with Status and includes the saved deployment/invocation
identities. Status is last known, not continuously
polled from OCI. Running commands show a blue spinner and their current step;
the spinner stops when work ends, even if a completion notification stays open.
Use Deploy to Another Target to deploy elsewhere. Select Invocation Target changes
only the standalone invocation target.

Packaging and dependencies
---------------------------
Build Deployment ZIP creates build/<folder-name>.zip with function/ and python/ at its root.
Source is staged in build/archive/function/; dependencies go in
build/archive/python/. Missing requirements.txt skips dependency installation.
The managed runtime supplies the Python FDK: do not package fdk in the archive.
The extension includes its packager; generatezip.sh is not required in VS Code.
Use OCI Functions Toolkit: Build Deployment ZIP from the Command Palette to build locally.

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

If disconnected, Build Deployment ZIP, Generate Deployment Command, and Generate
Test Command remain available. Generated commands are for Cloud Shell; review
their REPLACE_ placeholders. A generated deployment command requires an already
uploaded Object Storage ZIP. No cloud deployment occurs just by building a ZIP.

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
