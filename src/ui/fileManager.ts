import type { VfsBridge, VfsEntry } from '../natives/contracts';

const ROOT_PATH = '/files/.minecraft';

const QUICK_DIRS: { label: string; path: string }[] = [
  { label: '.minecraft', path: ROOT_PATH },
  { label: 'resourcepacks', path: `${ROOT_PATH}/resourcepacks` },
  { label: 'screenshots', path: `${ROOT_PATH}/screenshots` },
  { label: 'saves', path: `${ROOT_PATH}/saves` },
  { label: 'logs', path: `${ROOT_PATH}/logs` },
  { label: 'crash-reports', path: `${ROOT_PATH}/crash-reports` },
  { label: 'config', path: `${ROOT_PATH}/config` },
];

export interface FileManagerController {
  setBridge: (bridge: VfsBridge | null) => void;
  open: (initialPath?: string) => void;
  close: () => void;
  isOpen: () => boolean;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(ms: number): string {
  if (!ms) return '-';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function normalizePath(raw?: string): string {
  if (!raw) return ROOT_PATH;
  let p = raw.trim().replace(/\\/g, '/');
  if (!p.startsWith(ROOT_PATH)) {
    p = `${ROOT_PATH}/${p.replace(/^\/+/, '')}`;
  }
  p = p.replace(/\/+/g, '/').replace(/\/$/, '');
  return p.startsWith(ROOT_PATH) ? p : ROOT_PATH;
}

function parentPath(p: string): string {
  const norm = normalizePath(p);
  if (norm === ROOT_PATH) return ROOT_PATH;
  const idx = norm.lastIndexOf('/');
  const parent = idx > 0 ? norm.slice(0, idx) : ROOT_PATH;
  return parent.startsWith(ROOT_PATH) ? parent : ROOT_PATH;
}

export function createFileManagerModal(container: HTMLElement): FileManagerController {
  const overlay = document.createElement('div');
  overlay.id = 'mw-file-manager-modal';
  overlay.className = 'mw-fm-overlay is-hidden';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Minecraft 仮想ファイルマネージャー');

  overlay.innerHTML = `
    <div class="mw-fm-dialog">
      <div class="mw-fm-header">
        <div class="mw-fm-title-wrap">
          <span class="mw-fm-title">ファイルマネージャー (/files/.minecraft)</span>
          <span id="mw-fm-status" class="mw-fm-status mw-mono"></span>
        </div>
        <button id="mw-fm-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm" style="color:#EDEDED;">閉じる</button>
      </div>
      <div class="mw-fm-quickbar" id="mw-fm-quickbar"></div>
      <div class="mw-fm-toolbar">
        <button id="mw-fm-up-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm" style="background:#111111;color:#EDEDED;border-color:#525252;">.. 上へ</button>
        <div id="mw-fm-path" class="mw-fm-path mw-mono">${ROOT_PATH}</div>
        <div class="mw-fm-toolbar-actions">
          <button id="mw-fm-mkdir-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm" style="background:#111111;color:#EDEDED;border-color:#525252;">新規フォルダ</button>
          <button id="mw-fm-upload-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm" style="background:#111111;color:#EDEDED;border-color:#737373;">アップロード</button>
          <button id="mw-fm-refresh-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm" style="color:#EDEDED;">更新</button>
          <input id="mw-fm-upload-input" type="file" multiple class="is-hidden" />
        </div>
      </div>
      <div id="mw-fm-list" class="mw-fm-list mw-mono"></div>
      <div class="mw-fm-footer">
        リソースパック (.zip) やスクリーンショット (.png) をブラウザから直接アップロード・ダウンロードできます（このウィンドウへのドラッグ＆ドロップにも対応）
      </div>
    </div>
  `;

  container.appendChild(overlay);

  const dialog = overlay.querySelector<HTMLElement>('.mw-fm-dialog')!;
  const quickbar = overlay.querySelector<HTMLElement>('#mw-fm-quickbar')!;
  const pathEl = overlay.querySelector<HTMLElement>('#mw-fm-path')!;
  const statusEl = overlay.querySelector<HTMLElement>('#mw-fm-status')!;
  const listEl = overlay.querySelector<HTMLElement>('#mw-fm-list')!;
  const closeBtn = overlay.querySelector<HTMLButtonElement>('#mw-fm-close-btn')!;
  const upBtn = overlay.querySelector<HTMLButtonElement>('#mw-fm-up-btn')!;
  const mkdirBtn = overlay.querySelector<HTMLButtonElement>('#mw-fm-mkdir-btn')!;
  const uploadBtn = overlay.querySelector<HTMLButtonElement>('#mw-fm-upload-btn')!;
  const refreshBtn = overlay.querySelector<HTMLButtonElement>('#mw-fm-refresh-btn')!;
  const uploadInput = overlay.querySelector<HTMLInputElement>('#mw-fm-upload-input')!;

  let bridge: VfsBridge | null = null;
  let currentPath = ROOT_PATH;
  let openState = false;
  let busy = false;

  const setStatus = (text: string, isError = false): void => {
    statusEl.textContent = text;
    statusEl.classList.toggle('is-error', isError);
  };

  for (const q of QUICK_DIRS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mw-fm-quick-btn';
    btn.textContent = q.label;
    btn.dataset.path = q.path;
    btn.addEventListener('click', () => {
      void loadDir(q.path);
    });
    quickbar.appendChild(btn);
  }

  const updateQuickbarActive = (): void => {
    for (const btn of quickbar.querySelectorAll<HTMLButtonElement>('.mw-fm-quick-btn')) {
      btn.classList.toggle('is-active', btn.dataset.path === currentPath);
    }
  };

  const renderEntries = (entries: VfsEntry[]): void => {
    listEl.textContent = '';
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'mw-fm-empty';
      empty.textContent = 'このフォルダは空です。ファイルをドラッグ＆ドロップするか「アップロード」で追加できます。';
      listEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of entries) {
      const fullPath = `${currentPath}/${entry.name}`;
      const row = document.createElement('div');
      row.className = `mw-fm-row ${entry.isDir ? 'is-dir' : 'is-file'}`;

      const nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'mw-fm-name';
      nameBtn.textContent = entry.isDir ? `[DIR] ${entry.name}` : entry.name;
      nameBtn.title = fullPath;
      if (entry.isDir) {
        nameBtn.addEventListener('click', () => void loadDir(fullPath));
      } else {
        nameBtn.addEventListener('click', () => void downloadFile(fullPath, entry.name));
      }

      const meta = document.createElement('span');
      meta.className = 'mw-fm-meta';
      meta.textContent = entry.isDir ? formatDate(entry.mtime) : `${formatBytes(entry.size)} · ${formatDate(entry.mtime)}`;

      const actions = document.createElement('div');
      actions.className = 'mw-fm-row-actions';

      if (!entry.isDir) {
        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'mw-fm-act-btn';
        dlBtn.textContent = '保存';
        dlBtn.addEventListener('click', () => void downloadFile(fullPath, entry.name));
        actions.appendChild(dlBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mw-fm-act-btn is-danger';
      delBtn.textContent = '削除';
      delBtn.addEventListener('click', () => void deleteEntry(fullPath, entry.name, entry.isDir));
      actions.appendChild(delBtn);

      row.appendChild(nameBtn);
      row.appendChild(meta);
      row.appendChild(actions);
      frag.appendChild(row);
    }
    listEl.appendChild(frag);
  };

  const loadDir = async (dirPath: string): Promise<void> => {
    const target = normalizePath(dirPath);
    currentPath = target;
    pathEl.textContent = currentPath;
    upBtn.disabled = currentPath === ROOT_PATH;
    updateQuickbarActive();

    if (!bridge) {
      listEl.textContent = '';
      const msg = document.createElement('div');
      msg.className = 'mw-fm-empty';
      msg.textContent = 'JVM の起動完了を待機しています...';
      listEl.appendChild(msg);
      setStatus('待機中');
      return;
    }

    busy = true;
    setStatus('読み込み中...');
    try {
      const res = await bridge.list(target);
      currentPath = normalizePath(res.path);
      pathEl.textContent = currentPath;
      upBtn.disabled = currentPath === ROOT_PATH;
      updateQuickbarActive();
      renderEntries(res.entries);
      setStatus(`${res.entries.length} 件`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      busy = false;
    }
  };

  const downloadFile = async (filePath: string, fallbackName: string): Promise<void> => {
    if (!bridge || busy) return;
    busy = true;
    setStatus(`${fallbackName} を取得中...`);
    try {
      const res = await bridge.read(filePath);
      const blob = new Blob([res.data.slice()], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.name || fallbackName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setStatus(`${res.name || fallbackName} をダウンロードしました`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      busy = false;
    }
  };

  const uploadFiles = async (files: FileList | File[]): Promise<void> => {
    if (!bridge || files.length === 0) return;
    busy = true;
    try {
      let count = 0;
      for (const f of Array.from(files)) {
        const safeName = (f.name || 'file').replace(/[\\/\x00-\x1f]/g, '_');
        setStatus(`アップロード中: ${safeName} (${count + 1}/${files.length})`);
        const buf = new Uint8Array(await f.arrayBuffer());
        await bridge.write(`${currentPath}/${safeName}`, buf);
        count++;
      }
      setStatus(`${count} 件アップロードしました`);
      await loadDir(currentPath);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      busy = false;
    }
  };

  const deleteEntry = async (targetPath: string, name: string, isDir: boolean): Promise<void> => {
    if (!bridge || busy) return;
    const confirmed = window.confirm(
      isDir
        ? `フォルダ「${name}」とその中身をすべて削除しますか？`
        : `ファイル「${name}」を削除しますか？`,
    );
    if (!confirmed) return;
    busy = true;
    setStatus(`削除中: ${name}`);
    try {
      await bridge.delete(targetPath);
      await loadDir(currentPath);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      busy = false;
    }
  };

  closeBtn.addEventListener('click', () => close());
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  upBtn.addEventListener('click', () => void loadDir(parentPath(currentPath)));
  refreshBtn.addEventListener('click', () => void loadDir(currentPath));
  uploadBtn.addEventListener('click', () => uploadInput.click());
  uploadInput.addEventListener('change', () => {
    if (uploadInput.files && uploadInput.files.length > 0) {
      void uploadFiles(uploadInput.files);
      uploadInput.value = '';
    }
  });
  mkdirBtn.addEventListener('click', () => {
    if (!bridge || busy) return;
    const name = window.prompt('新規フォルダ名を入力してください:');
    if (!name || !name.trim()) return;
    const safe = name.trim().replace(/[\\/\x00-\x1f]/g, '_');
    void bridge
      .mkdir(`${currentPath}/${safe}`)
      .then(() => loadDir(currentPath))
      .catch((err) => setStatus(err instanceof Error ? err.message : String(err), true));
  });

  dialog.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dialog.classList.add('is-drag-over');
  });
  dialog.addEventListener('dragleave', (e) => {
    if (e.target === dialog) dialog.classList.remove('is-drag-over');
  });
  dialog.addEventListener('drop', (e) => {
    dialog.classList.remove('is-drag-over');
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    e.stopPropagation();
    void uploadFiles(e.dataTransfer.files);
  });

  const onEsc = (e: KeyboardEvent): void => {
    if (openState && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  window.addEventListener('keydown', onEsc, true);

  const open = (initialPath?: string): void => {
    if (typeof document !== 'undefined' && document.pointerLockElement) {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore
      }
    }
    openState = true;
    overlay.classList.remove('is-hidden');
    void loadDir(initialPath ?? currentPath);
  };

  const close = (): void => {
    openState = false;
    overlay.classList.add('is-hidden');
  };

  return {
    setBridge(next: VfsBridge | null) {
      bridge = next;
      if (openState && bridge) {
        void loadDir(currentPath);
      }
    },
    open,
    close,
    isOpen: () => openState,
  };
}
