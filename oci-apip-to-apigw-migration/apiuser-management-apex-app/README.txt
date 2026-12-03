APEX USER MANAGEMENT APP — INSTALLATION

Download/extract apex-user-management-app.zip and start with QUICKSTART.txt.
In this source checkout, the ZIP is apex-app/release/apex-user-management-app.zip.
The release directory is used only for APEX packages; the repository build/
directory belongs to the OCI function.

FILES IN THE RELEASE ZIP

ADB_ADMIN_setup.sql       Run as database ADMIN on the target ADB.
APEX_User_Manager.sql     Import into the target APEX workspace.
README.txt               These detailed instructions.
QUICKSTART.txt           Six-step installation guide.

SOURCE FILES (apex-app/)

APEX_User_Manager.sql              Maintained application export
ADB_ADMIN_setup.sql               Target database setup
page.html / static/                Home page HTML, JavaScript and CSS
packaging/SUPPORTING_OBJECTS_install.sql  Maintained backend installer
packaging/build_release.py         Release packager
release/                          Current deployment ZIP

WHAT IS AUTOMATED

The ADMIN script discovers the database schema mapped to APP_WORKSPACE.
It uses the schema actually mapped to that workspace; do not search/replace
schema names. It grants table/DBMS_CRYPTO access, assigns quota,
and records the approved initial APEX login WK_USER in an ADMIN-owned table.
The app checks that approval against trusted current workspace, application
alias, package owner and authenticated username. No numeric application ID or
manual INSERT into AUTH_USER_ADMIN_ACCESS is needed for the initial login.

The default workspace and APEX login match the requested installation:
  Workspace:             APP_WORKSPACE
  Initial APEX username: WK_USER
  Application alias:     API-USER-MANAGER
WK_USER is the APEX login, not the database parsing-schema name. If you deliberately
use a different workspace/account, change only l_workspace_name and
l_apex_username at the top of ADB_ADMIN_setup.sql. No password goes in a script.

FRESH INSTALLATION

1. CREATE THE WORKSPACE AND INITIAL APEX LOGIN
   On the target ADB, launch APEX Administration Services as database ADMIN.
   Create workspace APP_WORKSPACE. Choose a new database user or let APEX
   generate the schema automatically. Database ADMIN cannot be the
   workspace's parsing schema.
   Ensure an APEX workspace account named WK_USER exists and set its password
   through APEX's user-management flow. The ADMIN script validates this account
   before making setup changes. The script does not create/reset passwords.
   The target needs APEX 26.1.6 or a newer compatible release.

2. RUN ADB_ADMIN_setup.sql
   In Database Actions > SQL on the TARGET ADB, sign in as database ADMIN and
   run the script. It discovers the mapped schema and prints:
     Configured workspace
     Discovered parsing schema
     Approved initial APEX login
   Review the results and note the printed parsing schema for step 3.
   Use a dedicated database ADMIN SQL session and close it after setup. When
   the session has no previous APEX workspace, the script retains the target
   workspace context rather than attempting to reset it to invalid ID 0.
   It prepares ADMIN.AUTH_USERS (creates an empty table if missing), keeps
   existing API users/hashes, and adds optional notes and creation timestamps.
   The installation log explicitly reports either Created ADMIN.AUTH_USERS
   or Found existing ADMIN.AUTH_USERS. No sample API users are inserted.
   It does not copy API user records from another ADB.

   For a normal workspace with one schema, no schema configuration is required.
   If multiple schemas are mapped, setup STOPS before granting privileges.
   Set l_schema_override to the intended mapped schema only in that case.
   Re-running the script is supported. It updates the initial-login approval
   only for the selected workspace/application-alias/schema combination.

3. IMPORT THE APPLICATION AND SUPPORTING OBJECTS
   Sign in to workspace APP_WORKSPACE. App Builder > Import:
     File:           APEX_User_Manager.sql
     Parsing schema: the schema PRINTED by the ADMIN script
     Application ID: any available ID (no SQL edits needed)
     App alias:      keep API-USER-MANAGER
   Do not overwrite an unrelated existing application. Keep the alias unchanged
   for the default setup; if changing it, also update l_application_alias in
   the ADMIN script and rerun that script.
   Select Install Supporting Objects when prompted. Check the installation log:
   package compilation must succeed and password compatibility tests must pass.
   No separate backend, static-file upload, or admin approval INSERT is needed.

4. SIGN IN AND VERIFY
   Run the imported app and log in as APEX username WK_USER using its APEX
   password. The configured initial account is authorized automatically.
   Other workspace accounts do NOT receive access automatically.
   Test adding a disposable API user, editing notes, resetting its password,
   enabling/disabling it and deleting it. Notes are hidden by default.
   Existing creation dates remain Unknown; new users receive timestamps.
   Verify an unapproved account is denied and the same login in an unrelated
   app/workspace is not approved by this application's bootstrap configuration.

5. CHECK PRODUCTION SETTINGS
   Require HTTPS and secure authentication cookies, enable session state
   protection, and disable application debugging/end-user debug access before
   entering production passwords. The exported developer-toolbar availability
   setting can be changed to Available under Application Definition.
   Configure the OCI authorizer's DSN, database-login secret and network access
   separately if it should authenticate against this target ADB. Moving APEX
   does not switch the function's database or copy its API users. Bypass API
   Gateway authorizer caching while verifying credential/status changes.

AUTHORIZATION DETAILS

The initial account is approved in ADMIN.AUTH_USER_MANAGER_BOOTSTRAP, scoped
by workspace ID, application alias, parsing schema and APEX username. Runtime
has SELECT permission only on this table. Authentication must succeed before
this approval can authorize access. There is no first-visitor/admin takeover,
no permission for all workspace users, and no database ADMIN login to the app.

AUTH_USER_ADMIN_ACCESS remains available for additional explicitly approved
accounts, scoped by workspace and numeric application ID. The initial account
need not appear in that table. To revoke initial-account access, database ADMIN
must remove its matching bootstrap row (and any separately granted access row)
and commit; deleting only an AUTH_USER_ADMIN_ACCESS row will not remove the
bootstrap approval. Authorization is evaluated on each request.

The ADMIN script's DDL commits independently. Inspect all errors before moving
on. If a previous import failed on missing tables/DBMS_CRYPTO, run this updated
ADMIN script first, then reinstall Supporting Objects using the updated app
export. Do not assume that importing the old export installs this change.

RELEASE NOTES AND VERIFICATION LIMITS

Based on the supplied real application 100 export from APEX 26.1.6. Only the
embedded Supporting Objects SQL was refreshed for schema discovery/initial
account approval. Pages, authentication/authorization metadata, icons, static
assets and component IDs are retained from the real export.
APEX_User_Manager.sql is the single maintained export; the packaging tool
refreshes only its embedded backend when rebuilding.

Local packaging and UI tests are provided in the repository. They validate
payload round-tripping, preserved app metadata/assets, package contents and UI
behavior; they do not compile PL/SQL or emulate OCI/APEX security APIs. A live
fresh-target installation and login must still be verified on your ADB.

MAINTAINING THE SOURCE APP

From the repository root, rebuild the release with:
  python3 -B apex-app/packaging/build_release.py apex-app/APEX_User_Manager.sql
Run local checks with:
  python3 -B -m unittest discover -s tests -v
  node --test tests/apex_ui.test.cjs

See packaging/README.txt to keep the source app's Supporting Objects aligned
before exporting future versions. Do not replace the updated backend with the
old source installer. The final release ZIP contains only the two SQL files
and the README/QUICKSTART documents. HTML, static assets and packaging code
are maintained source files and are not separately required for installation.

Oracle APIs used for workspace schema discovery and runtime application alias:
https://docs.oracle.com/en/database/oracle/apex/26.1/aeapi/GET_SCHEMAS-Function.html
https://docs.oracle.com/en/database/oracle/apex/26.1/htmdb/using-available-built-in-substitution-strings.html
