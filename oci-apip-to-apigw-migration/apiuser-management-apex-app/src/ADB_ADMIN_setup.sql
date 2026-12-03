-- Run on the TARGET ADB as database ADMIN AFTER creating the APEX workspace.
-- No schema name or numeric application ID needs to be entered.
-- Defaults match the requested workspace and APEX login; change ONLY these
-- two configuration values if your workspace/account names are different.
-- Does not create accounts, change passwords or grant access to every user.
-- Checks ADMIN.AUTH_USERS in this target ADB, creates it if absent, and
-- preserves its rows if it already exists. No sample API users are inserted.

declare
    l_workspace_name varchar2(255) := 'APP_WORKSPACE';
    l_apex_username varchar2(255) := 'WK_USER';
    l_application_alias constant varchar2(255) := 'API-USER-MANAGER';
    -- Leave NULL for normal one-schema workspaces. If multiple schemas are
    -- mapped, explicitly select one of those schemas here before running.
    l_schema_override varchar2(128) := null;
    l_workspace_id number;
    l_schema_list varchar2(32767);
    l_schema_name varchar2(128);
    l_quoted_schema varchar2(261);
    l_previous_workspace_id number;
    l_user_id number;
    l_count pls_integer;

    procedure restore_workspace_context is
    begin
        -- No-workspace ADMIN sessions return NULL/0. APEX 26.1 rejects 0 as
        -- a target workspace, so restore only a previous real workspace.
        -- With no previous workspace, retain the validated target context
        -- until this dedicated Database Actions SQL session is closed.
        if l_previous_workspace_id > 0
           and l_previous_workspace_id != l_workspace_id then
            apex_util.set_security_group_id(p_security_group_id => l_previous_workspace_id);
        end if;
    end;
begin
    if sys_context('USERENV', 'CURRENT_SCHEMA') != 'ADMIN'
       or sys_context('USERENV', 'SESSION_USER') != 'ADMIN' then
        raise_application_error(-20021, 'Run this script signed in as database ADMIN with current schema ADMIN.');
    end if;
    l_workspace_name := upper(trim(l_workspace_name));
    l_apex_username := upper(trim(l_apex_username));
    if l_workspace_name is null or l_apex_username is null then
        raise_application_error(-20023, 'Workspace name and initial APEX username are required.');
    end if;
    l_workspace_id := apex_util.find_security_group_id(p_workspace => l_workspace_name);
    if l_workspace_id is null or l_workspace_id = 0 then
        raise_application_error(-20023, 'Workspace not found. Create the target APEX workspace first.');
    end if;
    l_schema_list := replace(apex_instance_admin.get_schemas(p_workspace => l_workspace_name), ' ', '');
    if l_schema_list is null then
        raise_application_error(-20023, 'The workspace has no mapped database schema.');
    end if;
    if l_schema_override is null then
        if instr(l_schema_list, ',') > 0 then
            raise_application_error(-20023, 'Multiple schemas are mapped. Set l_schema_override to the intended parsing schema.');
        end if;
        l_schema_name := l_schema_list;
    else
        l_schema_name := upper(trim(l_schema_override));
        if instr(',' || l_schema_list || ',', ',' || l_schema_name || ',') = 0 then
            raise_application_error(-20023, 'The selected schema is not mapped to the target workspace.');
        end if;
    end if;
    -- Validate and quote an EXISTING schema before constructing privileged DDL.
    l_schema_name := dbms_assert.schema_name(l_schema_name);
    l_quoted_schema := dbms_assert.enquote_name(l_schema_name, false);
    if l_schema_name = 'ADMIN' then
        raise_application_error(-20023, 'Choose a workspace schema other than database ADMIN.');
    end if;

    -- Verify the named native APEX account in the intended workspace before
    -- changing grants. Restore a valid previous context on success/failure.
    l_previous_workspace_id := apex_custom_auth.get_security_group_id;
    begin
        apex_util.set_security_group_id(p_security_group_id => l_workspace_id);
        l_user_id := apex_util.get_user_id(p_username => l_apex_username);
        restore_workspace_context;
    exception
        when no_data_found then
            restore_workspace_context;
            raise_application_error(-20023, 'Cannot find the initial APEX account in the workspace. Create that account or correct l_apex_username.');
        when others then
            restore_workspace_context;
            -- Preserve the actual APEX error instead of masking it as a
            -- missing account or triggering a second invalid-context error.
            raise;
    end;
    if l_user_id is null or l_user_id <= 0 then
        raise_application_error(-20023, 'Create the initial APEX account in the workspace before running setup.');
    end if;

    select count(*) into l_count from user_tables where table_name = 'AUTH_USERS';
    if l_count = 0 then
        execute immediate 'create table ADMIN.auth_users (
            username varchar2(256 char) primary key,
            password_salt raw(16) not null,
            password_hash raw(32) not null,
            notes varchar2(2000 char),
            created_at timestamp with time zone default systimestamp,
            enabled number(1) default 1 not null check (enabled in (0,1))
        )';
        dbms_output.put_line('Created ADMIN.AUTH_USERS: the target table did not exist.');
    else
        dbms_output.put_line('Found existing ADMIN.AUTH_USERS: preserving all users and password hashes.');
    end if;
    select count(*) into l_count from user_tab_columns
    where table_name = 'AUTH_USERS' and column_name = 'NOTES';
    if l_count = 0 then
        execute immediate 'alter table auth_users add (notes varchar2(2000 char))';
    end if;
    select count(*) into l_count from user_tab_columns
    where table_name = 'AUTH_USERS' and column_name = 'CREATED_AT';
    if l_count = 0 then
        -- Do not invent historical creation dates for existing API users.
        execute immediate 'alter table auth_users add (created_at timestamp with time zone)';
    end if;
    execute immediate 'alter table auth_users modify (created_at default systimestamp)';

    select count(*) into l_count from user_tables
    where table_name = 'AUTH_USER_MANAGER_BOOTSTRAP';
    if l_count = 0 then
        execute immediate 'create table auth_user_manager_bootstrap (
            workspace_id number not null,
            application_alias varchar2(255 char) not null,
            parsing_schema varchar2(128 char) not null,
            apex_username varchar2(255 char) not null,
            constraint auth_user_mgr_bootstrap_pk primary key
                (workspace_id, application_alias, parsing_schema)
        )';
    end if;
    execute immediate 'grant select, insert, update, delete on ADMIN.AUTH_USERS to ' || l_quoted_schema;
    execute immediate 'grant execute on SYS.DBMS_CRYPTO to ' || l_quoted_schema;
    execute immediate 'grant select on ADMIN.AUTH_USER_MANAGER_BOOTSTRAP to ' || l_quoted_schema;
    execute immediate 'alter user ' || l_quoted_schema || ' quota 100M on DATA';

    -- Bind configuration VALUES, never concatenate usernames/workspace values.
    -- Re-running setup updates only this workspace/app/schema's initial login.
    execute immediate 'merge into ADMIN.AUTH_USER_MANAGER_BOOTSTRAP target
        using (select :workspace_id workspace_id, :app_alias application_alias,
                      :schema_name parsing_schema, :username apex_username from dual) source
        on (target.workspace_id = source.workspace_id
            and target.application_alias = source.application_alias
            and target.parsing_schema = source.parsing_schema)
        when matched then update set target.apex_username = source.apex_username
        when not matched then insert
            (workspace_id, application_alias, parsing_schema, apex_username)
        values (source.workspace_id, source.application_alias, source.parsing_schema, source.apex_username)'
    using l_workspace_id, l_application_alias, l_schema_name, l_apex_username;
    commit;
    dbms_output.put_line('Configured workspace: ' || l_workspace_name);
    dbms_output.put_line('Discovered parsing schema: ' || l_schema_name);
    dbms_output.put_line('Approved initial APEX login: ' || l_apex_username);
    dbms_output.put_line('Import the app using that parsing schema. No manual access-table INSERT is needed.');
end;
/
