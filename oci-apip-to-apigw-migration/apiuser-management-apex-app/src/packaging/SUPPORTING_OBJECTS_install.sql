-- APEX_USER_MANAGER_SUPPORTING_OBJECTS_V2
-- Add as the source app's Supporting Objects > Installation Scripts entry.
-- The APEX import wizard executes this as the selected parsing schema.
-- Run ADB_ADMIN_setup.sql on the target ADB before importing the application.
-- Preserves existing admin approvals, audit records and API user credentials.
-- The initial login is approved by the target ADMIN script, not by the export.
-- No source-workspace usernames or numeric app IDs are copied into approvals.
-- Uses ADMIN.AUTH_USERS through a private synonym; adjust for another owner.

CREATE OR REPLACE SYNONYM auth_users FOR ADMIN.AUTH_USERS;

declare
    l_count pls_integer;
begin
    select count(*) into l_count from user_tables where table_name = 'AUTH_USER_ADMIN_ACCESS';
    if l_count = 0 then
        execute immediate q'~create table auth_user_admin_access (
    workspace_id number not null,
    application_id number not null,
    apex_username varchar2(255 char) not null,
    constraint auth_user_admin_access_pk primary key
        (workspace_id, application_id, apex_username),
    constraint auth_user_admin_upper_ck check (apex_username = upper(apex_username))
)~';
    end if;
end;
/

declare
    l_count pls_integer;
begin
    select count(*) into l_count from user_tables where table_name = 'AUTH_USER_ADMIN_AUDIT';
    if l_count = 0 then
        execute immediate q'~create table auth_user_admin_audit (
    event_id number generated always as identity primary key,
    occurred_at timestamp with time zone default systimestamp not null,
    workspace_id number not null,
    application_id number not null,
    actor varchar2(255 char) not null,
    action varchar2(30 char) not null,
    target_username varchar2(256 char) not null
)~';
    end if;
end;
/

create or replace view auth_user_admin_list as
select username, enabled, notes, created_at,
       case when enabled = 1 then 'Enabled' else 'Disabled' end as account_status
from auth_users;

create or replace package auth_user_admin authid definer as
    function is_admin return boolean;
    -- Internal compatibility check; accepts synthetic test inputs, reads no users.
    function derive_password(p_password varchar2, p_salt raw) return raw;
    -- Call from the authenticated APEX on-demand process AUTH_USERS_API only.
    procedure ajax;
end auth_user_admin;
/

create or replace package body auth_user_admin as
    function is_admin return boolean is
        l_count pls_integer;
    begin
        if not apex_authentication.is_authenticated then
            return false;
        end if;
        select count(*) into l_count
        from auth_user_admin_access
        where workspace_id = apex_custom_auth.get_security_group_id
          and application_id = apex_application.g_flow_id
          and apex_username = upper(apex_application.g_user);
        if l_count = 1 then
            return true;
        end if;
        -- Target ADMIN approved this exact native APEX login. Use trusted APEX
        -- runtime context, never caller-supplied workspace IDs/app IDs/usernames.
        -- This is read-only: authorization never inserts records or commits.
        select count(*) into l_count
        from ADMIN.AUTH_USER_MANAGER_BOOTSTRAP
        where workspace_id = apex_custom_auth.get_security_group_id
          and application_alias = upper(v('APP_ALIAS'))
          and parsing_schema = sys_context('USERENV', 'CURRENT_USER')
          and apex_username = upper(apex_application.g_user);
        return l_count = 1;
    end;

    procedure assert_admin is
    begin
        if not is_admin then
            raise_application_error(-20001, 'Access denied. Ask the application owner to approve your APEX account.');
        end if;
    end;

    function derive_password(p_password varchar2, p_salt raw) return raw is
        l_key raw(32767);
        l_u raw(32);
        l_result raw(32);
    begin
        l_key := utl_i18n.string_to_raw(p_password, 'AL32UTF8');
        if l_key is null or utl_raw.length(l_key) > 4096 then
            raise_application_error(-20002, 'Enter a nonempty password of at most 4096 UTF-8 bytes.');
        end if;
        if p_salt is null or utl_raw.length(p_salt) != 16 then
            raise_application_error(-20002, 'Password salt must be 16 bytes.');
        end if;
        -- HMAC-SHA256 normalizes keys longer than its 64-byte block size.
        if utl_raw.length(l_key) > 64 then
            l_key := dbms_crypto.hash(l_key, dbms_crypto.hash_sh256);
        end if;
        -- RFC 8018 PBKDF2, one 32-byte output block. INT(1) is big-endian.
        l_u := dbms_crypto.mac(
            src => utl_raw.concat(p_salt, hextoraw('00000001')),
            typ => dbms_crypto.hmac_sh256,
            key => l_key
        );
        l_result := l_u;
        for i in 2 .. 600000 loop
            l_u := dbms_crypto.mac(
                src => l_u, typ => dbms_crypto.hmac_sh256, key => l_key
            );
            l_result := utl_raw.bit_xor(l_result, l_u);
        end loop;
        return l_result;
    end;

    procedure audit_change(p_action varchar2, p_username varchar2) is
    begin
        insert into auth_user_admin_audit
            (workspace_id, application_id, actor, action, target_username)
        values
            (apex_custom_auth.get_security_group_id, apex_application.g_flow_id,
             apex_application.g_user, p_action, p_username);
    end;

    procedure ajax is
        l_values apex_json.t_values;
        l_action varchar2(30);
        l_username varchar2(32767);
        l_password varchar2(32767);
        l_enabled number;
        l_notes varchar2(32767);
        l_salt raw(16);
        l_hash raw(32);
        l_message varchar2(1000);
        l_error varchar2(1000);
        l_code number;
    begin
        savepoint auth_admin_request;
        assert_admin;
        l_action := apex_application.g_x01;
        if l_action = 'list' then
            apex_json.open_object;
            apex_json.write('ok', true);
            apex_json.open_array('users');
            for r in (select username, enabled, notes, created_at, account_status from auth_user_admin_list order by username) loop
                apex_json.open_object;
                apex_json.write('username', r.username);
                apex_json.write('enabled', r.enabled);
                apex_json.write('status', r.account_status);
                apex_json.write('notes', r.notes);
                apex_json.write('created_at', to_char(sys_extract_utc(r.created_at),
                    'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"')); 
                apex_json.close_object;
            end loop;
            apex_json.close_array;
            apex_json.close_object;
            return;
        end if;

        if l_action is null or l_action not in ('add', 'reset_password', 'set_enabled', 'update_notes', 'delete') then
            raise_application_error(-20002, 'Unknown user-management action. Refresh the page and retry.');
        end if;
        apex_json.parse(p_values => l_values, p_source => apex_application.g_x02);
        l_username := apex_json.get_varchar2(p_path => 'username', p_values => l_values);
        if l_username is null or length(l_username) > 256 or instr(l_username, ':') > 0 then
            raise_application_error(-20002, 'Enter a username of 1 to 256 characters without a colon. Usernames are case sensitive.');
        end if;

        if l_action in ('add', 'update_notes') then
            l_notes := apex_json.get_varchar2(p_path => 'notes', p_values => l_values);
            if length(l_notes) > 2000 then
                raise_application_error(-20002, 'Notes must be at most 2000 characters.');
            end if;
        end if;

        if l_action in ('add', 'reset_password') then
            l_password := apex_json.get_varchar2(p_path => 'password', p_values => l_values);
            l_salt := dbms_crypto.randombytes(16);
            l_hash := derive_password(l_password, l_salt);
            l_password := null;
        end if;
        if l_action in ('add', 'set_enabled') then
            l_enabled := apex_json.get_number(p_path => 'enabled', p_values => l_values);
            if l_enabled is null or l_enabled not in (0, 1) then
                raise_application_error(-20002, 'Choose Enabled or Disabled.');
            end if;
        end if;

        case l_action
            when 'add' then
                insert into auth_users (username, password_salt, password_hash, enabled, notes)
                values (l_username, l_salt, l_hash, l_enabled, l_notes);
                l_message := 'User added.';
            when 'reset_password' then
                update auth_users set password_salt = l_salt, password_hash = l_hash
                where username = l_username;
                if sql%rowcount = 0 then
                    raise_application_error(-20003, 'User no longer exists. Refresh the list.');
                end if;
                l_message := 'Password updated. Account status was preserved.';
            when 'set_enabled' then
                update auth_users set enabled = l_enabled where username = l_username;
                if sql%rowcount = 0 then
                    raise_application_error(-20003, 'User no longer exists. Refresh the list.');
                end if;
                l_message := 'Account status updated.';
            when 'update_notes' then
                update auth_users set notes = l_notes where username = l_username;
                if sql%rowcount = 0 then
                    raise_application_error(-20003, 'User no longer exists. Refresh the list.');
                end if;
                l_message := 'Notes updated.';
            when 'delete' then
                delete from auth_users where username = l_username;
                if sql%rowcount = 0 then
                    raise_application_error(-20003, 'User no longer exists. Refresh the list.');
                end if;
                l_message := 'User deleted.';
        end case;
        audit_change(l_action, l_username);
        commit;
        apex_json.open_object;
        apex_json.write('ok', true);
        apex_json.write('message', l_message);
        apex_json.close_object;
    exception
        when others then
            l_code := sqlcode;
            if l_code in (-20001, -20002, -20003) then
                -- Only our fixed validation messages, never database exception text.
                l_error := substr(sqlerrm, 12);
            elsif l_code = -1 then
                l_error := 'This username already exists. Choose a different username or update its password.';
            else
                l_error := 'The request failed. Ask the application owner to check package compilation, DBMS_CRYPTO access and the table schema.';
            end if;
            rollback to auth_admin_request;
            apex_json.open_object;
            apex_json.write('ok', false);
            apex_json.write('message', l_error);
            apex_json.close_object;
    end;
end auth_user_admin;
/

-- Stop here if either object has compilation errors.
select name, type, line, position, text
from user_errors
where name = 'AUTH_USER_ADMIN'
order by sequence;

declare
    l_count pls_integer;
begin
    select count(*) into l_count from user_errors
    where name = 'AUTH_USER_ADMIN' and attribute = 'ERROR';
    if l_count > 0 then
        raise_application_error(-20022, 'AUTH_USER_ADMIN has compilation errors. Review USER_ERRORS before continuing.');
    end if;
end;
/

-- Run in the mapped parsing schema (SQL Workshop > SQL Scripts).
-- Uses synthetic passwords only; does not change AUTH_USERS.
-- Expected hashes were independently generated with Python hashlib.pbkdf2_hmac.
declare
    l_salt raw(16) := hextoraw('00112233445566778899aabbccddeeff');
    procedure check_vector(p_password varchar2, p_expected varchar2) is
        l_actual raw(32);
    begin
        l_actual := auth_user_admin.derive_password(p_password, l_salt);
        if l_actual is null or l_actual != hextoraw(p_expected) then
            raise_application_error(-20010, 'PBKDF2 compatibility check failed. Do not use the app until resolved.');
        end if;
    end;
begin
    check_vector('APEX-test-password#',
        '848f31ac00128211d4b8b73d4b9707a222f170b41496ec86ccab3b5a7100798d');
    check_vector(unistr('p\00E4ssw\00F6rd-\D83D\DD12#'),
        '7f38b3bb95269b8391e1612d2794c9df51e13896fd1be23c2069ac2b852c95c1');
    check_vector(rpad('x', 100, 'x'),
        '4043a6519263dc7498444004082020511660981443fbf8b095eabe1d7118f8da');
    dbms_output.put_line('PASS: ASCII, Unicode and long passwords match the Python authorizer.');
end;
/
