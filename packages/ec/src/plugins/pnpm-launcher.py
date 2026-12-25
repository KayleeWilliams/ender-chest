#!/usr/bin/env python3
# Ender Chest pnpm launcher
"""Run a pinned pnpm directly, downloading each version once."""
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def pinned_version():
    here = Path.cwd()
    for folder in (here, *here.parents):
        manifest = folder / "package.json"
        if not manifest.is_file():
            continue
        package = json.loads(manifest.read_text(encoding="utf-8"))
        pin = package.get("packageManager") if isinstance(package, dict) else None
        if isinstance(pin, str) and pin.startswith("pnpm@"):
            version = pin[5:].split("+", 1)[0]
            if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?", version):
                sys.exit(f"Expected an exact pnpm version in {manifest}.")
            return version
    return "11.25.0"


def executable(version):
    store = Path.home() / ".local/share/pnpm-versions"
    dest = store / version
    binary = Path("node_modules/.bin/pnpm")
    if os.access(dest / binary, os.X_OK):
        return dest / binary

    store.mkdir(parents=True, exist_ok=True)
    with (store / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if os.access(dest / binary, os.X_OK):
            return dest / binary
        if dest.exists() or dest.is_symlink():
            sys.exit(f"Incomplete pnpm cache at {dest}. Move it aside and retry.")
        # Run npm outside the project. Only a complete installation becomes visible.
        with tempfile.TemporaryDirectory(dir=store) as tmp:
            stage = Path(tmp) / "install"
            stage.mkdir()
            subprocess.run(
                ["npm", "install", "--prefix", str(stage), "--no-audit", "--no-fund",
                 "--ignore-scripts", "--loglevel=error", f"pnpm@{version}"],
                cwd=stage, stdout=sys.stderr, check=True,
            )
            if not os.access(stage / binary, os.X_OK):
                sys.exit(f"npm did not install an executable for pnpm@{version}.")
            stage.rename(dest)
    return dest / binary


if __name__ == "__main__":
    try:
        pnpm = executable(pinned_version())
        os.execv(pnpm, [str(pnpm), *sys.argv[1:]])
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
    except (OSError, ValueError) as error:
        sys.exit(f"Cannot start pnpm: {error}")
