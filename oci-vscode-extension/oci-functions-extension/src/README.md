# OCI Functions Toolkit

Oracle Cloud Infrastructure (OCI) is Oracle’s cloud platform for building and running applications, offering services for compute, storage, networking, databases, and more. OCI Functions is its serverless platform, allowing you to run application code without managing servers.

**OCI Functions Toolkit** brings the code-only Functions workflow into VS Code. Create Python functions, build deployment ZIPs, deploy to OCI, invoke deployed functions, and inspect responses and logs from your workspace.

The main workflow is **Build Deployment ZIP → Deploy → Invoke Function**. Use **Deploy and Invoke** to combine deployment and invocation, or **View Function Logs** to troubleshoot deployed code.

The extension supports native Windows, macOS, and Linux without requiring Docker, Bash, or WSL.

**Disclaimer:** This extension is not officially supported or endorsed by Oracle Corporation. Use at your own risk.

## Overview

Version 0.10.4 presents the main workflow as **Build Deployment ZIP → Deploy → Invoke Function**, with **Deploy and Invoke** for a combined deployment and invocation. **View Function Logs** opens recent logs for the invocation target.

The Functions panel shows a shared OCI connection indicator, saved status and check age, and a target hint when invocation uses a different function from deployment. Deployment Details and More Actions start collapsed. Long OCIDs have full-value tooltips and copy actions; command icons adapt to the theme and show progress while work runs.

When OCI is disconnected, local packaging, request editing, and Cloud Shell command generation remain available. Failed connection checks appear as an automatically expanded OCI Connection Failed group containing Setup OCI CLI… and View Logs. Error and profile details are shown only in the connection logs; the last diagnostic remains available during retries. Profile selection reconnects automatically; setup completion explains that successful browser sign-in already uploads the key, while manual setup requires a public-PEM upload. Wait 1–2 minutes after the key is uploaded before checking the connection. A workspace without discovered functions shows **No functions found** and **Create Python Function…**.

The display name is **OCI Functions Toolkit**. The extension ID remains `PrasanthPrasad.oci-function-tools`, so upgrading preserves the existing installation, settings, and command IDs.

## Install or update

In VS Code, run **Extensions: Install from VSIX…** and select `oci-functions-toolkit-0.10.4.vsix`. Reload if prompted. Updating the source directory alone does not update an installed extension. See the [development and packaging instructions](docs/USER_GUIDE.md#test-and-package) to build from source.

## Documentation

- [Detailed user guide](docs/USER_GUIDE.md): setup, deployment, invocation, diagnostics, settings, and packaging.
- [Default template guide](docs/templates/default/README.txt): Hello World workflow and generated files.
- [Basic authorizer guide](docs/templates/basic-auth-template/README.txt): Vault secret access, payloads, and API Gateway integration.

The template guides are bundled into newly generated function folders as `README.txt`. Existing function READMEs are not rewritten when the extension is updated.

## Quick start

1. Open a trusted workspace and run **OCI Functions Toolkit: Create Python Function**. Choose **Default template**, **Basic authorizer template**, or **Database authorizer template** and a parent folder.
2. Read the generated `README.txt`. Edit `main.py` and supply `requirements.txt` if your code needs third-party packages.
3. Check the shared connection row. If it fails, **OCI Connection Failed** opens automatically: choose **Setup OCI CLI…**, finish setup, upload the public PEM only if you chose manual setup, and wait **1–2 minutes** after the key is uploaded before checking. Successful browser sign-in uploads the key automatically. Use **View Logs** for connection diagnostics.
4. Match `ociFunctions.pythonVersion` and `ociFunctions.pipPlatform` to your managed runtime and application architecture. Defaults target Python 3.12 on Linux x86_64.
5. Run **Deploy** once to create a function or select an existing function. Choose an existing OCI application, or **Create Application…** using an existing VCN and subnet. The extension builds and uploads the ZIP and saves the selected target for this folder.
6. Run **Invoke Function** to inspect the deployed response, or **Deploy and Invoke** to rebuild, deploy, wait for readiness, and invoke using the saved JSON without input prompts.

The connection row shows **OCI Connected** with a green plug, **OCI Disconnected** with a yellow computer icon after a manual disconnect, or **OCI Connection Failed** with a red error icon after a failed check. If OCI is unavailable, **Build Deployment ZIP**, **Generate Deployment Command**, and **Generate Test Command** remain available in disconnected mode.

## Choose a workflow

| Workflow | Prerequisites | What happens |
| --- | --- | --- |
| **Build Deployment ZIP** | Python 3.10+; pip when dependencies are listed | Creates `build/<folder-name>.zip` locally. No OCI CLI configuration or OCI SDK access is needed. |
| **Deploy** | Authenticated OCI CLI with archive support; application and deployment permissions | Configures the target on first use, then rebuilds, uploads, and submits an update to the saved target on later runs. Reports submission rather than waiting for readiness. |
| **Invoke Function** | OCI connection and a deployed target | Waits for readiness and invokes deployed code. Uses the selected invocation target, falling back to the deployment target. Does not deploy local edits. |
| **Deploy and Invoke** | Saved deployment target and region from an initial Deploy; valid saved JSON | Checks the payload before deployment, rebuilds, submits deployment, waits for readiness, and invokes the deployment target without input dialogs. |
| **Generate Deployment Command / Generate Test Command** | Local source and any saved target details; Python for payload inference if needed | Copies a Cloud Shell Bash command and shows it in Output. Does not run OCI commands. Deployment requires a ZIP uploaded separately. |

Deploy and Invoke uses the deployment target even when a different standalone Invoke Function target is selected. A missing target, missing/invalid payload, or payload above the extension's 6 MiB limit stops the combined command before deployment.

## Templates and generated files

| Template | Created source and instructions | Saved test payload |
| --- | --- | --- |
| **Default template** | `main.py`, `README.txt`, build folders | `test data.json` containing `{"name":"Oracle cloud"}`; the sample responds with `{"message":"Hello, Oracle cloud!"}`. |
| **Basic authorizer template** | `main.py`, `requirements.txt` with OCI SDK, `README.txt`, build folders | `test-request.json` containing a demonstration Basic Authorization header under `data.authorization`. |
| **Database authorizer template** | `main.py`, `requirements.txt` with OCI SDK and oracledb, `README.txt`, build folders | `test-request.json` with a demonstration Basic header. Requires a Vault database login, `ORACLE_DB_DSN`, and an `AUTH_USERS` table. See the [setup guide](docs/templates/auth-db-template/README.txt). |

No template creates `.gitignore` or a local `generatezip.sh`. The extension bundles its packager. Add your own ignore rules if needed. Creation refuses to overwrite an existing folder and offers another name. The Basic authorizer proposes `basic-auth-template` as its folder name; the Database authorizer proposes `auth-db-template`.

New-function defaults are `python312.ol9`, 256 MiB, and `main.handler`. **New Function Defaults…** changes defaults for future function creation; updates preserve the existing function's runtime and memory settings.

The Basic authorizer uses a function resource principal to read the CURRENT version of a Vault secret with `username` and `password` fields. Set `BASIC_AUTH_SECRET_OCID` on the deployed function and configure secret access and API Gateway separately. See the [Basic authorizer template guide](docs/templates/basic-auth-template/README.txt).

## Functions panel

Main commands appear in workflow order directly under each function. The example below shows the contents of the groups; Deployment Details and More Actions start collapsed:

```text
OCI FUNCTIONS TOOLKIT
├── OCI Connected
└── my-function                         Ready · checked 5 min ago
    ├── Build Deployment ZIP
    ├── Deploy
    ├── Invoke Function
    ├── Deploy and Invoke
    ├── View Function Logs
    ├── Deployment Details
    │   ├── Status: Ready               checked 5 min ago
    │   ├── Function: my-function
    │   ├── Application: my-application
    │   ├── Compartment: <compartment OCID>
    │   ├── Function ID: <function OCID>
    │   ├── Profile: DEV
    │   ├── Region: us-ashburn-1
    │   ├── Invocation target: my-function
    │   ├── Invocation profile: DEV
    │   └── Invocation region: us-ashburn-1
    └── More Actions
        ├── New Function Defaults…
        ├── Deploy to Another Target…
        ├── Select Invocation Target…
        ├── Configure ZIP Cleanup…
        ├── Edit Request Payload
        └── Check OCI Connection
```

The function row displays its last known status and available check age beside its name. **Deployment Details** starts with Status and retains target identifiers, profile, and region. Status is not continuously polled from OCI.

Main command icons use bundled SVG artwork with light, dark, and high-contrast variants. They use blue for Create and Deploy, green for Invoke Function, purple for Deploy and Invoke, amber for Build Deployment ZIP, and teal for View Function Logs. Generated deployment and test commands use the matching deployment and invocation colors. Icons under Deployment Details and More Actions retain their existing appearance.

Running command rows show a blue spinner and the current step beside the command text. Progress ends when the work finishes, even while a completion notification remains open. Function status icons use a green filled checkmark for Ready/ACTIVE, yellow for pending or not deployed, and red for failed operations; text also identifies the status. Theme colors are configurable through `ociFunctions.statusReady`, `ociFunctions.statusNotReady`, `ociFunctions.statusFailed`, and `ociFunctions.statusWorking` in `workbench.colorCustomizations`.

### Panel usability

Deployment Details starts collapsed. Expand it to inspect the saved target. Long OCIDs are abbreviated; hover to see the full value. Use the Copy Function OCID or Copy Application OCID action beside the corresponding row (also available in its context menu).

After readiness is confirmed, Ready status shows how long ago it was checked; hover for the exact timestamp. Older saved statuses without a timestamp show “Last check time unknown” in Deployment Details. Times update when the tree is refreshed and do not imply continuous polling.

When Invoke Function uses a different target from deployment, its description names that target and its tooltip includes the full function OCID, profile, and region. OCI Disconnected shows “Click to connect”; OCI Connection Failed shows “Click to retry”. Connecting to OCI… and Retrying OCI connection… can be clicked to cancel. An empty panel shows “No functions found” and Create Python Function….

## Explorer context menu

Right-click `main.py` or a recognized function folder and open **OCI Functions Toolkit**:

```text
OCI Functions Toolkit
├── Build Deployment ZIP
├── Deploy
├── Invoke Function
└── Deploy and Invoke
```

A recognized function folder contains `main.py`. Recognition follows workspace folder changes and the creation or deletion of `main.py`; build, virtual environment, dependency, and Git folders are excluded. Other folders show only **Create Python Function** in the submenu. Other files do not show the submenu.

When disconnected, function targets show only **Build Deployment ZIP**, **Generate Deployment Command**, and **Generate Test Command**. Edit Request Payload and View Function Logs are not included in the Explorer menu. Target selection, defaults, ZIP cleanup, and connection management remain in the Functions panel and Command Palette. The submenu is available in trusted workspaces only.

## Command reference

Command Palette titles use the prefix **OCI Functions Toolkit:**. Availability below describes the exposed UI; Configure ZIP Cleanup is intentionally offered only inside the function's More Actions group.

| Command | Availability | Behavior |
| --- | --- | --- |
| **Create Python Function** | Both modes | Creates either template and its README and payload. |
| **Build Deployment ZIP** | Both modes | Packages local source and optional dependencies. |
| **Deploy** | Connected | Creates or updates a function; later runs reuse the saved target. |
| **Invoke Function** | Connected | Invokes deployed code and opens Test Results. May request an OCID or reviewed JSON when no saved target or payload is available. |
| **Deploy and Invoke** | Connected | Deploys and invokes using the saved deployment target and JSON, without input dialogs. |
| **View Function Logs** | Connected | Reads the selected invocation target's logs, falling back to the deployment target. |
| **New Function Defaults…** | Connected | Saves runtime, memory, and handler defaults for new functions. |
| **Deploy to Another Target…** | Connected | Selects another connection/target and deploys there. This action performs a deployment. |
| **Select Invocation Target…** | Connected | Selects a profile, region, application, and function for standalone Invoke Function without changing the deployment target. |
| **Configure ZIP Cleanup…** | Connected; More Actions only | Configures lifecycle cleanup for deployment ZIPs in the shared bucket. |
| **Edit Request Payload** | Both modes | Opens the preferred JSON payload, creating an inferred sample only when neither supported file exists. |
| **View OCI Connection Logs** | Failure, retry, or limited-access notice | Opens curated diagnostics in a text document without raw CLI output or credential values. |
| **Configure OCI Region…** | Connection failed | Saves the region for the workspace default connection and reconnects. |
| **Setup OCI CLI…** | Connection failed | Opens CLI setup, profile selection, and configuration editing. Available inside OCI Connection Failed, not More Actions. |
| **Check OCI Connection** | Both modes | Explicitly checks and reconnects the workspace's default OCI connection. |
| **Connect / Disconnect OCI** | Both modes | Toggles the default connection through the shared row, panel title button, or Command Palette. |
| **Copy Function OCID / Copy Application OCID** | Both modes; Deployment Details only | Copies the full saved identifier from the corresponding row. |
| **Refresh Functions** | Both modes | Refreshes discovered function folders and displayed local state; does not poll every deployed function for cloud status. |
| **Generate Deployment Command** | Disconnected | Copies a Cloud Shell create/update command using saved details or `REPLACE_…` placeholders. |
| **Generate Test Command** | Disconnected | Copies a Cloud Shell invocation with saved JSON or an inferred sample. |

## Connection errors

A failed check automatically expands **OCI Connection Failed** to show Setup OCI CLI… and View Logs. Each new failure reopens the group if you previously collapsed it. Click the connection label to retry.

```text
OCI FUNCTIONS TOOLKIT
├── OCI Connection Failed          Click to retry
│   ├── Setup OCI CLI…
│   └── View Logs
└── my-function                    Ready
    ├── Build Deployment ZIP
    ├── Deploy
    ├── Invoke Function
    ├── Deploy and Invoke
    ├── View Function Logs
    ├── Deployment Details
    └── More Actions
```

The example shows the failure group, which expands automatically on a connection failure. Error messages, profile, region, timestamps, and recommended actions are not displayed as tree rows or in the connection tooltip. **Setup OCI CLI…** is the single configuration entry. It is not duplicated under More Actions.

**View Logs** opens a plain-text connection diagnostic containing the explanation, profile, region, UTC check time, failed step, recognized code, and suggested next step. Raw CLI output, configuration contents, request data, keys, and tokens are omitted. **View Function Logs** remains under each function and reads invocation logs from OCI; it is separate from connection diagnostics.

During retry, the spinner shows **Retrying OCI connection…**. Expanding it offers View Logs for the previous failure while setup is hidden. A successful check clears the diagnostic and removes the children. Manual disconnection shows **OCI Disconnected** without setup or log children. Restricted-access responses retain **OCI Connected** with Limited access and a nested View Logs action. Background checks and failed manual checks do not repeatedly open error notifications.

## Setup OCI CLI

After a connection failure, expand **OCI Connection Failed** and select **Setup OCI CLI…**. The same command is available in the Command Palette. It stays hidden while connected, checking, or manually disconnected.

- **Set Up OCI CLI** launches `oci setup config` as an interactive task in a dedicated terminal. Its output stays visible after completion. Use the configuration location shown in the notification and follow the wizard: successful browser sign-in uploads the key automatically; manual setup requires a public-PEM upload.
- **Install OCI CLI** replaces setup when the executable is missing and opens [Oracle’s installation guide](https://docs.oracle.com/en-us/iaas/Content/API/SDKDocs/cliinstall.htm). Install on the extension host; for SSH or WSL, this is the remote environment. Reload VS Code or configure `ociFunctions.cliPath` if needed.
- **Select Existing Profile…** appears only when profiles exist in the effective configuration file. Selecting a profile saves it and its region as workspace defaults and reconnects automatically. Saved function targets keep their existing connections.
- **Open OCI Configuration** appears only when the effective file exists, normally `~/.oci/config`, respecting `OCI_CLI_CONFIG_FILE`. Use setup to create a missing file.

The configuration menu does not list Check Connection or Retry Connection. Connection checks remain available from the connection row, **More Actions → Check OCI Connection**, and existing notifications. Successful setup displays a conditional dialog: if you chose browser sign-in and it completed successfully, the public API key is already uploaded. If you chose manual setup, upload the generated **public PEM** to your user’s API Keys in OCI Console. Keep the private PEM local. After the key is uploaded, **wait 1–2 minutes before testing the connection**. The extension does not infer which setup path you used; the message describes both cases. The same instructions are logged in the **OCI Functions Toolkit** Output channel. **Open OCI Console** opens the Console only when clicked. No connection test starts automatically after setup. After waiting, click the connection row, run Check OCI Connection, or select the new profile to reconnect. Failed or canceled setup does not show the setup-completion dialog.

## OCI connection and saved targets

The extension uses your existing OCI CLI installation and configuration. Use **Setup OCI CLI…** to open installation guidance, launch OCI’s configuration wizard, select an existing profile, or edit the effective configuration file. The extension does not install the CLI or register API keys automatically. Configure `ociFunctions.cliPath`, `ociFunctions.profile`, and `ociFunctions.region` as needed.

The shared indicator shows **OCI Connected**, **Connecting to OCI…**, **Retrying OCI connection…**, **OCI Connection Failed**, or **OCI Disconnected** and checks the first workspace folder's default connection. Click it or the panel title connection button to connect or disconnect. Manual disconnection is remembered across settings changes and workspace reloads until you reconnect. Missing CLI, authentication failures, and network failures lead to disconnected mode; an operation-specific permission error does not by itself disconnect the workspace.

Deployment targets and selected connection details are saved per folder in VS Code workspace state. Later profile/region setting changes do not silently retarget a saved function. Use **Deploy to Another Target…** to choose and deploy elsewhere. A separate invocation target can be selected through **Select Invocation Target…**.

In disconnected mode, cloud execution actions are hidden. Build Deployment ZIP and the two Cloud Shell command generators appear directly under each function; Edit Request Payload and Check OCI Connection remain under More Actions. Create remains available through the Command Palette and Explorer context menu.

Generated commands use Cloud Shell's authentication, not local profile or key paths. Review placeholders and inferred sample values before running. Deployment commands reference an already-uploaded Object Storage ZIP; generating a command does not build or upload it. A generated test command includes its payload in the clipboard and Output channel.

## Test payloads and results

Payload selection is consistent across Invoke Function, Deploy and Invoke, Edit Request Payload, and Generate Test Command:

1. Prefer `test data.json` when it exists.
2. Otherwise use `test-request.json`, including the Basic authorizer sample.
3. Invoke Function and generated invocation commands reject invalid preferred JSON rather than falling back to another file. Edit Request Payload still opens that file so you can correct it.

Without either file, standalone Invoke Function can reuse the last successful request for the same target in memory. Otherwise it infers a sample from `main.py` and asks for review. Typed payloads are not automatically saved. Deploy and Invoke requires a saved file and does not use inference or a cached request. Edit Request Payload creates `test data.json` when neither file exists. Inference inspects Python syntax without executing application code.

Each invocation opens or updates a **Test Results** tab beside the editor with the target function, profile, region, completion time, elapsed CLI invocation time, and response or error details. Completion means the invocation command succeeded; inspect the response to verify application behavior. JSON is formatted without changing numeric values; text and empty responses are supported. Large responses have a shortened preview.

- **Copy Response** copies the full raw response.
- **Invoke Again** invokes the same function and connection using the latest payload. It does not redeploy local changes.
- **View Function Logs** uses the function and connection shown in that result, even if the separately selected invocation target later changes.

Responses remain in memory while the results tab is open and are not written to files or workspace state. Raw response timestamps are preserved. Displayed completion times follow the viewer's local locale and timezone; log timestamps use the extension host's local settings, which are the local computer's settings for local workspaces.

## Template information logging

Both Python starters include `ENABLE_INFO_LOGS = False` near the top of `main.py`. Set it to `True`, then rebuild and redeploy to enable stage-by-stage INFO logs. Set it back to `False` and redeploy to disable them. This switch controls informational logs only; existing authorizer error diagnostics remain enabled.

The default template logs invocation, request parsing, response preparation, and completion. The Basic Authorizer also logs header processing, configuration, Vault access, validation, and the authorization result. A credential mismatch produces:

```text
Authorization denied: supplied credentials did not match.
```

Stage messages do not contain payloads, authorization headers, usernames, passwords, secret values, or secret identifiers. Enable invocation logging on the OCI application to read them with **View Function Logs**. Updating the extension does not overwrite `main.py` in existing function folders; the logging helper is included in newly created functions.

## Function logs

**View Function Logs** fetches up to 100 recent entries for the selected function into **Output → OCI Function Logs**, newest first. Each click replaces the previous results and shows **Fetched at** and **Showing N log entries**. The default search window is the past 24 hours. The header identifies the function, OCI profile, region, and log compartment.

To check an invocation:

1. Run **Invoke Function**, then **View Function Logs**.
2. Check **Fetched at** to confirm when the search completed. Entry timestamps show when the function generated each message.
3. If only invocation start and completion messages appear, allow time for OCI to ingest application output, then click **View Function Logs** again. Stage messages can appear later even with the same invocation timestamp. This view refreshes on demand.
4. To enable template stage messages, set `ENABLE_INFO_LOGS = True` in `main.py`, rebuild, and redeploy. Both templates default to `False`.

If entries visible in OCI Console are missing, refresh the Console search and compare the function OCID, region, log compartment, and time window. Set `ociFunctions.logCompartmentId` when logs are stored in another compartment and `ociFunctions.logLookbackHours` for a 1–24 hour window. The 100-entry limit counts individual log events, including INFO messages, rather than function invocations; older events may fall outside the displayed results.

Enable invocation logging on the application and grant the selected OCI identity permission to read logs. The extension does not create logging resources or IAM policies. **View Logs** under **OCI Connection Failed** opens connection diagnostics; use **View Function Logs** for invocation output. See [Oracle's function logging guide](https://docs.oracle.com/en-us/iaas/Content/Functions/Tasks/functionsexportingfunctionlogfiles.htm).

## Create an application during Deploy

When creating a new function, the application picker includes **Create Application…**, even if no active applications exist:

1. Enter an application name; the suggestion is `<function-folder>-app`. The application uses the deployment compartment already selected.
2. Choose the compartment containing an **existing VCN**, then select that VCN. Choose a separate compartment for subnets if needed.
3. Select **1–3 existing, available subnets** in that VCN. Labels identify public/private and regional/availability-domain subnets.
4. Choose **x86** or **Arm**. The current packaging architecture is preferred. The dependency platform is remembered only for this function folder, with compatible custom platform settings respected.
5. Review the application, connection, network, subnets, and architecture, then select **Create Application**. Deployment continues only after the application becomes ACTIVE.

The wizard never creates or changes VCNs, subnets, routes, gateways, security rules, or IAM policies. Existing networking must already support Functions and the services your code uses. Network resources may be in a different compartment from the application. Manual OCID entry is available when resource lists are restricted; the selected VCN and subnets must still be readable so the extension can validate availability and VCN membership. If no suitable network exists, **Open OCI Console** opens the Console instead of provisioning one.

The created application is saved immediately for reuse. If readiness times out, packaging fails, or you cancel later function prompts, the application remains in OCI and is offered in the application picker on retry with the same connection and compartment. The extension does not automatically delete it or create a duplicate. Review OCI before retrying if creation failed without returning an application OCID. Application readiness uses `ociFunctions.readinessTimeoutSeconds` (300 seconds by default).

CLI permissions must allow application creation and reading/using the selected networking, in addition to deployment permissions. This wizard offers single-architecture applications only. See [Oracle’s application-creation guide](https://docs.oracle.com/en-us/iaas/Content/Functions/Tasks/functionscreatingapps-task.htm).

## Packaging and deployment

Build Deployment ZIP and Deploy use the bundled Python packager. Source goes under `function/` and dependencies under `python/` at the archive root. Staging directories are `build/archive/function/` and `build/archive/python/`; the output is `build/<folder-name>.zip`. Successful rebuilds replace the previous staging files and ZIP.

List third-party dependencies in `requirements.txt` beside `main.py`. Missing requirements skip dependency installation. The extension does not generate requirements. The managed runtime supplies the Python FDK, so it need not be packaged. Dependency wheels must match the selected Linux architecture and Python version, even when building on Windows or macOS.

To generate a dependency list manually, install pipreqs and run `pipreqs . --ignore .venv,venv,build`; review the result before packaging and remove `fdk` when relying on the managed runtime.

Deploy checks CLI archive support, validates the target, and rejects archives above 250 MiB. It reuses or creates a private Standard-tier bucket named `ocifunctions`, resolves the namespace, uploads a uniquely named ZIP under `oci-functions/`, verifies the uploaded object, and submits deployment. The bucket defaults to the function application compartment unless `ociFunctions.bucketCompartmentId` is set. The upload check validates CLI access; OCI separately enforces the application's permission to read the archive.

Applications can be created from the Deploy picker using existing networking. VCNs, subnets, routing, gateways, Vault secrets, API Gateway resources, invocation logging, and IAM policies must be prepared separately. Standalone Deploy reports submission. Invoke Function and Deploy and Invoke wait for successful deployment work requests and an ACTIVE function; failures or readiness timeouts prevent invocation.

## ZIP cleanup

While connected, use **More Actions → Configure ZIP Cleanup…**. **Keep indefinitely** disables only the extension's cleanup rule; **Delete after N days** sets an Object Storage lifecycle rule. The bucket must already exist.

The rule applies to all objects under `oci-functions/` in the deployment bucket, including existing and currently deployed ZIPs. Functions sharing the bucket share the policy. OCI deletes eligible objects asynchronously, including while VS Code is closed. Unrelated rules are preserved, and policy version checks protect against concurrent changes. Other lifecycle rules can still delete objects; changing the setting cannot restore deleted ZIPs.

Your CLI identity needs bucket/lifecycle-policy permissions, and Object Storage needs lifecycle deletion permissions. See [OCI lifecycle permissions](https://docs.oracle.com/en-us/iaas/Content/Object/Tasks/usinglifecyclepolicies.htm#Required_IAM_Policies).

## Requirements and settings

- VS Code 1.85+ in a trusted, non-virtual workspace.
- Python 3.10+ for packaging and inference; pip when installing dependencies.
- An authenticated OCI CLI with code-only archive support for cloud execution.
- An existing Functions application, or permission to create one using an existing VCN and subnets. Deployment, Object Storage, invocation, and optional logging or cleanup require their respective permissions.

For SSH and WSL workspaces, tools and credentials must be available on the extension host. Windows supports native OCI CLI executables; `.cmd`/`.bat` wrappers are resolved to a neighboring native executable when possible rather than run through a shell. Executable settings take paths without command-line arguments.

| Setting | Default | Purpose |
| --- | --- | --- |
| `ociFunctions.commandIconStyle` | `colored` | Bundled colored SVG icons. Set `theme` for native icons and command color customizations. |
| `ociFunctions.pythonPath` | Automatic | Python executable. Tries `python3`, then `python` on macOS/Linux; `py -3`, `python`, then `python3` on Windows. `py`/`py.exe` automatically gets `-3`. |
| `ociFunctions.pythonVersion` | `3.12` | Target Python version for dependency wheels. |
| `ociFunctions.pipPlatform` | `manylinux2014_x86_64` | Default Linux wheel platform. New application architecture is remembered per function folder; compatible custom platform settings are respected. |
| `ociFunctions.cliPath` | `oci` | OCI CLI executable path. |
| `ociFunctions.profile` | OCI defaults | Default connection profile; saved folder connections take precedence on reuse. |
| `ociFunctions.region` | OCI defaults | Default connection region; saved folder connections take precedence on reuse. |
| `ociFunctions.compartmentId` | Picker | Compartment for listing applications. |
| `ociFunctions.bucketCompartmentId` | Application compartment | Compartment for the deployment bucket. |
| `ociFunctions.apiTimeoutSeconds` | `300` | Maximum seconds per OCI CLI command, including retries, pagination, uploads, and invocation. A timeout stops local progress; check OCI before retrying because a cloud operation may still complete. Connection health checks keep their shorter timeout. |
| `ociFunctions.readinessTimeoutSeconds` | `300` | Maximum application-creation or function-readiness wait. |
| `ociFunctions.logCompartmentId` | Function compartment | Compartment to search for logs. |
| `ociFunctions.logLookbackHours` | `24` | Log search window, from 1 to 24 hours. |

See the [detailed user guide](docs/USER_GUIDE.md), [default template guide](docs/templates/default/README.txt), and [Basic authorizer guide](docs/templates/basic-auth-template/README.txt) for setup and troubleshooting.

## Icon colors on Windows

Install `oci-functions-toolkit-0.10.4.vsix` with **Extensions: Install from VSIX…**, then run **Developer: Reload Window**. Check that the installed extension version is 0.10.4 and `ociFunctions.commandIconStyle` is `colored` (the default). If you also use WSL, SSH, or a dev container, check the extension version in that environment.

The main Functions panel commands use packaged SVG files, so their colors do not depend on native ThemeIcon tinting. Light, dark, and high-contrast variants are included, and changing the color theme refreshes the panel. Deployment Details, More Actions, status indicators, and progress spinners keep their native icons. Set `ociFunctions.commandIconStyle` to `theme` to use native command glyphs and `ociFunctions.command*` color overrides. This setting affects the Functions panel, not Explorer context menu icons or title buttons.

## Basic authorizer configuration

Set `BASIC_AUTH_SECRET_OCID` in the deployed authorizer function configuration to the secret OCID, not the vault OCID. The secret must contain `username` and `password` fields.

## IAM Policies

Replace `test-comp` and the OCID placeholders with your resource compartments.
These policies supplement the permissions used by your local OCI CLI identity.

### 1. FunctionStorageAccessPolicy

Allows the Functions application to read deployment ZIPs. `test-comp` is the bucket compartment; `FUNCTION_COMPARTMENT_OCID` identifies the Functions application compartment.

```text
Allow any-user to read objects in compartment test-comp where all {request.principal.type = 'fnapp', request.principal.compartment.id = 'FUNCTION_COMPARTMENT_OCID', target.bucket.name = 'ocifunctions'}
```

### 2. FunctionSecretAccessPolicy

**Required only for the Basic authorizer template.** Here, `test-comp` contains the secret.

```text
Allow dynamic-group basic-auth-functions to read secret-bundles in compartment test-comp
```

**For custom identity domains**, use the domain-qualified group instead:

```text
Allow dynamic-group 'MinimalDomain'/'basic-auth-functions' to read secret-bundles in compartment test-comp
```

Replace `MinimalDomain` with your identity domain name.

### 3. ApigatewayFunctionAccessPolicy

**Required for API Gateway to invoke the function.** `test-comp` contains the function; `API_GATEWAY_COMPARTMENT_OCID` identifies the API Gateway compartment.

```text
Allow any-user to use functions-family in compartment test-comp where ALL {request.principal.type = 'ApiGateway', request.resource.compartment.id = 'API_GATEWAY_COMPARTMENT_OCID'}
```

## Dynamic Groups

**Required only for the Basic authorizer template.** Create **`basic-auth-functions`** in your identity domain:

```text
ALL {resource.type = 'fnfunc', resource.compartment.id = 'FUNCTION_COMPARTMENT_OCID'}
```

Use the deployed function's compartment OCID. The secret-access policy above grants this group permission to read secrets.
