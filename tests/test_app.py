"""Automated tests for Notepad Tracker."""

from __future__ import annotations

import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from app import app


class NotepadTrackerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = app.test_client()
        self.temp_dir = Path(tempfile.mkdtemp(prefix="notepad_tracker_test_"))

    def tearDown(self) -> None:
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def test_index_loads(self) -> None:
        res = self.client.get("/")
        self.assertEqual(res.status_code, 200)
        self.assertIn(b"Notepad Tracker", res.data)

    def test_default_dir_and_browse(self) -> None:
        res = self.client.get("/api/default-dir")
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertTrue(data["roots"])

        browse = self.client.get("/api/browse", query_string={"path": str(self.temp_dir)})
        self.assertEqual(browse.status_code, 200)
        bdata = browse.get_json()
        self.assertEqual(Path(bdata["path"]).resolve(), self.temp_dir.resolve())

    def test_mkdir_creates_nested_directory(self) -> None:
        nested = self.temp_dir / "a" / "b" / "c"
        res = self.client.post("/api/mkdir", json={"path": str(nested)})
        self.assertEqual(res.status_code, 200)
        self.assertTrue(nested.is_dir())

    def test_save_auto_inits_git_and_commits_changes(self) -> None:
        target = self.temp_dir / "notes" / "todo.txt"

        # First save creates nested dir, initializes git repo, and commits.
        res1 = self.client.post("/api/save", json={"path": str(target), "content": "First line\n"})
        self.assertEqual(res1.status_code, 200)
        d1 = res1.get_json()
        self.assertTrue(d1["saved"])
        self.assertTrue(d1["committed"])
        self.assertTrue(d1["repo_initialized"])
        self.assertEqual(target.read_text(encoding="utf-8"), "First line\n")
        self.assertTrue((target.parent / ".git").is_dir())
        hash1 = d1["commit"]["hash"]

        # Saving identical content does NOT create an empty commit.
        res_same = self.client.post("/api/save", json={"path": str(target), "content": "First line\n"})
        self.assertEqual(res_same.status_code, 200)
        dsame = res_same.get_json()
        self.assertTrue(dsame["saved"])
        self.assertFalse(dsame["committed"])
        self.assertFalse(dsame["repo_initialized"])

        # Saving updated content creates a second commit.
        res2 = self.client.post("/api/save", json={"path": str(target), "content": "First line\nSecond line\n"})
        self.assertEqual(res2.status_code, 200)
        d2 = res2.get_json()
        self.assertTrue(d2["committed"])
        self.assertNotEqual(d2["commit"]["hash"], hash1)

        # Open file returns latest content and commit history.
        opened = self.client.get("/api/file", query_string={"path": str(target)})
        self.assertEqual(opened.status_code, 200)
        odata = opened.get_json()
        self.assertEqual(odata["content"], "First line\nSecond line\n")
        self.assertEqual(len(odata["commits"]), 2)

        # Revision endpoint retrieves the first commit's content.
        rev = self.client.get("/api/revision", query_string={"path": str(target), "commit": hash1})
        self.assertEqual(rev.status_code, 200)
        self.assertEqual(rev.get_json()["content"], "First line\n")

        # Verify actual git log count.
        log = subprocess.run(
            ["git", "rev-list", "--count", "HEAD"],
            cwd=str(target.parent),
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(log.stdout.strip(), "2")

    def test_existing_git_repo_commit_only(self) -> None:
        repo = self.temp_dir / "existing_repo"
        repo.mkdir()
        subprocess.run(["git", "init"], cwd=str(repo), check=True, capture_output=True)

        # Create an unrelated staged file.
        other = repo / "other.txt"
        other.write_text("unrelated", encoding="utf-8")
        subprocess.run(["git", "add", "other.txt"], cwd=str(repo), check=True, capture_output=True)

        # Save tracked notepad file; only that file should be committed.
        note = repo / "note.txt"
        res = self.client.post("/api/save", json={"path": str(note), "content": "hello"})
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertTrue(data["committed"])
        self.assertFalse(data["repo_initialized"])

        committed_files = subprocess.run(
            ["git", "show", "--name-only", "--pretty=format:", "HEAD"],
            cwd=str(repo),
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(committed_files.stdout.strip(), "note.txt")

    def test_error_handling(self) -> None:
        missing = self.temp_dir / "missing.txt"
        self.assertEqual(self.client.get("/api/file", query_string={"path": str(missing)}).status_code, 404)
        self.assertEqual(self.client.post("/api/save", json={"path": "", "content": "x"}).status_code, 400)
        self.assertEqual(
            self.client.get("/api/revision", query_string={"path": str(missing), "commit": "not-a-hash"}).status_code,
            400,
        )


if __name__ == "__main__":
    unittest.main()
