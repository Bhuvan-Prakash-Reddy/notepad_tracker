# Notepad Tracker

A simple Flask web text editor that behaves like a normal notepad, automatically commits every change via Git as soon as you stop typing, and lets you create, open, and save files in any directory on your machine.

## Features

- **Normal text editor experience** — clean distraction-free editor with monospace font, `Tab` indentation, line/word/character counts, and keyboard shortcuts (`Ctrl+S` save & commit, `Ctrl+O` open, `Ctrl+N` new).
- **Automatic Git commits on pause** — debounced auto-save commits your file via Git after you stop writing (configurable delay: `0.8s`, `1.5s`, `3s`, or `5s`). Automatically skips empty commits when content has not changed.
- **Any directory on your machine** — built-in file & directory browser (with drive/root buttons, path input, `Up`, and `+ Folder`) lets you create, open, or save files anywhere on your filesystem. Missing parent directories are created automatically.
- **Automatic Git initialization** — if the target folder is not already inside a Git repository, `git init` is run automatically. Uses `git commit --only` so unrelated staged files are never affected.
- **Built-in Git History & Restore** — toggle the **History** panel to view every commit for the active file and restore any previous version.

## Requirements

- Python 3.10+
- Git installed and available on `PATH`
- Flask (`pip install -r requirements.txt`)

## Setup & Run

```bash
pip install -r requirements.txt
python app.py
```

Open `http://127.0.0.1:5000` in your browser.

## API Overview

| Method | Endpoint | Description |
| ------ | -------- | ----------- |
| `GET` | `/` | Serves the Notepad Tracker web UI |
| `GET` | `/api/default-dir` | Returns user home directory, cwd, and filesystem roots |
| `GET` | `/api/browse?path=<dir>` | Lists directories and files at any local path |
| `POST` | `/api/mkdir` | Creates a directory at the specified path |
| `GET` | `/api/file?path=<file>` | Reads a UTF-8 text file and returns its Git history |
| `POST` | `/api/save` | Writes content to any path, initializes Git if needed, and commits changes |
| `GET` | `/api/history?path=<file>` | Lists recent Git commits for the file |
| `GET` | `/api/revision?path=<file>&commit=<hash>` | Returns the file contents at a specific commit |

## Running Tests

```bash
python -m unittest discover -s tests -v
```

## Notes

- Intended for local use only (`127.0.0.1`). Because the app is designed to read and write files in any directory on your machine, do not expose it directly to the public internet.
- If `user.name` or `user.email` is not set in Git, fallback author metadata (`Notepad Tracker <notepad-tracker@local>`) is passed per commit without modifying your Git config.
