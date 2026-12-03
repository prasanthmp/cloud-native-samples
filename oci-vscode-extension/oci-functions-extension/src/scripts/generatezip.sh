#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 [function-directory]"
  echo "Defaults to the script directory; expects main.py in the function directory."
}
project="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
provided=0
for arg in "$@"; do
  case "$arg" in
    --help|-h) usage; exit 0 ;;
    -*) usage >&2; exit 1 ;;
    *)
      if [[ "$provided" -eq 1 ]]; then usage >&2; exit 1; fi
      project="$(cd "$arg" && pwd)"
      provided=1
      ;;
  esac
done
python="${PYTHON:-python3}"
"$python" -c 'import sys; assert sys.version_info >= (3, 10), "Python 3.10+ required"'
source_dir="$project"
if [[ ! -f "$source_dir/main.py" ]]; then
  echo "Missing $source_dir/main.py (expected handler main.handler)." >&2
  exit 1
fi
mkdir -p "$project/build"
work="$(mktemp -d "$project/build/.package.XXXXXX")"
trap 'rm -rf "$work"' EXIT
dependency_dir="$work/archive/python"
mkdir -p "$work/archive/function" "$dependency_dir"
# Stage recursively, excluding build output, tooling, environments, and local secrets.
"$python" - "$source_dir" "$work/archive/function" <<'PY'
import shutil
import sys
from pathlib import Path
source, target = map(Path, sys.argv[1:])
skip = shutil.ignore_patterns('.git', '.venv', 'venv', '__pycache__',
    '*.pyc', '*.pyo', '.DS_Store', '.env', '.env.*')
def ignore(directory, names):
    excluded = set(skip(directory, names))
    if Path(directory) == source:
        excluded.update(set(names) & {'build', 'python', 'resources',
            'generatezip.sh', 'create-function.sh', 'requirements.txt',
            'README.md', 'README.txt', 'readme.txt', '.gitignore'})
    return excluded
shutil.copytree(source, target, dirs_exist_ok=True, ignore=ignore)
PY
requirements="$project/requirements.txt"
if [[ -f "$requirements" ]]; then
  # Install direct and transitive dependencies into python/, regardless of host packages.
  # Binary wheels must match the OCI Linux runtime, even when building on macOS.
  "$python" -m pip install --disable-pip-version-check --no-compile --ignore-installed \
    --platform "${PIP_PLATFORM:-manylinux2014_x86_64}" \
    --python-version "${PYTHON_VERSION:-3.12}" --implementation cp --only-binary=:all: \
    --target "$dependency_dir" -r "$requirements"
else
  echo "No requirements.txt found; skipping dependency installation."
fi
"$python" - "$project" "$work" <<'PY'
import shutil
import sys
import zipfile
from pathlib import Path
project, work = map(Path, sys.argv[1:])
archive = work / 'archive'
output = work / (project.name + '.zip')
with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as z:
    for path in sorted(archive.rglob('*')):
        z.write(path, path.relative_to(archive))
# Publish only after packaging succeeds; replace prior artifacts without stale files.
destination = project / 'build' / 'archive'
if destination.exists():
    shutil.rmtree(destination)
shutil.move(str(archive), destination)
output.replace(project / 'build' / output.name)
print(f"Created {project / 'build' / output.name}")
PY
