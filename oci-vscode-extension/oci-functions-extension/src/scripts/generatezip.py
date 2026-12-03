#!/usr/bin/env python3
"""Package Python OCI code-only functions on Windows, macOS, or Linux."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile


def package(project, python_version='3.12', platform='manylinux2014_x86_64'):
    if sys.version_info < (3, 10):
        raise ValueError('Python 3.10+ is required.')
    project = project.resolve()
    if not (project / 'main.py').is_file():
        raise ValueError(f'Missing {project / "main.py"} (expected handler main.handler).')
    build = project / 'build'
    build.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.package.', dir=build) as temporary:
        work = Path(temporary)
        archive = work / 'archive'
        dependencies = archive / 'python'
        dependencies.mkdir(parents=True)
        skip = shutil.ignore_patterns('.git', '.venv', 'venv', '__pycache__', '*.pyc',
                                     '*.pyo', '.DS_Store', '.env', '.env.*')

        def ignore(directory, names):
            excluded = set(skip(directory, names))
            if Path(directory) == project:
                excluded.update(set(names) & {'build', 'python', 'resources', 'oci-scripts', 'generatezip.sh',
                    'generatezip.py', 'create-function.sh', 'requirements.txt', 'README.md',
                    'README.txt', 'readme.txt', '.gitignore'})
            return excluded

        shutil.copytree(project, archive / 'function', ignore=ignore)
        requirements = project / 'requirements.txt'
        if requirements.is_file():
            subprocess.run([sys.executable, '-m', 'pip', 'install', '--disable-pip-version-check',
                '--no-compile', '--ignore-installed', '--platform', platform,
                '--python-version', python_version, '--implementation', 'cp', '--only-binary=:all:',
                '--target', str(dependencies), '-r', str(requirements)], cwd=project, check=True)
        else:
            print('No requirements.txt found; skipping dependency installation.', flush=True)
        output = work / f'{project.name}.zip'
        with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as zipped:
            for file in sorted(archive.rglob('*')):
                # ZIP names always use forward slashes, including on Windows.
                name = file.relative_to(archive).as_posix()
                zipped.write(file, name + '/' if file.is_dir() else name)
        destination = build / 'archive'
        if destination.is_symlink():
            raise ValueError('Build archive destination must not be a symlink.')
        if destination.exists():
            shutil.rmtree(destination)
        shutil.move(str(archive), destination)
        result = build / output.name
        output.replace(result)
        print(f'Created {result}', flush=True)
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--python-version', default=os.environ.get('PYTHON_VERSION', '3.12'))
    parser.add_argument('--platform', default=os.environ.get('PIP_PLATFORM', 'manylinux2014_x86_64'))
    args = parser.parse_args()
    try:
        package(args.directory, args.python_version, args.platform)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f'Packaging failed: {error}\n')


if __name__ == '__main__':
    main()
