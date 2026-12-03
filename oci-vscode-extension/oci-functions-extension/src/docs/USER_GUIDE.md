# OCI Functions Toolkit for VS Code

Create Python OCI Function folders with Node.js, generate code-only ZIPs with
Python, deploy archives through the OCI CLI, and invoke deployed functions.
Native Windows, macOS, and Linux are supported without Bash.

## Overview

Use the Functions panel to build a deployment ZIP, deploy to OCI, invoke deployed code, and inspect logs. In version 0.10.4, the primary command order is **Build Deployment ZIP**, **Deploy**, **Invoke Function**, **Deploy and Invoke**, and **View Function Logs**. Connection captions distinguish **OCI Connected**, **Connecting to OCI…**, **Retrying OCI connection…**, **OCI Connection Failed**, and manual **OCI Disconnected**.

For installation, see [Install or update the extension](#install-or-update-the-extension). For a walkthrough, start with the [quick start](../README.md#quick-start). Developers can use the Extension Development Host below.

## Template guides

New function folders include a README matched to their template:

- [Default Python function](templates/default/README.txt)
- [Basic authorizer](templates/basic-auth-template/README.txt)

Both cover the current captions, automatic failure-group expansion, public-PEM upload, the 1–2 minute wait before checking, and the distinction between connection logs and function invocation logs. Updating the extension does not overwrite READMEs already present in existing function folders.

## Run the extension locally

1. Open this `vscode-extension` directory as the VS Code workspace.
2. Press **F5** and select **Run OCI Functions Toolkit**. No npm install or compilation
   is needed to run the extension.
3. In the Extension Development Host window, open a trusted workspace.
4. Open the Command Palette and select **OCI Functions Toolkit: Create Python Function**.
5. Choose **Default template** or **Basic authorizer template**, then select a
   parent directory. The default template asks for a directory name; the basic
   authorizer creates a folder named `basic-auth-template` under the selected
   parent. If that folder exists, the extension asks for another function name
   with the existing folder name prefilled. Cancel to stop; existing files and
   folders are never overwritten.
6. Edit the generated `main.py` and add application modules beside it as needed.
   Both templates include local instructions and build folders. Neither creates a `.gitignore` file.
   Neither includes `generatezip.sh`; Build Deployment ZIP and Deploy use the bundled script.
7. Optionally create `requirements.txt` beside `main.py`, with one dependency per
   line (for example `humanize==4.11.0`). See the pipreqs instructions below to
   generate it manually. The extension never auto-generates requirements.
8. Run **OCI Functions Toolkit: Build Deployment ZIP** and select the directory containing
   `main.py`. Open files are saved before packaging.
9. Check the **OCI Functions Toolkit** Output channel for installation logs and errors.
   Use **Show in Explorer** on success to locate the ZIP.

Right-click `main.py` or a recognized function folder, then open the **OCI Functions Toolkit** submenu. Connected targets offer Build Deployment ZIP, Deploy, Invoke Function, and Deploy and Invoke. Disconnected targets offer Build Deployment ZIP and the two Cloud Shell command generators. Other folders offer only Create Python Function; unrelated files have no toolkit submenu. Edit Request Payload and View Function Logs remain outside the Explorer context menu. Folder recognition updates when main.py is created or deleted or workspace folders change.

## OCI connection and disconnected mode

One connection indicator appears at the top of the Functions panel, above all
function folders. A green plug icon means **OCI Connected**. A yellow
computer icon means a manual **OCI Disconnected** state. Failed checks use a red error icon and **OCI Connection Failed**; local commands remain available in either state. Labels use normal theme text colors.

On startup in a trusted workspace, the extension checks the native CLI version,
then makes a signed, read-only Object Storage namespace request with the default
profile, region, config file, and authentication method. Each probe is bounded
to 15 seconds with no request retries. Checks run in the background without
opening a terminal or exposing credentials. During a check, the indicator says
**Connecting to OCI…** (or **Retrying OCI connection…** when a previous failure is retained) and local commands remain available.

The result is cached. The connection icon beside the panel title and the shared
connection row both toggle the connection. Click while connected to disconnect
and use disconnected mode; click **OCI Disconnected** to check and connect. Clicking during a
check disconnects and ignores its result. Manual disconnection is remembered
for this workspace across reloads, and background checks respect it.

**Check OCI Connection** explicitly checks and reconnects too. While not manually
disconnected, changes to OCI extension settings or workspace folders trigger
another check. Disconnection changes extension mode; it does not log out of OCI
CLI or cancel cloud operations already running. After editing `~/.oci/config`, environment variables, or renewing a session,
check again (restart VS Code to pick up changed process environment variables).
The tooltip displays the reason for disconnected mode, such as a missing CLI,
authentication/configuration failure, or an unreachable service.

The shared indicator represents the **first workspace folder's default
connection**. Each function may retain another profile or region; cloud
operations continue using their saved connection. Authentication/network errors
from that default connection switch the panel to **OCI Connection Failed**. Errors from another saved
connection affect that operation only. A permission denial is not proof of a
broken connection: a restricted namespace check leaves cloud commands available,
with the limitation shown in the tooltip. Connectivity does not guarantee access
to every function, bucket, or secret.

In disconnected mode, each function shows only **Build Deployment ZIP**, **Generate
Deployment Command**, and **Generate Test Command**. Deploy, Invoke Function, Deploy and Invoke,
and target-selection commands are hidden from the panel, Explorer menu, and
Command Palette. Create remains available. More Actions contains Edit Request Payload and Check OCI Connection. Setup OCI CLI… appears only inside the automatically expanded OCI Connection Failed group after a failed check. No OCI SDK or configured CLI is needed for local
packaging or command generation; Edit Request Payload uses Python to infer a sample.

## Connection errors and recovery

A failed check automatically expands **OCI Connection Failed** to reveal exactly **Setup OCI CLI…** and **View Logs**. Each new failed check reopens the group even if it was previously collapsed, without selecting the row or taking keyboard focus. Clicking the connection label retries. The tree and connection tooltip do not show error messages, profile, region, timestamps, or separate recommended recovery actions.

```text
OCI Connection Failed              Click to retry
├── Setup OCI CLI…
└── View Logs
```

Setup OCI CLI is the single configuration entry; it appears only under the connection failure group and in the Command Palette, not under More Actions. Setup stays hidden while connected, checking, or manually disconnected.

### Retries and limited access

During retries the indicator shows **Retrying OCI connection…** with a spinner. Expand it to access the previous diagnostic through View Logs; setup is unavailable until a failed check finishes. Success clears the stored diagnostic and removes the children. Canceling a check switches to manual **OCI Disconnected**, with no error or setup children.

Restricted permission or resource-visibility responses keep **OCI Connected** and show Limited access. Expand the connection row for View Logs. Other cloud actions remain available. For `NotAuthorizedOrNotFound`, check both access and resource existence; see [Oracle’s API error reference](https://docs.oracle.com/en-us/iaas/Content/API/References/apierrors.htm).

Background and failed manual checks keep their diagnostics in the logs without repeated error popups. Errors from another saved connection do not disconnect the workspace default connection.

### Connection logs

**View Logs** under the connection group (or **OCI Functions Toolkit: View OCI Connection Logs** in the Command Palette) opens a temporary plain-text diagnostic. It contains the curated explanation, profile, region, UTC check timestamp, failed step, recognized error code, and suggested next step. These details appear only when you open the diagnostic, not as panel rows or in the connection tooltip.

Raw CLI stdout/stderr, configuration contents, request data, keys, and tokens are omitted from the stored diagnostic and document. Unrecognized codes display as Not available. The extension keeps the structured diagnostic in memory, not workspace state. Open diagnostic documents are snapshots and can be closed after a successful retry.

**View Function Logs** stays under each function. It queries OCI for invocation logs; connection View Logs displays the local connection-check diagnostic instead.

## Setup OCI CLI

After a failed check, expand **OCI Connection Failed** and select **Setup OCI CLI…**, or run it from the Command Palette. It is hidden while connected, checking, or manually disconnected.

1. **Set Up OCI CLI** launches [OCI’s interactive configuration wizard](https://docs.oracle.com/en-us/iaas/tools/oci-cli/latest/oci_cli_docs/cmdref/setup/config.html) as an **OCI CLI Setup** task in a dedicated terminal. Output stays visible after completion. Use the configuration path shown in the notification and follow the wizard: successful browser sign-in uploads the key automatically; manual setup requires a public-PEM upload. Credentials are entered in OCI’s prompts, not extension input boxes.
2. **Install OCI CLI** replaces setup if the executable is missing. It opens [Oracle’s installation instructions](https://docs.oracle.com/en-us/iaas/Content/API/SDKDocs/cliinstall.htm). Install on the extension host, including remote SSH or WSL environments. Set `ociFunctions.cliPath` or reload after changing PATH if needed.
3. **Select Existing Profile…** appears only when profiles exist in the effective file. It saves the selected profile and its region (including DEFAULT inheritance) to the first workspace folder and reconnects. Saved function connections remain unchanged.
4. **Open OCI Configuration** appears only when the effective file exists, normally `~/.oci/config`, respecting `OCI_CLI_CONFIG_FILE`. Use setup to create a missing file.
5. The configuration menu has no Check Connection or Retry Connection entry. Use the connection row, More Actions → Check OCI Connection, or a notification’s check button. Successful wizard completion displays a conditional dialog. Successful browser sign-in means the public API key is already uploaded; no additional upload is required. If you chose manual setup, upload the generated **public PEM** to your user’s API Keys in OCI Console. Keep the private PEM on your computer. After the key is uploaded, **wait 1–2 minutes before testing**. The extension does not detect the setup path or upload status; it explains both cases rather than assuming manual upload is always required. The same guidance is written to the **OCI Functions Toolkit** Output channel; the dialog’s **Open OCI Console** button opens the Console only when clicked. Setup does not start a connection test automatically. After the wait, click the connection row, run Check OCI Connection, or select the new profile to reconnect. Failed or canceled setup does not show this completion guidance.

Configure Region changes only the workspace default region. Setup OCI CLI’s installation or setup option is placed first when recommended. Canceling a picker or region prompt leaves settings unchanged.

## Generate deployment and test commands

1. In disconnected mode, select **Generate Deployment Command** or **Generate Test Command**
   for the function folder. One `oci fn` command is copied to your clipboard and
   displayed in the **OCI Functions Toolkit** Output channel, which opens
   automatically without taking focus.
   No format selection, script files, or OCI calls are involved. Python is used
   only when a test request must be inferred from the handler.
2. Open OCI Cloud Shell, paste the command, and review its arguments. Replace any
   `REPLACE_…` placeholders before executing. Commands target Cloud Shell Bash
   on all local operating systems and use Cloud Shell's existing authentication.
   Local executable paths, config files, authentication methods, and profiles are
   not copied. Region is taken from the saved deployment/invocation target or current
   settings; a missing region becomes `REPLACE_REGION`.
3. For deployment, first use **Build Deployment ZIP**, then upload the ZIP separately to
   Object Storage. The copied command references an existing namespace, bucket,
   and object name. Saved source values are prefilled when known; check that
   these point to the ZIP you want to deploy, especially after rebuilding locally.
   Missing namespace or object name uses a placeholder; the default bucket is
   `ocifunctions`. The command does not create the bucket or upload the ZIP.
4. A saved function ID produces an **update** command. Without one, a **create**
   command uses the saved application ID or `REPLACE_APPLICATION_OCID`, the saved
   function name or local folder name, and new-function defaults (`python312.ol9`,
   256 MiB, `main.handler`, unless changed). Existing application-principal
   Object Storage read permissions are still required.
5. For invocation, use **More Actions → Edit Request Payload** to prepare and save
   a request. Commands prefer `test data.json`, then fall back to `test-request.json`.
   The generated command embeds the latest preferred file contents as the body.
   Invalid JSON stops generation and leaves the clipboard unchanged. With no
   request file, Python AST inspection of `main.py` generates a sample body
   without importing or executing application code. This requires Python 3.10+.
   Defaults, nested reads, and simple type conversions supply example values;
   review them before running. If no input fields can be inferred, the sample
   is `{}`. Syntax errors, a missing handler, or unavailable Python stop
   generation and leave the clipboard unchanged. No request file is created.
   A separately saved invocation target is preferred; a missing function ID uses
   `REPLACE_FUNCTION_OCID`. A formatted request remains one physical command
   line using Bash quoting, with its original values preserved.
6. Wait for the deployed function to become ACTIVE before pasting the test
   command. Generating or running copied commands does not update the extension's
   remembered deployment target or wait for asynchronous deployment readiness.

Example deployment command after uploading `my-function.zip` to Object Storage:

```bash
oci fn function create archive-function object-storage fn-update-runtime-config --application-id REPLACE_APPLICATION_OCID --display-name my-function --functions-runtime-name python312.ol9 --memory-in-mbs 256 --handler main.handler --namespace REPLACE_NAMESPACE --bucket-name ocifunctions --object-name my-function.zip --output json --region us-ashburn-1
```

Example test command:

```bash
oci fn function invoke --function-id REPLACE_FUNCTION_OCID --body '{"name":"World"}' --file - --fn-invoke-type sync --read-timeout 300 --region us-ashburn-1
```

The test command includes the request body, which may contain credentials you
put in the request file. The full generated command, including its request
body, appears in the clipboard and Output channel. It is not persisted in
workspace state. Executing commands in Cloud Shell requires the appropriate
IAM permissions. ZIP generation stays local and independent of OCI configuration.

## Configure ZIP cleanup

1. Connect to OCI using the panel connection button. Expand a function folder,
   then **More Actions → Configure ZIP Cleanup…**. This option is offered
   only here: it has no Deployment Details row, Command Palette item, Explorer menu
   item, or disconnected-mode entry.
2. The extension uses the folder's saved deployment connection and bucket when
   known. Otherwise it resolves the namespace from the configured OCI connection
   and uses `ocifunctions`. The bucket must already exist; configure retention
   after the first deployment if it does not exist yet.
3. The picker reads the bucket's current lifecycle policy and shows the current
   extension cleanup setting. Select **Keep indefinitely** or **Delete after N
   days**. For deletion, enter a positive whole number; the default is the current
   day count, or 30 days when none was configured. Canceling either prompt makes
   no policy change.
4. Saving updates the bucket lifecycle rule `oci-code-only-functions-zip-cleanup`,
   targeting objects under `oci-functions/` with a DELETE action after the chosen
   number of days. The Output channel and notification confirm the change.

This is a **bucket-wide policy**, shared by all functions deploying to that
bucket. Existing ZIPs and the latest deployed ZIP are eligible; the rule does
not preserve archives referenced by functions. Objects uploaded manually outside
`oci-functions/` are outside this rule. OCI evaluates age from the object's last
modification time using UTC day boundaries, and deletion is asynchronous rather
than an exact expiration timestamp. Versioned buckets can retain previous object
versions; this option creates an `objects` rule, not a previous-version purge rule.

**Keep indefinitely** disables only the extension's named rule. When that rule
is absent or already disabled, no policy write is needed. Other lifecycle rules
remain effective, so another rule may still delete the objects. Installing the
extension or deploying a function does not enable cleanup automatically.
Disabling cleanup cannot restore deleted objects.

The extension reads and merges existing rules, writes them using a temporary
JSON input file for cross-platform CLI compatibility, and removes that file after
the operation. Existing policy updates require a matching ETag; creating a first
policy uses a create-only condition. Concurrent changes, malformed responses,
missing ETags, and read/permission failures stop the change rather than replacing
an unreadable policy. Open the option again to retry using the latest policy.

Your CLI identity needs bucket-read and lifecycle-policy read/update permissions.
OCI Object Storage's regional service also needs permissions to execute lifecycle
deletion. IAM policies are not created by this option. Refer to
[Object Storage lifecycle IAM requirements](https://docs.oracle.com/en-us/iaas/Content/Object/Tasks/usinglifecyclepolicies.htm#Required_IAM_Policies).

## Basic authorizer template

Select **OCI Functions Toolkit: Create Python Function → Basic authorizer template** and
choose a parent folder. All generated files are placed under:

```text
basic-auth-template/
├── main.py                     # Basic authorizer backed by an OCI Vault secret
├── requirements.txt            # OCI Python SDK; managed FDK is not packaged
├── test-request.json           # Example data.authorization request
├── README.txt                  # Secret, IAM, API Gateway, and testing setup
└── build/
    └── archive/
        ├── function/
        └── python/
```

The handler uses its resource principal to retrieve the CURRENT version of the
secret configured in `BASIC_AUTH_SECRET_OCID`. The secret must contain a JSON
object with string `username` and `password` fields. Deploy the function, set
that configuration value, grant its dynamic group secret-bundle read access,
and configure API Gateway to pass the Authorization header as
`data.authorization`. Full instructions are in the generated README.

The supplied test request uses sample credentials `demo:change-me`; replace the
header with your own test values. The sample is not configured as a real secret.
The template provisions no secrets or IAM policies and contains no user credentials.
A successful credential check returns `active: true`; invalid credentials return
`active: false` with a Basic challenge. Secret/configuration failures return HTTP
500 with a generic error. Service diagnostics use the SDK's `request_id` field
without exposing secret contents. See the generated README for response details.

Run Build Deployment ZIP or Deploy against the `basic-auth-template` directory. The ZIP
will be `build/basic-auth-template.zip`. To generate another authorizer, choose
a different parent folder; the extension will not overwrite an existing template.

## Manage Python dependencies

Place `requirements.txt` beside `main.py`. Build Deployment ZIP and Deploy install its
direct and transitive dependencies under `python/` in the archive. If the file
is absent, dependency installation is skipped. Neither command modifies it.

### Generate requirements.txt with pipreqs

From the function directory containing `main.py`, install pipreqs in a local
virtual environment and scan your imports:

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install pipreqs==0.4.13
pipreqs . --ignore .venv,venv
```

This creates `requirements.txt` while ignoring the virtual environment folders.
Run it before the first build. If `build/` already exists, exclude its staged
source and installed packages as well:

```sh
pipreqs . --ignore .venv,venv,build
```

Review the generated file: correct import-to-package mappings, add dependencies
loaded dynamically, remove development-only packages, and pin versions as needed.
If `requirements.txt` already exists, pipreqs leaves it alone unless you explicitly
use `--force`; use that flag only when you intend to replace the file.

The Python FDK is included in the managed Python runtime for code-only functions. You do not have to package the FDK in the archive.

If pipreqs includes `fdk` because your handler imports it, remove that entry from
`requirements.txt` to use the managed runtime's FDK. Packaging installs all
entries you leave in the file, including `fdk` if explicitly listed. For local
execution, the FDK must be available in your local environment separately.

## Deploy a function to OCI

1. Install and configure an OCI CLI version that supports code-only function
   archives on the extension host. Verify authentication with your chosen CLI
   profile. Use an existing Functions application, or create one from the Deploy
   picker using existing networking. You need permission to create or update
   functions and, for new applications, permission to create the application and
   read/use its VCN and subnets. Code-only functions must be available in your region.
2. In VS Code settings, optionally set `ociFunctions.cliPath`,
   `ociFunctions.profile`, and `ociFunctions.region`. Empty profile and region
   settings use the OCI CLI defaults, including its environment configuration.
   The extension uses CLI authentication; it does not collect or store credentials.
   Interactive auto-prompt is disabled for child processes by removing
   `OCI_CLI_AUTO_PROMPT` from their environment (even `False` enables it in OCI CLI).
3. Set `ociFunctions.pythonVersion` and `ociFunctions.pipPlatform` to match the
   intended Python runtime and the application architecture before deploying.
4. Run **OCI Functions Toolkit: Deploy** from the Command Palette and select the function
   directory. You can also right-click its recognized function folder or `main.py` and select **OCI Functions Toolkit → Deploy**.
5. Select **Create new function** or **Update existing function**.
6. For a new function, select a compartment by name, then a Functions application
   from the searchable app-name list, or choose **Create Application…** to create
   one using existing networking. Enter the proposed function display name;
   it defaults to the last deployed name or the local directory name. The
   extension checks for an exact name match in that application.
   If the function exists, it displays the name and OCID and offers:
   - **Use existing function**: update that function's code archive, preserving
     its runtime, handler, memory, and other settings.
   - **Change function name**: enter another name and check it again. A new name
     creates a new function; it does not rename the old function.

   For **Update existing function**, enter the function OCID. Its actual name is
   displayed with the same reuse/change options. Only active matches can be
   updated. Cancel at either prompt to stop before building or uploading.
   New functions automatically use runtime `python312.ol9`, memory `256` MiB,
   and handler `main.handler`. Use **More Actions** to change these defaults
   before creating another function; existing function configuration is preserved.
7. The extension rebuilds the ZIP, resolves the Object Storage namespace, and
   automatically reuses or creates the **`ocifunctions` bucket** in the function's
   compartment. No bucket selection or object path entry is needed. It uploads
   to `oci-functions/<function-name>/<timestamp>-<unique-id>.zip` and deploys
   from that Object Storage reference.
8. Review **OCI Functions Toolkit** in the Output panel. A submission notification means
   OCI accepted the request. Use **Invoke Function** or **Deploy and Invoke** to wait for readiness
   before invoking. Pending, failed, or timed-out work requests are not invoked.

Set `ociFunctions.compartmentId` to skip the compartment picker and list apps
in a specific compartment. Otherwise, accessible active compartments are listed
by name. Use **Enter compartment OCID…** for the root tenancy or a compartment not
listed. This manual option is also available if compartment discovery fails.
Listing requires permission to inspect compartments and Functions applications;
a configured compartment avoids the need for compartment discovery. Application
lists include all pages in that compartment, not applications in child compartments.
If no active apps appear, check the compartment, region, profile, and permissions.

The selected compartment, application, and last function OCID are remembered
per directory in VS Code workspace state and offered on subsequent deployments
and tests. No deployment metadata is written
into your function source folder. Subsequent Deploy commands update the saved
function without setup prompts. Use **Deploy to Another Target** to change the
profile, region, application, or function. Saved connection settings are pinned
per folder. New deployments use Function Update runtime management mode.

The CLI commands follow Oracle's documentation for
[creating code-only functions](https://docs.oracle.com/en-us/iaas/Content/Functions/Tasks/functions-codeonly-creating.htm)
and [updating archives](https://docs.oracle.com/en-us/iaas/tools/oci-cli/latest/oci_cli_docs/cmdref/fn/function/update/archive-function.html).

## Create an application using existing networking

In Deploy → Create new function → Select OCI Functions application, choose **Create Application…**. It remains available when the compartment has no active applications. Application-list errors still stop selection so they are not confused with an empty compartment.

The application name defaults to `<function-folder>-app` and must not duplicate a non-deleted application name in that compartment. The application compartment is the one already chosen for deployment. Select the VCN compartment (defaulting to the application compartment), choose an existing available VCN, and select the subnet compartment (defaulting to the VCN’s compartment). Both compartment selectors allow another accessible compartment or manual compartment/tenancy OCID entry.

Select one to three existing subnets. The picker shows public/private status and regional or availability-domain placement. Manual VCN/subnet OCID entry is available if listing is restricted. The extension reads each selected resource before creation to confirm it is available and each subnet belongs to the chosen VCN in the selected connection’s region. Get/read permissions are therefore still required. If no suitable network is available, Open OCI Console stops the wizard and opens the Console; it does not create networking.

Choose x86 (`GENERIC_X86`) or Arm (`GENERIC_ARM`). The architecture matching the current `pipPlatform` setting is preferred; otherwise x86 is first. The selected platform is saved for this function folder and reused for Build ZIP and subsequent deployments. Other function folders and global/workspace configuration are not changed. If you later configure a custom platform with the same architecture, that setting is respected. Multi-architecture application creation is not offered by this wizard.

The final review shows application name and compartment, connection profile/region, VCN, subnets, architecture, and dependency platform. Cancel before confirmation to make no cloud-resource changes. The only creation operation in this wizard is `oci fn application create`; network calls are list/get operations. Existing routes, gateways, subnet security, logging resources, and IAM policies must already be configured. The wizard does not validate every routing or service-access requirement or create those resources.

After OCI returns the application OCID, the extension saves it immediately and waits for ACTIVE before asking for the function name and continuing deployment. The wait uses `ociFunctions.readinessTimeoutSeconds` (300 seconds by default). Failure, deletion, a malformed state, or timeout stops function deployment. The application is retained on readiness failures, later cancellation, or packaging/deployment errors. Retry using the retained application in the picker; the entry is offered only for the same profile, region, config file, authentication method, and compartment. Successful function deployment replaces the pending selection with the saved deployment target.

If creation fails without a confirmed OCID, check OCI’s application list before retrying. If the application was created but local state could not be saved, its OCID is shown in the error and Output so you can reuse it. No automatic deletion or rollback is performed. See [Oracle application creation](https://docs.oracle.com/en-us/iaas/Content/Functions/Tasks/functionscreatingapps-task.htm) and the [CLI create command](https://docs.oracle.com/en-us/iaas/tools/oci-cli/latest/oci_cli_docs/cmdref/fn/application/create.html).

## Object Storage deployment details

Both new-function and existing-function deployments use the bucket named
`ocifunctions`. After a successful local build, the extension lists buckets in
the function application's compartment using your selected CLI profile and
region. It reuses `ocifunctions` if found, or creates it with private access and
Standard storage. Existing bucket settings are preserved. An Archive-tier
bucket cannot be used for this deployment flow.

Updates resolve the actual function name, application, and compartment from OCI.
Set `ociFunctions.bucketCompartmentId` if the bucket should live in a different
compartment. Bucket names are unique in the regional namespace: if `ocifunctions`
exists in another compartment, configure that compartment instead of expecting
a second bucket with the same name. The extension never moves an existing bucket.
A concurrent bucket creation is handled by checking for the bucket again.

Namespace lookup, local ZIP path, bucket reuse/creation, unique object naming,
upload, and deployment references are managed by code. The bucket and last
uploaded object are remembered in workspace state. Build Deployment ZIP remains a
local-only command.

The Object Storage archive limit is 250 MB. Each deployment creates a distinct
object and uses a no-overwrite upload. Uploads must succeed before the extension
submits deployment. Objects are retained after success or deployment failure,
because OCI can read them asynchronously. The Output panel shows the object
location; apply your own retention or cleanup policy after it is no longer needed.
If deployment fails after upload, its error includes the retained object name.

### Required permissions

Your CLI identity needs permission to resolve the namespace, list buckets,
create the bucket when absent, upload objects, list/read functions, and create
or update functions. The Functions **application resource
principal** must also be allowed to read the archive object. The extension uses
existing IAM policies; it does not create or change them.

An administrator can scope a policy to the application compartment, bucket, and
object prefix, for example (replace every placeholder):

```text
Allow any-user to read objects in compartment <bucket-compartment-name> where all {request.principal.type = 'fnapp', request.principal.compartment.id = '<functions-application-compartment-ocid>', target.bucket.name = '<bucket-name>', target.object.name = 'oci-functions/*'}
```

See Oracle's [Object Storage archive prerequisites and IAM policy example](https://docs.oracle.com/en-us/iaas/Content/Functions/Tasks/functions-codeonly-about.htm).
A successful upload alone does not confirm that the application can read it.

## Troubleshoot unsupported deployment options

If deployment reports `No such option: --functions-runtime-name`, the selected
OCI CLI does not expose the code-only archive create command. The extension
checks the command's help before building or uploading and stops with a
compatibility message. A zero exit code from help alone does not establish
support: older CLI versions can return image-based create help instead.

Check the exact executable configured in `ociFunctions.cliPath`:

```sh
env -u OCI_CLI_AUTO_PROMPT oci --version
env -u OCI_CLI_AUTO_PROMPT oci fn function create archive-function object-storage fn-update-runtime-config --help
```

The help must include `--namespace`, `--bucket-name`, `--object-name`,
`--functions-runtime-name`, and `--handler`.
If installed through Homebrew, update its formula and installation:

```sh
brew update
brew upgrade oci-cli
```

For other installations, use the matching OCI CLI upgrade method. If you have
multiple installations, set `ociFunctions.cliPath` to the compatible executable's
absolute path. If your available CLI release still lacks archive support, use
**Build Deployment ZIP** and **Create from archive** in the OCI Console. The extension
requires archive-capable CLI commands; it does not convert deployments to images.

## Troubleshoot list response parsing

OCI CLI can produce empty stdout for a successful list operation with no matches.
The extension treats that as an empty list, so a new function name can proceed
through creation. It also handles empty `data`, metadata-only empty responses,
and warnings around a JSON response. Lists explicitly use an identity query to
avoid inheriting a custom CLI query that changes the response shape.

Malformed responses still stop deployment. Check **OCI Functions Toolkit** in the Output
panel for the response excerpt and CLI diagnostics; invalid output is never
silently treated as a missing function.

## Invoke a deployed function

1. Run **OCI Functions Toolkit: Invoke Function**. The last deployed function is used
   automatically; without a saved target, enter a deployed function OCID once.
2. Invoke Function reads `test data.json` when present, otherwise `test-request.json`.
   It rereads the preferred file on each invocation. Invalid saved JSON stops
   invocation so you can correct the file with **Edit Request Payload**.
3. When no file exists, Invoke Function reuses the last successful request in memory for
   the same target. Without a cached request, it inspects the handler and asks
   you to review generated JSON. Sensitive fields mask the input prompt. Typed
   requests are not automatically written to disk.
4. Invoke Function waits for the function to be ACTIVE and any recorded deployment work
   request to succeed, then invokes the function and shows the response.
5. Use the same **Invoke Function** command to invoke again. It rereads the request file on
   every invocation. The in-memory request is cleared on reload or target change.

**Edit Request Payload**, under **More Actions**, opens the preferred payload file,
including an invalid file so you can correct it. When neither supported file
exists, it creates `test data.json` from an inferred sample. Save edits before invoking. Requests already in files
remain in those files; the extension does not remove sensitive values you save.

**Select Invocation Target** selects a profile, region, app, and function by name. This
changes the standalone invocation target only and never changes the deployment target. A target change
clears the in-memory last request. **Deploy and Invoke** rebuilds and deploys first,
waits for readiness, and reads the preferred saved payload without prompting. Run Deploy once to save a target; a missing or invalid request file stops Deploy and Invoke before deployment.

For example, a handler that reads `payload.get("name", "World")` produces:

```json
{"name":"World"}
```

Generation parses Python's syntax tree without importing or executing your
function. It recognizes common `json.loads`/`json.load` patterns, simple aliases,
`get` and dictionary subscript reads, nested objects, fixed list indexes, literal
default values, and direct `int`/`float`/`bool`/`str` conversions. Unknown field
values use `"example"` as a placeholder; direct type conversions use sample values.

This is a sample request, not a complete input schema or validation result.
Dynamic keys, helper functions in other modules, Pydantic models, and complex
control flow require manual edits. A handler with no recognized fields yields
`{}`. If inspection fails (including invalid Python or a missing handler), the
extension logs a message and offers an editable `{}` instead. Local source may
differ from deployed code; deploy changes before testing them.

Invoke Function performs a real synchronous remote invocation through
[`oci fn function invoke`](https://docs.oracle.com/en-us/iaas/tools/oci-cli/latest/oci_cli_docs/cmdref/fn/function/invoke.html).
It invokes the deployed code; it does not rebuild, deploy local changes, or run
local unit tests. The CLI read timeout is 300 seconds. A completed invocation
means the CLI returned successfully; inspect the response for application errors.
Typed request bodies are not automatically saved or echoed by the extension. Function responses are shown in Test Results; CLI diagnostics remain in the Output panel.

## Output

```text
my-function/
├── main.py
├── test data.json               # Default template payload
├── requirements.txt             # Optional, supplied by you
├── README.txt
└── build/
    ├── archive/
    │   ├── function/main.py      # Includes application source subfolders
    │   └── python/              # Direct and transitive dependencies
    └── my-function.zip
```

The ZIP contains `function/` and `python/` at its root, matching `auth-function`.
If requirements.txt is absent, dependency installation is skipped. There is no
`requirements.zip`. Successful rebuilds replace previous staging files and ZIPs.

## Requirements and settings

Use macOS, Linux, or native Windows. Python 3.10+ must be available on the
extension host; pip is needed to install dependencies. Bash and WSL are not
required. Scaffolding uses Node.js and packaging uses `scripts/generatezip.py`.
SSH and WSL workspaces run these commands on the remote extension host.

Configure these settings before packaging for your OCI runtime:

- `ociFunctions.cliPath`: OCI CLI executable; defaults to `oci`. On Windows,
  native `oci.exe`/`.com` executables are used. Batch wrappers are resolved to
  a neighboring executable if available, or rejected with setup instructions.
  No user-provided payloads are interpolated into shell command strings.
- `ociFunctions.profile`: OCI CLI profile; empty inherits CLI defaults.
- `ociFunctions.region`: OCI region; empty inherits CLI defaults.
- `ociFunctions.compartmentId`: optional compartment OCID; empty shows a compartment picker.
- `ociFunctions.bucketCompartmentId`: optional deployment bucket compartment; defaults to the function application compartment.
- `ociFunctions.pythonPath`: empty for automatic discovery. On macOS/Linux, tries
  `python3`, then `python`; on Windows, tries `py -3`, `python`, then `python3`.
  Set an explicit executable path to override discovery; `py` and `py.exe`
  automatically receive `-3`. Do not include arguments in this setting.
- `ociFunctions.pythonVersion`: target CPython version; defaults to `3.12`.
- `ociFunctions.pipPlatform`: default Linux wheel platform; defaults to
  `manylinux2014_x86_64`. Use `manylinux2014_aarch64` for a matching ARM target.

Dependencies require compatible binary wheels and package-index access (or local
pip configuration). Build output, environments, caches, `.env` files, and tooling
are excluded as defined in `scripts/generatezip.sh`.

## Install or update the extension

Open the Command Palette, select **Extensions: Install from VSIX**, and choose
`oci-functions-toolkit-0.10.4.vsix` or a package produced using the steps below. Reload VS Code if prompted.
After changing extension source, restart the Extension Development Host when
using F5, or rebuild and reinstall the VSIX when using an installed extension.
Updating source alone does not replace an installed extension.

## Test and package

Use Node.js 20+ for development:

```sh
npm test
```

Tests exercise the bundled scripts, sample JSON inference, and mocked OCI CLI
create, update, invocation, cancellation, and error handling. They do not deploy cloud resources.
Use an OCI development application for an end-to-end smoke test.

After changing shared repository scripts or assets, or the extension-owned
`templates/default/main.py` and `templates/basic-auth-template/main.py` starters,
run `npm run sync-scripts` to refresh the bundled copies. Extension-owned Python
starters are copied after shared assets so their logging switches are preserved. To create an installable VSIX with the VS Code
packaging tool:

```sh
npx @vscode/vsce package --no-dependencies --allow-missing-repository --skip-license --no-rewrite-relative-links --out oci-functions-toolkit-0.10.4.vsix
```

Packaging runs the script sync automatically and requires the parent repository
scripts and template assets. Extension-specific template documentation lives in
`docs/templates/default/README.txt` and `docs/templates/basic-auth-template/README.txt`.
Sync copies these guides over the bundled template READMEs after updating shared
assets. Scaffolding copies the bundled guide without rewriting captions. Edit the
guides in docs/templates, then run npm run sync-scripts. Existing generated
function READMEs are not rewritten. Relative documentation links are preserved in the package. Install the resulting `.vsix` through **Extensions: Install from VSIX**.
The manifest publisher ID is `PrasanthPrasad`; publish this package under that
Marketplace publisher account. If you previously installed the local build with
publisher `local-tools`, uninstall it before installing this build to avoid
duplicate commands from the two extension identities.

## Cross-platform development checks

Run `npm test` from the extension directory. Native tests cover scaffolding,
Python discovery, Windows executable resolution, packaging with spaces and
Unicode paths, ZIP separators, offline dependency installation, and failed-build
preservation. Legacy standalone Bash-script tests are skipped on native Windows.
The repository includes `.github/workflows/cross-platform-tests.yml` with
Windows, macOS, and Linux runners. Adding the workflow does not mean those remote
runs have executed; check CI results before declaring platform smoke tests passed.

The standalone repository shell scripts remain available for terminal users on
Unix systems. The VS Code extension does not call them.

## Functions panel and new-function defaults

The Explorer view **OCI Functions Toolkit** discovers function folders and
remembers folders used by the extension. The shared OCI connection row appears
above all function folders. Each connected function directly lists Build Deployment ZIP, Deploy, Invoke Function, Deploy and Invoke,
and View Function Logs, followed by Deployment Details and More Actions. Deployment Details contains the function
name, application, status, profile, region, and invocation target. Both groups start collapsed. More Actions
groups new-function defaults, deployment/invocation target changes, Configure ZIP Cleanup, Edit Request Payload, and
Check OCI Connection. In disconnected mode, the main actions switch to ZIP and command
generation; More Actions keeps Edit Request Payload and Check OCI Connection; Setup OCI CLI… appears only inside OCI Connection Failed.
Build Deployment ZIP also remains available in the Command Palette and Explorer context menu.
It uses the local Python packager and never calls OCI CLI or OCI SDK APIs.
No OCI configuration or credentials are needed. Python is required, and pip
is used only when `requirements.txt` exists. An application can still list the
OCI SDK in its requirements; the packager treats it like any other dependency.
Use its Refresh button after adding files externally. Status reflects local
operations; it is not continuously polled from OCI while the panel is idle.

### Panel usability

Deployment Details starts collapsed. Expand it to inspect the saved target. Long OCIDs are abbreviated; hover to see the full value. Use the Copy Function OCID or Copy Application OCID action beside the corresponding row (also available in its context menu).

After readiness is confirmed, Ready status shows how long ago it was checked; hover for the exact timestamp. Older saved statuses without a timestamp show “Last check time unknown” in Deployment Details. Times update when the tree is refreshed and do not imply continuous polling.

When Invoke Function uses a different target from deployment, its description names that target and its tooltip includes the full function OCID, profile, and region. OCI Disconnected shows “Click to connect”; OCI Connection Failed shows “Click to retry”. Connecting to OCI… and Retrying OCI connection… can be clicked to cancel. An empty panel shows “No functions found” and Create Python Function….

### New-function defaults

**New Function Defaults…**, under **More Actions**, stores runtime, memory, and handler defaults per folder for
new functions. It does not modify existing function runtime or memory. Match
`ociFunctions.pythonVersion` to the runtime before building. Deploy to Another
Target is how you apply changes to CLI profile/region configuration to a saved
target; ordinary Deploy and Invoke Function preserve the selected connection settings.

Application creation and function readiness use `ociFunctions.readinessTimeoutSeconds` (300 seconds by
default). OCI CLI operations still have their own network timeouts. Work-request
failures stop testing; inspect OCI work-request errors and archive-read policies.
The uploaded-object preflight checks CLI access, not the Functions application
resource principal's permissions. IAM policies are never created automatically.

### Command and status indicator colors

Main commands use bundled colored SVGs by default (`ociFunctions.commandIconStyle: "colored"`). Artwork includes light, dark, high-contrast dark, and high-contrast light variants. The panel refreshes when the theme changes. This avoids relying on native ThemeIcon tinting for idle main commands. Status indicators, progress spinners, and the excluded Deployment Details and More Actions groups continue using native icons.

Main command icons use blue for Create and Deploy, green for Invoke Function, purple for
Deploy and Invoke, amber for Build Deployment ZIP, and teal for View Function Logs. Generated deployment
and test commands use the matching deployment and invocation colors. Items under Deployment
Details and More Actions retain their existing appearance.

Template/function folder icons use a green filled checkmark for Ready/ACTIVE, yellow for
not deployed, pending, or working, and red for failed/error states. Native VS Code
tree views color the icon, not arbitrary label text. The Status row inside
Deployment Details includes a status icon and text. Icons also use distinct
shapes, and the status is written out for accessibility. The labels describe
last-known local status, not a continuously refreshed cloud health check.

To override colors for your theme, customize `ociFunctions.statusReady`,
`ociFunctions.statusNotReady`, `ociFunctions.statusFailed`, and
`ociFunctions.statusWorking` in `workbench.colorCustomizations`. With `ociFunctions.commandIconStyle` set to `theme`, native command accent
colors can be customized with `ociFunctions.commandCreate`,
`ociFunctions.commandDeploy`, `ociFunctions.commandTest`,
`ociFunctions.commandDeployAndTest`, `ociFunctions.commandBuild`, and
`ociFunctions.commandLogs`. The setting IDs retain their original names for compatibility.

## Template information logging

Both built-in Python starters define this switch near the top of `main.py`:

```python
ENABLE_INFO_LOGS = False
```

Set it to `True`, rebuild, and redeploy to enable informational stage logs. Set it back to `False` and redeploy to stop those logs. Existing Basic Authorizer errors remain enabled independently. The helper sets only its own logger level and does not enable SDK or root-logger debug output.

The default template logs invocation start, request parsing, response preparation, and completion. The Basic Authorizer adds header validation, configuration loading, Secrets client preparation, secret retrieval, credential-field validation, comparison, and the final result. When credentials do not match, it logs `Authorization denied: supplied credentials did not match.` without revealing which field or its value. Invalid requests receive a generic denial stage message. Responses and constant-time credential comparisons are unchanged.

Do not add payloads, authorization headers, usernames, passwords, tokens, secret contents, or secret OCIDs to stage messages. The built-in messages contain stage names and outcomes only. Enable application invocation logging in OCI and use View Function Logs to inspect them. New function folders receive the instrumented starters; existing function source files are never rewritten by an extension upgrade.

## Responses, logs, and command progress

Each invocation opens or updates **Test Results** beside the editor. The result includes the invoked function, profile, region, completion time, duration, and response or error. **Copy Response** copies the full response; **Invoke Again** invokes the same target using the latest request; **View Function Logs** stays pinned to the result's function and connection. Responses remain in memory. See [request payloads and results](../README.md#test-payloads-and-results).

**View Function Logs** fetches up to 100 log events from the past 24 hours into **Output → OCI Function Logs**, newest first. Each click replaces the previous results. **Fetched at** is the search completion time; timestamps on individual entries are the function's event times. **Showing N log entries** reports the number of displayed events, not the number of invocations. Multiple INFO messages may share a timestamp and are displayed separately.

If a recent invocation shows only start and completion messages, wait for OCI to ingest the application output and run **View Function Logs** again. The view refreshes on demand. Set `ENABLE_INFO_LOGS = True` in the template's `main.py`, rebuild, and redeploy if stage messages are required; informational logging defaults to off.

When comparing with OCI Console, refresh its search and check the same function OCID, region, log compartment, and time window. Set `ociFunctions.logLookbackHours` to 1–24 and `ociFunctions.logCompartmentId` when logs are stored in another compartment. Older events can fall outside the 100-entry limit. Enable application invocation logging and grant the selected identity Logging read access. Connection **View Logs** opens connection diagnostics, while **View Function Logs** reads invocation output. See [function logs](../README.md#function-logs).

Running commands show a blue spinner and their current step. Progress clears when the operation ends, even if its completion notification remains open. Refresh Functions updates displayed local state and elapsed status age; it does not poll OCI for every function's readiness.

### Windows icon troubleshooting

Install `oci-functions-toolkit-0.10.4.vsix` using **Extensions: Install from VSIX…**, confirm version 0.10.4 in Extensions, and run **Developer: Reload Window**. Keep `ociFunctions.commandIconStyle` set to `colored` for bundled SVG colors. Check the installed version in the remote environment too if using WSL, SSH, or a dev container. The panel setting does not color Explorer context menus or panel title buttons. See [icon colors on Windows](../README.md#icon-colors-on-windows).
