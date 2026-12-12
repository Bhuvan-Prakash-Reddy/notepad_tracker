(() => {
  "use strict";

  const editor = document.getElementById("editor");
  const fileBadge = document.getElementById("fileBadge");
  const currentFileLabel = document.getElementById("currentFileLabel");
  const statusPill = document.getElementById("statusPill");
  const statusDetail = document.getElementById("statusDetail");
  const counts = document.getElementById("counts");
  const debounceSelect = document.getElementById("debounceSelect");

  const btnNew = document.getElementById("btnNew");
  const btnOpen = document.getElementById("btnOpen");
  const btnSave = document.getElementById("btnSave");
  const btnSaveAs = document.getElementById("btnSaveAs");
  const btnHistory = document.getElementById("btnHistory");

  const historyPanel = document.getElementById("historyPanel");
  const historyRepo = document.getElementById("historyRepo");
  const historyList = document.getElementById("historyList");
  const btnRefreshHistory = document.getElementById("btnRefreshHistory");
  const btnCloseHistory = document.getElementById("btnCloseHistory");

  const browserModal = document.getElementById("browserModal");
  const modalTitle = document.getElementById("modalTitle");
  const modalRoots = document.getElementById("modalRoots");
  const browsePathInput = document.getElementById("browsePathInput");
  const btnBrowseUp = document.getElementById("btnBrowseUp");
  const btnBrowseGo = document.getElementById("btnBrowseGo");
  const btnNewFolder = document.getElementById("btnNewFolder");
  const browserList = document.getElementById("browserList");
  const modalError = document.getElementById("modalError");
  const targetPathLabel = document.getElementById("targetPathLabel");
  const targetPathInput = document.getElementById("targetPathInput");
  const btnModalClose = document.getElementById("btnModalClose");
  const btnModalCancel = document.getElementById("btnModalCancel");
  const btnModalConfirm = document.getElementById("btnModalConfirm");

  const state = {
    currentPath: null,
    lastSavedContent: "",
    isDirty: false,
    isSaving: false,
    saveQueued: false,
    autoSaveTimer: null,
    browseDir: "",
    browseParent: null,
    modalMode: "open", // "open" | "new" | "saveas"
    historyOpen: false,
    defaultDir: "",
  };

  function setStatus(kind, label, detail) {
    statusPill.className = "status-pill";
    if (kind === "typing") statusPill.classList.add("is-typing");
    if (kind === "saving") statusPill.classList.add("is-saving");
    if (kind === "saved") statusPill.classList.add("is-saved");
    if (kind === "error") statusPill.classList.add("is-error");
    statusPill.textContent = label;
    if (detail !== undefined) {
      statusDetail.textContent = detail;
    }
  }

  function updateCounts() {
    const text = editor.value;
    const lines = text.length === 0 ? 1 : text.split("\n").length;
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = text.length;
    counts.textContent = `${lines} ${lines === 1 ? "line" : "lines"} · ${words} ${words === 1 ? "word" : "words"} · ${chars} chars`;
  }

  function updateFileHeader(path) {
    state.currentPath = path;
    if (path) {
      currentFileLabel.textContent = path;
      fileBadge.title = path;
      const parts = path.split(/[/\\]/);
      document.title = `${parts[parts.length - 1]} — Notepad Tracker`;
    } else {
      currentFileLabel.textContent = "Untitled";
      fileBadge.title = "No file selected";
      document.title = "Notepad Tracker";
    }
  }

  function joinPath(dir, name) {
    const cleanDir = dir.replace(/[/\\]+$/, "");
    const sep = dir.includes("\\") ? "\\" : "/";
    if (/^[a-zA-Z]:$/.test(cleanDir)) {
      return `${cleanDir}\\${name}`;
    }
    return `${cleanDir}${sep}${name}`;
  }

  function isAbsolutePath(raw) {
    const value = raw.trim();
    return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("/") || value.startsWith("~");
  }

  function resolveModalTarget() {
    const raw = targetPathInput.value.trim();
    if (!raw) return "";
    if (isAbsolutePath(raw)) return raw;
    return joinPath(state.browseDir || state.defaultDir, raw);
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function apiFetch(url, options) {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || `Request failed (${response.status})`);
    }
    return data;
  }

  async function saveAndCommit(targetPath, contentOverride = null, customMessage = null) {
    const pathToSave = targetPath || state.currentPath;
    if (!pathToSave) {
      openModal("saveas");
      return;
    }

    if (state.isSaving) {
      state.saveQueued = true;
      return;
    }

    const contentToSave = contentOverride !== null ? contentOverride : editor.value;
    state.isSaving = true;
    setStatus("saving", "Saving...", `Committing ${pathToSave}`);

    try {
      const result = await apiFetch("/api/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: pathToSave,
          content: contentToSave,
          message: customMessage,
        }),
      });

      updateFileHeader(result.path);
      if (editor.value === contentToSave) {
        state.lastSavedContent = contentToSave;
        state.isDirty = false;
      }

      if (result.committed && result.commit) {
        const initNote = result.repo_initialized ? " (git init)" : "";
        setStatus(
          "saved",
          `Committed ${result.commit.short_hash}`,
          `${result.commit.message}${initNote}`
        );
      } else {
        setStatus("saved", "Saved", "No new changes to commit");
      }

      if (state.historyOpen) {
        await refreshHistory();
      }
    } catch (err) {
      setStatus("error", "Error", err.message);
    } finally {
      state.isSaving = false;
      if (state.saveQueued) {
        state.saveQueued = false;
        if (state.isDirty && state.currentPath) {
          saveAndCommit(state.currentPath);
        }
      }
    }
  }

  function scheduleAutoSave() {
    clearTimeout(state.autoSaveTimer);
    if (!state.currentPath) {
      setStatus("typing", "Unsaved", "Press Save or Ctrl+S to choose a file location");
      return;
    }
    const delay = Number(debounceSelect.value) || 1500;
    setStatus("typing", "Typing...", `Auto-commit in ${(delay / 1000).toFixed(1)}s after you stop`);
    state.autoSaveTimer = setTimeout(() => {
      if (state.isDirty && state.currentPath) {
        saveAndCommit(state.currentPath);
      }
    }, delay);
  }

  async function openFile(path) {
    setStatus("saving", "Opening...", path);
    try {
      const data = await apiFetch(`/api/file?path=${encodeURIComponent(path)}`);
      clearTimeout(state.autoSaveTimer);
      updateFileHeader(data.path);
      editor.value = data.content;
      state.lastSavedContent = data.content;
      state.isDirty = false;
      updateCounts();
      const commitCount = (data.commits || []).length;
      setStatus(
        "saved",
        "Opened",
        commitCount ? `${commitCount} Git commit${commitCount === 1 ? "" : "s"} found` : "Ready for auto-commit"
      );
      renderHistory(data.repo_root, data.commits || []);
    } catch (err) {
      setStatus("error", "Open failed", err.message);
      throw err;
    }
  }

  async function refreshHistory() {
    if (!state.currentPath) {
      renderHistory(null, []);
      return;
    }
    try {
      const data = await apiFetch(`/api/history?path=${encodeURIComponent(state.currentPath)}`);
      renderHistory(data.repo_root, data.commits || []);
    } catch (err) {
      historyRepo.textContent = `Error: ${err.message}`;
    }
  }

  function renderHistory(repoRoot, commits) {
    historyRepo.textContent = repoRoot ? `Repo: ${repoRoot}` : "Not in a Git repository yet (auto-initializes on save)";
    historyList.innerHTML = "";

    if (!commits || commits.length === 0) {
      const empty = document.createElement("li");
      empty.className = "history-empty";
      empty.textContent = state.currentPath
        ? "No commits yet for this file."
        : "Open or save a file to see its Git commits.";
      historyList.appendChild(empty);
      return;
    }

    commits.forEach((commit) => {
      const li = document.createElement("li");
      li.className = "history-item";

      const top = document.createElement("div");
      top.className = "history-item-top";

      const hash = document.createElement("span");
      hash.className = "commit-hash";
      hash.textContent = commit.short_hash;

      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "btn btn-small";
      restoreBtn.textContent = "Restore";
      restoreBtn.addEventListener("click", () => restoreCommit(commit.hash, commit.short_hash));

      top.appendChild(hash);
      top.appendChild(restoreBtn);

      const msg = document.createElement("div");
      msg.className = "commit-message";
      msg.textContent = commit.message;

      const date = document.createElement("div");
      date.className = "commit-date";
      date.textContent = commit.date;

      li.appendChild(top);
      li.appendChild(msg);
      li.appendChild(date);
      historyList.appendChild(li);
    });
  }

  async function restoreCommit(commitHash, shortHash) {
    if (!state.currentPath) return;
    try {
      const data = await apiFetch(
        `/api/revision?path=${encodeURIComponent(state.currentPath)}&commit=${encodeURIComponent(commitHash)}`
      );
      clearTimeout(state.autoSaveTimer);
      editor.value = data.content;
      updateCounts();
      state.isDirty = true;
      await saveAndCommit(state.currentPath, data.content, `Restore ${state.currentPath.split(/[/\\]/).pop()} to ${shortHash}`);
    } catch (err) {
      setStatus("error", "Restore failed", err.message);
    }
  }

  function toggleHistory(forceOpen = null) {
    state.historyOpen = forceOpen !== null ? forceOpen : !state.historyOpen;
    historyPanel.classList.toggle("hidden", !state.historyOpen);
    btnHistory.setAttribute("aria-expanded", String(state.historyOpen));
    if (state.historyOpen) {
      refreshHistory();
    }
  }

  // Modal / Directory Browser
  function showModalError(message) {
    if (!message) {
      modalError.classList.add("hidden");
      modalError.textContent = "";
    } else {
      modalError.classList.remove("hidden");
      modalError.textContent = message;
    }
  }

  async function browseDirectory(dirPath) {
    showModalError("");
    try {
      const data = await apiFetch(`/api/browse?path=${encodeURIComponent(dirPath || "")}`);
      state.browseDir = data.path;
      state.browseParent = data.parent;
      browsePathInput.value = data.path;
      btnBrowseUp.disabled = !data.parent;

      modalRoots.innerHTML = "";
      (data.roots || []).forEach((root) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-small";
        btn.textContent = root;
        btn.addEventListener("click", () => browseDirectory(root));
        modalRoots.appendChild(btn);
      });

      browserList.innerHTML = "";
      if (data.directories.length === 0 && data.files.length === 0) {
        const empty = document.createElement("div");
        empty.className = "history-empty";
        empty.textContent = "This directory is empty.";
        browserList.appendChild(empty);
      }

      data.directories.forEach((dir) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "entry-row";
        row.innerHTML = `<span class="entry-icon">📁</span><span class="entry-name"></span>`;
        row.querySelector(".entry-name").textContent = dir.name;
        row.addEventListener("click", () => browseDirectory(dir.path));
        browserList.appendChild(row);
      });

      data.files.forEach((file) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "entry-row";
        row.innerHTML = `<span class="entry-icon">📄</span><span class="entry-name"></span><span class="entry-meta"></span>`;
        row.querySelector(".entry-name").textContent = file.name;
        row.querySelector(".entry-meta").textContent = formatBytes(file.size);
        row.addEventListener("click", () => {
          browserList.querySelectorAll(".entry-row").forEach((el) => el.classList.remove("selected"));
          row.classList.add("selected");
          targetPathInput.value = file.name;
        });
        row.addEventListener("dblclick", () => {
          targetPathInput.value = file.path;
          confirmModal();
        });
        browserList.appendChild(row);
      });
    } catch (err) {
      showModalError(err.message);
    }
  }

  function openModal(mode) {
    state.modalMode = mode;
    showModalError("");

    if (mode === "open") {
      modalTitle.textContent = "Open File";
      btnModalConfirm.textContent = "Open";
      targetPathLabel.textContent = "File name in this folder (or full path)";
      targetPathInput.value = "";
    } else if (mode === "new") {
      modalTitle.textContent = "Create New File";
      btnModalConfirm.textContent = "Create";
      targetPathLabel.textContent = "New file name in this folder (or full path)";
      targetPathInput.value = "untitled.txt";
    } else {
      modalTitle.textContent = "Save File As";
      btnModalConfirm.textContent = "Save Here";
      targetPathLabel.textContent = "File name in this folder (or full path)";
      if (state.currentPath) {
        const parts = state.currentPath.split(/[/\\]/);
        targetPathInput.value = parts[parts.length - 1];
      } else {
        targetPathInput.value = "notes.txt";
      }
    }

    let startDir = state.defaultDir;
    if (state.currentPath) {
      const idx = Math.max(state.currentPath.lastIndexOf("\\"), state.currentPath.lastIndexOf("/"));
      if (idx > 0) startDir = state.currentPath.slice(0, idx);
    }

    browserModal.classList.remove("hidden");
    browseDirectory(startDir).then(() => {
      targetPathInput.focus();
      targetPathInput.select();
    });
  }

  function closeModal() {
    browserModal.classList.add("hidden");
    editor.focus();
  }

  async function confirmModal() {
    const resolved = resolveModalTarget();
    if (!resolved) {
      showModalError("Please enter a file name or full path.");
      return;
    }

    try {
      if (state.modalMode === "open") {
        await openFile(resolved);
      } else if (state.modalMode === "new") {
        clearTimeout(state.autoSaveTimer);
        editor.value = "";
        updateCounts();
        await saveAndCommit(resolved, "", `Create ${resolved.split(/[/\\]/).pop()}`);
      } else {
        clearTimeout(state.autoSaveTimer);
        await saveAndCommit(resolved, editor.value);
      }
      closeModal();
    } catch (err) {
      showModalError(err.message);
    }
  }

  async function createNewFolder() {
    const name = window.prompt("New folder name:");
    if (!name || !name.trim()) return;
    const newPath = isAbsolutePath(name) ? name.trim() : joinPath(state.browseDir, name.trim());
    try {
      const data = await apiFetch("/api/mkdir", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: newPath }),
      });
      await browseDirectory(data.path);
    } catch (err) {
      showModalError(err.message);
    }
  }

  // Event listeners
  editor.addEventListener("input", () => {
    updateCounts();
    state.isDirty = editor.value !== state.lastSavedContent || !state.currentPath;
    if (state.isDirty) {
      scheduleAutoSave();
    } else {
      clearTimeout(state.autoSaveTimer);
      setStatus("saved", "Saved", "Matches latest committed version");
    }
  });

  editor.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      event.preventDefault();
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.value = `${editor.value.slice(0, start)}\t${editor.value.slice(end)}`;
      editor.selectionStart = editor.selectionEnd = start + 1;
      editor.dispatchEvent(new Event("input"));
    }
  });

  document.addEventListener("keydown", (event) => {
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      clearTimeout(state.autoSaveTimer);
      saveAndCommit(state.currentPath);
    } else if (key === "o") {
      event.preventDefault();
      openModal("open");
    } else if (key === "n") {
      event.preventDefault();
      openModal("new");
    }
  });

  btnNew.addEventListener("click", () => openModal("new"));
  btnOpen.addEventListener("click", () => openModal("open"));
  btnSave.addEventListener("click", () => {
    clearTimeout(state.autoSaveTimer);
    saveAndCommit(state.currentPath);
  });
  btnSaveAs.addEventListener("click", () => openModal("saveas"));
  btnHistory.addEventListener("click", () => toggleHistory());
  btnCloseHistory.addEventListener("click", () => toggleHistory(false));
  btnRefreshHistory.addEventListener("click", refreshHistory);

  btnModalClose.addEventListener("click", closeModal);
  btnModalCancel.addEventListener("click", closeModal);
  btnModalConfirm.addEventListener("click", confirmModal);
  btnBrowseUp.addEventListener("click", () => {
    if (state.browseParent) browseDirectory(state.browseParent);
  });
  btnBrowseGo.addEventListener("click", () => browseDirectory(browsePathInput.value));
  btnNewFolder.addEventListener("click", createNewFolder);

  browsePathInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      browseDirectory(browsePathInput.value);
    }
  });

  targetPathInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      confirmModal();
    } else if (event.key === "Escape") {
      closeModal();
    }
  });

  browserModal.addEventListener("click", (event) => {
    if (event.target === browserModal) closeModal();
  });

  // Init
  updateCounts();
  apiFetch("/api/default-dir")
    .then((data) => {
      state.defaultDir = data.home || data.cwd || "";
    })
    .catch(() => {
      state.defaultDir = "";
    });
})();
