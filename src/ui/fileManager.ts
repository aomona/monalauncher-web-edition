import { L, onLocaleChange } from '../i18n';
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
  overlay.setAttribute('aria-label', L('Minecraft 仮想ファイルマネージャー', 'Minecraft Virtual File Manager'));

  overlay.innerHTML = `
    <div class="mw-fm-dialog">
      <div class="mw-fm-header">
        <div class="mw-fm-title-wrap">
          <span id="mw-fm-title" class="mw-fm-title"></span>
          <span id="mw-fm-status" class="mw-fm-status mw-mono"></span>
        </div>
        <button id="mw-fm-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm" style="color:#EDEDED;"></button>
      </div>
      <div class="mw-fm-quickbar" id="mw-fm-quickbar"></div>
      <div class="mw-fm-toolbar">
        <button id="mw-fm-up-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm" style="background:#111111;color:#EDEDED;border-color:#525252;"></button>
        <div id="mw-fm-path" class="mw-fm-path mw-mono">${ROOT_PATH}</div>
        <div class="mw-fm-toolbar-actions">
          <button id="mw-fm-mkdir-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm" style="background:#111111;color:#EDEDED;border-color:#525252;"></button>
          <button id="mw-fm-upload-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm" style="background:#111111;color:#EDEDED;border-color:#737373;"></button>
          <button id="mw-fm-refresh-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm" style="color:#EDEDED;"></button>
          <input id="mw-fm-upload-input" type="file" multiple class="is-hidden" />
        </div>
      </div>
      <div id="mw-fm-list" class="mw-fm-list mw-mono"></div>
      <div id="mw-fm-footer" class="mw-fm-footer"></div>
    </div>
  `;

  container.appendChild(overlay);

  const dialog = overlay.querySelector<HTMLElement>('.mw-fm-dialog')!;
  const titleEl = overlay.querySelector<HTMLElement>('#mw-fm-title')!;
  const footerEl = overlay.querySelector<HTMLElement>('#mw-fm-footer')!;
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

  const applyLocale = (): void => {
    overlay.setAttribute('aria-label', L('Minecraft 仮想ファイルマネージャー', 'Minecraft Virtual File Manager'));
    titleEl.textContent = L('ファイルマネージャー (/files/.minecraft)', 'File Manager (/files/.minecraft)');
    closeBtn.textContent = L('閉じる', 'Close');
    upBtn.textContent = L('.. 上へ', '.. Up');
    mkdirBtn.textContent = L('新規フォルダ', 'New Folder');
    uploadBtn.textContent = L('アップロード', 'Upload');
    refreshBtn.textContent = L('更新', 'Refresh');
    footerEl.textContent = L(
      'リソースパック (.zip) やスクリーンショット (.png) をブラウザから直接アップロード・ダウンロードできます（このウィンドウへのドラッグ＆ドロップにも対応）',
      'Upload or download resource packs (.zip), screenshots (.png), and saves directly in your browser (drag & drop onto this window is also supported).',
    );
  };
  applyLocale();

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
      empty.textContent = L(
        'このフォルダは空です。ファイルをドラッグ＆ドロップするか「アップロード」で追加できます。',
        'This folder is empty. Drag & drop files here or click "Upload" to add files.',
      );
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
        dlBtn.textContent = L('保存', 'Save');
        dlBtn.addEventListener('click', () => void downloadFile(fullPath, entry.name));
        actions.appendChild(dlBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mw-fm-act-btn is-danger';
      delBtn.textContent = L('削除', 'Delete');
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
      msg.textContent = L('JVM の起動完了を待機しています...', 'Waiting for JVM startup to complete...');
      listEl.appendChild(msg);
      setStatus(L('待機中', 'Waiting'));
      return;
    }

    busy = true;
    setStatus(L('読み込み中...', 'Loading...'));
    try {
      const res = await bridge.list(target);
      currentPath = normalizePath(res.path);
      pathEl.textContent = currentPath;
      upBtn.disabled = currentPath === ROOT_PATH;
      updateQuickbarActive();
      renderEntries(res.entries);
      setStatus(L(`${res.entries.length} 件`, `${res.entries.length} item${res.entries.length === 1 ? '' : 's'}`));
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      busy = false;
    }
  };

  const downloadFile = async (filePath: string, fallbackName: string): Promise<void> => {
    if (!bridge || busy) return;
    busy = true;
    setStatus(L(`${fallbackName} を取得中...`, `Downloading ${fallbackName}...`));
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
      setStatus(L(`${res.name || fallbackName} をダウンロードしました`, `Downloaded ${res.name || fallbackName}`));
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
        setStatus(
          L(
            `アップロード中: ${safeName} (${count + 1}/${files.length})`,
            `Uploading: ${safeName} (${count + 1}/${files.length})`,
          ),
        );
        const buf = new Uint8Array(await f.arrayBuffer());
        await bridge.write(`${currentPath}/${safeName}`, buf);
        count++;
      }
      setStatus(L(`${count} 件アップロードしました`, `Uploaded ${count} file${count === 1 ? '' : 's'}`));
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
        ? L(
            `フォルダ「${name}」とその中身をすべて削除しますか？`,
            `Delete folder "${name}" and all its contents?`,
          )
        : L(`ファイル「${name}」を削除しますか？`, `Delete file "${name}"?`),
    );
    if (!confirmed) return;
    busy = true;
    setStatus(L(`削除中: ${name}`, `Deleting: ${name}`));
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
    const name = window.prompt(L('新規フォルダ名を入力してください:', 'Enter new folder name:'));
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

  onLocaleChange(() => {
    applyLocale();
    if (openState) {
      void loadDir(currentPath);
    }
  });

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
