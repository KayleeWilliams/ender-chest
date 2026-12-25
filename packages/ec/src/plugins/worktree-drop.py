"""Release a clean linked worktree before deleting its files."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile


def git(root, *args):
    result = subprocess.run(["git", *args], cwd=root, capture_output=True, check=True)
    return os.fsdecode(result.stdout).removesuffix("\n")


def clean(tree):
    if git(tree, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"):
        sys.exit(f"Uncommitted changes or untracked files in {tree}.")


def identity(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode):
        raise NotADirectoryError(f"Expected a directory at {path}.")
    return [info.st_dev, info.st_ino]


def checkout(target):
    tree = target.resolve(strict=True)
    if target.is_symlink() or not (tree / ".git").is_file() or (tree / ".git").is_symlink():
        sys.exit("Expected a linked Git worktree, not a symlink or primary checkout.")
    if tree == Path.cwd() or tree in Path.cwd().parents:
        sys.exit("Run this command from outside the worktree.")
    meta = Path(git(tree, "rev-parse", "--absolute-git-dir")).resolve()
    common = Path(git(tree, "rev-parse", "--path-format=absolute", "--git-common-dir")).resolve()
    if meta.parent != common / "worktrees":
        sys.exit("Expected a linked Git worktree.")
    listing = git(common, "worktree", "list", "--porcelain", "-z").split("\0")
    roots = [Path(line[9:]) for line in listing if line.startswith("worktree ")]
    gitdir = os.fsdecode((meta / "gitdir").read_bytes()).removesuffix("\n")
    if tree not in roots[1:] or (meta / gitdir).resolve() != tree / ".git":
        sys.exit("This path is not registered as a linked worktree.")
    if any(tree in root.parents for root in roots):
        sys.exit("Remove nested worktrees first.")
    if (meta / "locked").exists():
        sys.exit("Worktree is locked.")
    if (meta / "modules").exists() or (tree / ".gitmodules").exists():
        sys.exit("Use git worktree remove for a checkout with submodules.")
    return tree, meta, common


def release(tree, common, staging, original):
    # Ask Git to remove only a missing path in our own staging directory.
    # Never force removal or create a placeholder at the original path.
    moved = staging / "checkout"
    files = staging / "files"
    try:
        git(common, "worktree", "move", str(tree), str(moved))
        clean(moved)
        if identity(moved) != original:
            sys.exit("The checkout changed during removal.")
        moved.rename(files)
        git(common, "worktree", "remove", str(moved))
    except BaseException:
        try:
            if files.exists():
                files.rename(moved)
            if moved.exists():
                if os.path.lexists(tree):
                    sys.exit(f"Original path was reused. Recover the checkout at {moved}.")
                git(common, "worktree", "move", str(moved), str(tree))
        except (OSError, subprocess.CalledProcessError):
            sys.exit(f"Could not restore the checkout. Recover it from {staging}.")
        raise


def cleanup(queue, parent):
    # A name alone is never enough to schedule a sibling for deletion. Lock
    # our private record, pin the staging directory and check both identities.
    for ticket in queue.glob(".ec-drop-*"):
        try:
            if not stat.S_ISREG(ticket.lstat().st_mode):
                continue
            with ticket.open() as entry:
                fcntl.flock(entry, fcntl.LOCK_EX | fcntl.LOCK_NB)
                location, container, original = json.load(entry)
                if location != str(parent):
                    continue
                staging = parent / ticket.name
                try:
                    fd = os.open(staging, os.O_DIRECTORY | os.O_NOFOLLOW)
                except FileNotFoundError:
                    ticket.unlink()
                    continue
                try:
                    os.fchdir(fd)
                finally:
                    os.close(fd)
                if identity(Path(".")) != container:
                    continue
                files = Path("files")
                if os.path.lexists(files):
                    if identity(files) != original:
                        continue
                    shutil.rmtree(files)
                staging.rmdir()
                ticket.unlink()
        except (OSError, ValueError, TypeError):
            # Another worker may hold the lock. Keep unfinished records for retry.
            continue


def drop(target):
    if any(key in os.environ for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE")):
        sys.exit("Unset Git directory and index overrides before removing a worktree.")
    tree, meta, common = checkout(target)
    queue = Path.home().resolve() / ".config/ender-chest/worktree-cleanup"
    if tree in queue.resolve().parents:
        sys.exit("The worktree contains the cleanup directory.")
    queue.mkdir(parents=True, mode=0o700, exist_ok=True)
    info = queue.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        sys.exit(f"Expected a private cleanup directory at {queue}.")
    with (meta / "t3-setup.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("A setup or removal is in progress.")
        original = identity(tree)
        clean(tree)
        staging = Path(tempfile.mkdtemp(prefix=".ec-drop-", dir=tree.parent))
        ticket = queue / staging.name
        pending = queue / ("pending" + staging.name)
        try:
            with pending.open("x") as entry:
                json.dump([str(tree.parent), identity(staging), original], entry)
            release(tree, common, staging, original)
        except BaseException:
            pending.unlink(missing_ok=True)
            if staging.exists() and not any(staging.iterdir()):
                staging.rmdir()
            raise

    # Only publish the record once Git has released the branch. Do not keep
    # ec's captured output streams open while deleting a large directory.
    try:
        pending.rename(ticket)
        if os.fork() == 0:
            try:
                os.setsid()
                with open(os.devnull, "r+b") as sink:
                    for fd in (0, 1, 2):
                        os.dup2(sink.fileno(), fd)
                cleanup(queue, tree.parent)
            finally:
                os._exit(0)
    except OSError as error:
        print(f"Worktree released. Clean up {staging} manually: {error}", file=sys.stderr)


if __name__ == "__main__":
    try:
        drop(Path(sys.argv[1]))
    except subprocess.CalledProcessError as error:
        sys.exit(os.fsdecode(error.stderr).strip() or "Git could not release the worktree.")
    except OSError as error:
        sys.exit(str(error))
