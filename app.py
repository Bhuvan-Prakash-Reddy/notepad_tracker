"""Notepad Tracker - A Flask web text editor with automatic Git commits."""

from __future__ import annotations

import os
import re
import string
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Any

from flask import Flask, jsonify, render_template, request

app = Flask(__name__)

DEFAULT_GIT_USER = "Notepad Tracker"
DEFAULT_GIT_EMAIL = "notepad-tracker@local"
COMMIT_HASH_RE = re.compile(r"^[0-9a-fA-F]{4,40}$")
MAX_HISTORY_ITEMS = 50


def normalize_path(raw_path: str) -> Path:
    """Resolve a user-supplied path on the local machine."""
    if not raw_path or not raw_path.strip():
        raise ValueError("Path cannot be empty.")
    return Path(raw_path.strip()).expanduser().resolve()


def list_filesystem_roots() -> list[str]:
    """Return available filesystem roots (drive letters on Windows, '/' on POSIX)."""
    if os.name == "nt":
        roots = []
        for letter in string.ascii_uppercase:
            drive = f"{letter}:\\"
            if Path(drive).exists():
                roots.append(drive)
        return roots
    return ["/"]


def run_git(
    args: list[str],
    cwd: Path,
    check: bool = True,
) -> subprocess.CompletedProcess[str]:
    """Run a git command safely without a shell."""
    result = subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if check and result.returncode != 0:
        err = (result.stderr or result.stdout or "Git command failed.").strip()
        raise RuntimeError(err)
    return result


def get_repo_root(directory: Path) -> Path | None:
    """Return the enclosing Git repository root for directory, or None.

    Avoids hijacking a stray Git repository at the user's home directory
    when working inside subdirectories such as Desktop, Documents, or Temp.
    """
    result = run_git(["rev-parse", "--show-toplevel"], cwd=directory, check=False)
    if result.returncode != 0:
        return None
    root = result.stdout.strip()
    if not root:
        return None
    repo_root = Path(root).resolve()
    home = Path.home().resolve()
    if repo_root == home and directory.resolve() != home:
        return None
    return repo_root


def ensure_git_repo(directory: Path) -> tuple[Path, bool]:
    """Ensure directory is inside a Git repository, initializing one if needed."""
    existing = get_repo_root(directory)
    if existing is not None:
        return existing, False
    run_git(["init"], cwd=directory, check=True)
    return directory.resolve(), True


def git_identity_flags(repo_root: Path) -> list[str]:
    """Provide fallback git user.name/user.email flags if not configured."""
    flags: list[str] = []
    name = run_git(["config", "user.name"], cwd=repo_root, check=False)
    if name.returncode != 0 or not name.stdout.strip():
        flags.extend(["-c", f"user.name={DEFAULT_GIT_USER}"])
    email = run_git(["config", "user.email"], cwd=repo_root, check=False)
    if email.returncode != 0 or not email.stdout.strip():
        flags.extend(["-c", f"user.email={DEFAULT_GIT_EMAIL}"])
    return flags


def auto_commit_file(file_path: Path, message: str | None = None) -> dict[str, Any]:
    """Stage and commit a single file if it has changes."""
    repo_root, repo_initialized = ensure_git_repo(file_path.parent)
    rel_path = file_path.relative_to(repo_root).as_posix()

    run_git(["add", "--", rel_path], cwd=repo_root, check=True)

    # Return code 0 means there are no staged changes for this file.
    diff_check = run_git(["diff", "--cached", "--quiet", "--", rel_path], cwd=repo_root, check=False)
    if diff_check.returncode == 0:
        return {
            "committed": False,
            "repo_initialized": repo_initialized,
            "repo_root": str(repo_root),
            "commit": None,
            "message": "No changes to commit",
        }

    if diff_check.returncode != 1:
        err = (diff_check.stderr or diff_check.stdout or "Failed to inspect git diff.").strip()
        raise RuntimeError(err)

    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    commit_msg = (message or "").strip() or f"Auto-save {file_path.name} ({timestamp})"
    id_flags = git_identity_flags(repo_root)

    run_git(
        [*id_flags, "commit", "--only", "-m", commit_msg, "--", rel_path],
        cwd=repo_root,
        check=True,
    )

    log = run_git(
        ["log", "-n", "1", "--pretty=format:%H%x1f%h%x1f%ai%x1f%s", "--", rel_path],
        cwd=repo_root,
        check=True,
    )
    commit_info = parse_log_line(log.stdout.strip())
    return {
        "committed": True,
        "repo_initialized": repo_initialized,
        "repo_root": str(repo_root),
        "commit": commit_info,
        "message": commit_msg,
    }


def parse_log_line(line: str) -> dict[str, str] | None:
    parts = line.split("\x1f", 3)
    if len(parts) != 4:
        return None
    full_hash, short_hash, date_str, subject = parts
    return {
        "hash": full_hash,
        "short_hash": short_hash,
        "date": date_str,
        "message": subject,
    }


def get_file_history(file_path: Path, limit: int = MAX_HISTORY_ITEMS) -> tuple[Path | None, list[dict[str, str]]]:
    """Return (repo_root, commits) for a file."""
    if not file_path.parent.exists():
        return None, []
    repo_root = get_repo_root(file_path.parent)
    if repo_root is None:
        return None, []
    try:
        rel_path = file_path.relative_to(repo_root).as_posix()
    except ValueError:
        return repo_root, []

    result = run_git(
        [
            "log",
            f"-n{limit}",
            "--follow",
            "--pretty=format:%H%x1f%h%x1f%ai%x1f%s",
            "--",
            rel_path,
        ],
        cwd=repo_root,
        check=False,
    )
    if result.returncode != 0 or not result.stdout.strip():
        return repo_root, []

    commits: list[dict[str, str]] = []
    for line in result.stdout.splitlines():
        parsed = parse_log_line(line.strip())
        if parsed:
            commits.append(parsed)
    return repo_root, commits


@app.route("/")
def index() -> str:
    return render_template("index.html")


@app.route("/api/default-dir")
def api_default_dir():
    home = Path.home().resolve()
    return jsonify(
        {
            "home": str(home),
            "cwd": str(Path.cwd().resolve()),
            "roots": list_filesystem_roots(),
        }
    )


@app.route("/api/browse")
def api_browse():
    raw_path = request.args.get("path", "")
    try:
        target = normalize_path(raw_path) if raw_path.strip() else Path.home().resolve()
    except (ValueError, OSError) as exc:
        return jsonify({"error": f"Invalid path: {exc}"}), 400

    if not target.exists():
        return jsonify({"error": f"Directory does not exist: {target}"}), 404
    if not target.is_dir():
        target = target.parent

    directories: list[dict[str, str]] = []
    files: list[dict[str, Any]] = []
    try:
        for entry in os.scandir(target):
            try:
                is_dir = entry.is_dir()
                if is_dir:
                    directories.append({"name": entry.name, "path": str(Path(entry.path).resolve())})
                else:
                    stat = entry.stat()
                    files.append(
                        {
                            "name": entry.name,
                            "path": str(Path(entry.path).resolve()),
                            "size": stat.st_size,
                        }
                    )
            except (PermissionError, OSError):
                continue
    except PermissionError:
        return jsonify({"error": f"Permission denied: {target}"}), 403
    except OSError as exc:
        return jsonify({"error": f"Could not list directory: {exc}"}), 500

    directories.sort(key=lambda item: item["name"].lower())
    files.sort(key=lambda item: item["name"].lower())
    parent = str(target.parent) if target.parent != target else None

    return jsonify(
        {
            "path": str(target),
            "parent": parent,
            "roots": list_filesystem_roots(),
            "directories": directories,
            "files": files,
        }
    )


@app.route("/api/mkdir", methods=["POST"])
def api_mkdir():
    data = request.get_json(silent=True) or {}
    raw_path = str(data.get("path", ""))
    try:
        target = normalize_path(raw_path)
        target.mkdir(parents=True, exist_ok=True)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except PermissionError:
        return jsonify({"error": f"Permission denied: {raw_path}"}), 403
    except OSError as exc:
        return jsonify({"error": f"Could not create directory: {exc}"}), 500

    return jsonify({"path": str(target), "created": True})


@app.route("/api/file")
def api_open_file():
    raw_path = request.args.get("path", "")
    try:
        file_path = normalize_path(raw_path)
    except (ValueError, OSError) as exc:
        return jsonify({"error": f"Invalid file path: {exc}"}), 400

    if not file_path.exists():
        return jsonify({"error": f"File not found: {file_path}"}), 404
    if file_path.is_dir():
        return jsonify({"error": f"Path is a directory, not a file: {file_path}"}), 400

    try:
        content = file_path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return jsonify({"error": "File is not a UTF-8 text file."}), 400
    except PermissionError:
        return jsonify({"error": f"Permission denied: {file_path}"}), 403
    except OSError as exc:
        return jsonify({"error": f"Could not read file: {exc}"}), 500

    repo_root, commits = get_file_history(file_path)
    return jsonify(
        {
            "path": str(file_path),
            "name": file_path.name,
            "content": content,
            "repo_root": str(repo_root) if repo_root else None,
            "commits": commits,
        }
    )


@app.route("/api/save", methods=["POST"])
def api_save_file():
    data = request.get_json(silent=True) or {}
    raw_path = str(data.get("path", ""))
    content = data.get("content", "")
    commit_message = data.get("message")

    if not isinstance(content, str):
        return jsonify({"error": "File content must be a string."}), 400

    try:
        file_path = normalize_path(raw_path)
    except (ValueError, OSError) as exc:
        return jsonify({"error": f"Invalid file path: {exc}"}), 400

    if file_path.exists() and file_path.is_dir():
        return jsonify({"error": f"Path is a directory, not a file: {file_path}"}), 400

    try:
        file_path.parent.mkdir(parents=True, exist_ok=True)
        file_path.write_text(content, encoding="utf-8", newline="")
    except PermissionError:
        return jsonify({"error": f"Permission denied: {file_path}"}), 403
    except OSError as exc:
        return jsonify({"error": f"Could not save file: {exc}"}), 500

    try:
        git_result = auto_commit_file(file_path, message=commit_message)
    except (RuntimeError, OSError, ValueError) as exc:
        return jsonify(
            {
                "saved": True,
                "path": str(file_path),
                "name": file_path.name,
                "committed": False,
                "error": f"File saved, but Git commit failed: {exc}",
            }
        ), 500

    return jsonify(
        {
            "saved": True,
            "path": str(file_path),
            "name": file_path.name,
            **git_result,
        }
    )


@app.route("/api/history")
def api_history():
    raw_path = request.args.get("path", "")
    try:
        file_path = normalize_path(raw_path)
    except (ValueError, OSError) as exc:
        return jsonify({"error": f"Invalid file path: {exc}"}), 400

    repo_root, commits = get_file_history(file_path)
    return jsonify(
        {
            "path": str(file_path),
            "repo_root": str(repo_root) if repo_root else None,
            "commits": commits,
        }
    )


@app.route("/api/revision")
def api_revision():
    raw_path = request.args.get("path", "")
    commit_hash = request.args.get("commit", "").strip()

    if not COMMIT_HASH_RE.match(commit_hash):
        return jsonify({"error": "Invalid commit hash."}), 400

    try:
        file_path = normalize_path(raw_path)
    except (ValueError, OSError) as exc:
        return jsonify({"error": f"Invalid file path: {exc}"}), 400

    if not file_path.parent.exists():
        return jsonify({"error": "Directory does not exist."}), 404

    repo_root = get_repo_root(file_path.parent)
    if repo_root is None:
        return jsonify({"error": "File is not inside a Git repository."}), 404

    try:
        rel_path = file_path.relative_to(repo_root).as_posix()
    except ValueError:
        return jsonify({"error": "File is outside the Git repository."}), 400

    result = run_git(["show", f"{commit_hash}:{rel_path}"], cwd=repo_root, check=False)
    if result.returncode != 0:
        err = (result.stderr or "Revision not found.").strip()
        return jsonify({"error": err}), 404

    return jsonify(
        {
            "path": str(file_path),
            "commit": commit_hash,
            "content": result.stdout,
        }
    )


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    app.run(host="127.0.0.1", port=port, debug=True)
