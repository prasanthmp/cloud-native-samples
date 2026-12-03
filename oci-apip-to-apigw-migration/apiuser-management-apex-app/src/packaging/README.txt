MAINTAINING THE TWO-FILE APEX RELEASE

APEX_User_Manager.sql is the single maintained application export. It retains
the supplied app's metadata/pages/assets; the packager updates ONLY the marked
Supporting Objects installer from SUPPORTING_OBJECTS_install.sql.

BUILD

From the repository root:
  python3 -B apex-app/packaging/build_release.py apex-app/APEX_User_Manager.sql
Output: apex-app/release/apex-user-management-app.zip
The default output is anchored to the application folder regardless of the
current working directory. APEX releases do not use the repository build/ folder.

The packager reads SUPPORTING_OBJECTS_install.sql and replaces the marked
backend SQL payload in memory. It never executes SQL. It validates the required
export structure and writes exactly four release files:
  ADB_ADMIN_setup.sql
  APEX_User_Manager.sql
  README.txt
  QUICKSTART.txt
All SQL string fragments are escaped; no dynamic evaluation of export text is
used. Existing application component IDs and non-backend content are retained.

VERIFY THE RELEASE

From the repository root:
  python3 -B -m unittest tests/test_apex_packaging.py
  node --test tests/apex_ui.test.cjs
The packaging checks validate the real export, backend round-trip, metadata
preservation, ZIP contents and invalid-input rejection. UI checks use stubs.
These checks do not run SQL against ADB or test a live APEX import.

MAINTAIN THE WORKING SOURCE APPLICATION

1. Open the real source application > Supporting Objects > Installation Scripts.
2. Replace API User Manager Backend with SUPPORTING_OBJECTS_install.sql.
3. Run the UPDATED ADB_ADMIN_setup.sql on the source ADB first if installing
   this backend there. It must create the bootstrap table and read grant before
   the package is compiled. The workspace/account defaults can be adjusted at
   the top; the parsing schema is discovered automatically.
4. Keep Oracle APEX Accounts authentication and ADMIN_ACCESS with No Caching.
5. Keep app alias API-USER-MANAGER unless also changing the ADMIN configuration.
6. If changing page.html, static assets or icons, apply them to the working
   source app too. The packager updates only backend SQL; it does not inject
   loose HTML, JavaScript or CSS files into the application export.
7. Export one SQL file with Supporting Object Definitions = Yes. Replace the
   maintained ../APEX_User_Manager.sql with that real export for future releases.
8. Rebuild and test on a fresh target using ../README.txt.

The automatic initial login is the specific APEX account preapproved by the
ADMIN script, not whichever person imports the app or signs in first.
Do not seed source-workspace numeric IDs/user passwords or grant all users
access. Explicit additional accounts still use AUTH_USER_ADMIN_ACCESS.

The build checks are local. They do not substitute for Oracle compilation,
Supporting Objects installation, metadata/API permissions, or login testing
on the actual target ADB. No source or target app is deployed by this tool.
