#!/usr/bin/env python3
"""Refresh the embedded backend in a genuine APEX export and package the release."""
import argparse
from pathlib import Path
import re
import zipfile


def supporting_script_text(source: str) -> str:
    """Read exported string fragments as data, without evaluating SQL."""
    scripts = []
    for section in re.finditer(
        r'prompt --application/deployment/install/[^\n]*\n(.*?)(?=\nprompt --|\Z)',
        source, re.DOTALL | re.IGNORECASE,
    ):
        fragments = []
        for assignment in re.finditer(
            r"g_varchar2_table\((\d+)\)\s*:=\s*((?:'(?:''|[^'])*'|[^';])+);",
            section.group(1), re.DOTALL | re.IGNORECASE,
        ):
            expression = assignment.group(2)
            parts = []
            position = 0
            token = re.compile(r"'((?:''|[^'])*)'|(wwv_flow\.LF)|(\|\||\s+)", re.IGNORECASE)
            while position < len(expression):
                match = token.match(expression, position)
                if match is None:
                    raise ValueError('Unsupported supporting-script export encoding; inspect the SQL export.')
                if match.group(1) is not None:
                    parts.append(match.group(1).replace("''", "'"))
                elif match.group(2):
                    parts.append('\n')
                position = match.end()
            fragments.append((int(assignment.group(1)), ''.join(parts)))
        if fragments:
            if [index for index, _ in fragments] != list(range(1, len(fragments) + 1)):
                raise ValueError('Supporting-script export has missing or unordered fragments.')
            scripts.append(''.join(text for _, text in fragments))
    return '\n'.join(scripts)


def embed_backend(source: str, backend: str) -> str:
    """Replace only the marked installer's string payload; retain app metadata."""
    sections = list(re.finditer(
        r'prompt --application/deployment/install/[^\n]*\n(.*?)(?=\nprompt --|\Z)',
        source, re.DOTALL | re.IGNORECASE,
    ))
    targets = [section for section in sections if re.search(
        r'APEX_USER_MANAGER_SUPPORTING_OBJECTS_V\d+', supporting_script_text(section.group(0)))]
    if len(targets) != 1:
        raise ValueError('Expected exactly one marked backend installation script in the real export.')
    target = targets[0]
    block = target.group(0)
    payload = re.search(
        r'(wwv_flow_imp\.g_varchar2_table\s*:=\s*wwv_flow_imp\.empty_varchar2_table;\s*)'
        r'(.*?)(?=wwv_flow_imp_shared\.create_install_script\s*\()',
        block, re.DOTALL | re.IGNORECASE,
    )
    if payload is None:
        raise ValueError('Unsupported installation-script export format; refresh the source APEX export.')
    assignments = []
    for index, offset in enumerate(range(0, len(backend), 1000), 1):
        chunk = backend[offset:offset + 1000]
        expression = '||wwv_flow.LF||\n'.join(
            "'" + line.replace("'", "''") + "'" for line in chunk.split('\n'))
        assignments.append(f'wwv_flow_imp.g_varchar2_table({index}) := {expression};\n')
    updated = block[:payload.start(2)] + ''.join(assignments) + block[payload.end(2):]
    return source[:target.start()] + updated + source[target.end():]


def validate_export(source: str) -> None:
    searchable = source + '\n' + supporting_script_text(source)
    checks = (
        (r'wwv_flow_(?:imp|api)\.import_begin\s*\(', 'an APEX import header'),
        (r'(?:wwv_flow_(?:imp|api)|wwv_imp_workspace)\.create_flow\s*\(', 'the application definition'),
        (r'wwv_flow_(?:imp_shared|api)\.create_install_script\s*\(', 'Supporting Objects installation scripts'),
        (r'APEX_USER_MANAGER_SUPPORTING_OBJECTS_V\d+', 'the supplied backend installer marker'),
        (r'create(?:\s|\W)+or(?:\s|\W)+replace(?:\s|\W)+package(?:\s|\W)+body(?:\s|\W)+auth_user_admin', 'the backend package body'),
        (r'AUTH_USERS_API', 'the management callback'),
        (r'ADMIN_ACCESS', 'the management authorization scheme'),
        (r'user-admin\.js', 'the management JavaScript file'),
        (r'user-admin\.css', 'the management stylesheet'),
    )
    for pattern, label in checks:
        if not re.search(pattern, searchable, re.IGNORECASE):
            raise ValueError(f'Export is missing {label}. See packaging/README.txt before exporting again.')


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('export', type=Path, help='Real single-file SQL export downloaded from App Builder')
    parser.add_argument('--output', type=Path, default=root / 'release/apex-user-management-app.zip')
    args = parser.parse_args()
    source_bytes = args.export.read_bytes()
    try:
        source = source_bytes.decode('utf-8-sig')
        validate_export(source)
        backend = (root / 'packaging/SUPPORTING_OBJECTS_install.sql').read_text()
        source = embed_backend(source, backend)
        validate_export(source)
    except (ValueError, UnicodeError) as exc:
        parser.error(str(exc))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(args.output, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.write(root / 'ADB_ADMIN_setup.sql', 'ADB_ADMIN_setup.sql')
        # Preserve all APEX-generated metadata/assets; refresh only backend SQL.
        archive.writestr('APEX_User_Manager.sql', source.encode('utf-8'))
        archive.write(root / 'README.txt', 'README.txt')
        archive.write(root / 'QUICKSTART.txt', 'QUICKSTART.txt')
    print(f'Created {args.output}. Test import into a disposable target workspace before deployment.')


if __name__ == '__main__':
    main()
