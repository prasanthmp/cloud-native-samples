#!/usr/bin/env bash
set -euo pipefail

if [[ $# -eq 0 || "${1:-}" == --help || "${1:-}" == -h ]]; then
  echo "Usage: $0 <function-directory> [--no-local-scripts] [--basic-authorizer]"
  echo "Scaffold a local Python OCI code-only function (does not deploy)."
  exit 0
fi
include_local_script=1
basic_authorizer=0
target="$1"
shift
for option in "$@"; do
  case "$option" in
    --no-local-scripts) include_local_script=0 ;;
    --basic-authorizer) basic_authorizer=1 ;;
    *) echo "Unknown option: $option" >&2; exit 1 ;;
  esac
done
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -e "$target" ]]; then
  echo "Refusing to overwrite existing path: $target" >&2
  exit 1
fi
mkdir -p "$target/build/archive/function" "$target/build/archive/python"
if [[ "$basic_authorizer" -eq 1 ]]; then
  cp "$script_dir/basic-auth-template.py" "$target/main.py"
  cp "$script_dir/templates/basic-auth-template/requirements.txt" "$target/requirements.txt"
  cp "$script_dir/templates/basic-auth-template/test-request.json" "$target/test-request.json"
else
cat > "$target/main.py" <<'PY'
import io
import json

from fdk import response


def handler(ctx, data: io.BytesIO = None):
    payload = json.loads(data.getvalue()) if data and data.getvalue() else {}
    return response.Response(
        ctx,
        response_data=json.dumps({"message": f"Hello, {payload.get('name', 'World')}!"}),
        headers={"Content-Type": "application/json"},
    )
PY
cat > "$target/test data.json" <<'JSON'
{"name":"Oracle cloud"}
JSON
fi
if [[ "$include_local_script" -eq 1 ]]; then
  cp "$script_dir/generatezip.sh" "$target/generatezip.sh"
  chmod +x "$target/generatezip.sh"
fi
if [[ "$basic_authorizer" -eq 1 ]]; then
  cp "$script_dir/templates/basic-auth-template/README.txt" "$target/README.txt"
else
  cp "$script_dir/templates/default/README.txt" "$target/README.txt"
fi
if [[ "$include_local_script" -eq 1 ]]; then
  cat >> "$target/README.txt" <<'DOC'

Terminal packaging
------------------
Run ./generatezip.sh from this folder to build the ZIP. Set PYTHON_VERSION and
PIP_PLATFORM to match the deployed Python runtime and Linux architecture.
DOC
  printf 'Created %s\nBuild: cd "%s" && ./generatezip.sh\n' "$target" "$target"
else
  printf 'Created %s\nBuild with OCI Functions Toolkit: Build Deployment ZIP in VS Code.\n' "$target"
fi

