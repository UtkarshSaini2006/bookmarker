const LEGACY_STORAGE_KEY = 'bookmarker_data';

const state = {
  folders: [{ id: 'root', name: 'Root', parentId: null }],
  bookmarks: [],
  currentFolderId: 'root',
  openFolders: new Set(['root']),
  editingItem: null,
  loading: true,
  loadError: null,
};

/* ═══════════════════════════════════════
   API CLIENT
   ═══════════════════════════════════════ */
function setSyncStatus(mode, text) {
  const el = document.getElementById('syncStatus');
  if (!el) return;
  el.className = `sync-status ${mode}`;
  el.querySelector('.sync-label').textContent = text;
}

async function apiRequest(path, options = {}) {
  if (window.location.protocol === 'file:') {
    throw new Error('Open http://localhost:3000 after running "npm start" (not file://).');
  }

  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const contentType = res.headers.get('content-type') || '';
  const payload = contentType.includes('application/json')
    ? await res.json().catch(() => ({}))
    : {};

  if (!res.ok) {
    if (res.status === 404 && !contentType.includes('application/json')) {
      throw new Error('API not reachable here. Run "npm start" and open http://localhost:3000.');
    }
    throw new Error(payload.error || `Request failed (${res.status})`);
  }
  return payload;
}

async function loadFromDatabase() {
  state.loading = true;
  state.loadError = null;
  setSyncStatus('saving', 'Connecting…');
  renderContent();

  try {
    const data = await apiRequest('/api/data');
    state.folders = data.folders?.length ? data.folders : [{ id: 'root', name: 'Root', parentId: null }];
    state.bookmarks = data.bookmarks || [];
    if (!state.folders.some((f) => f.id === state.currentFolderId)) {
      state.currentFolderId = 'root';
    }
    state.loading = false;
    setSyncStatus('synced', 'Saved to Neon');
    render();
    checkLegacyLocalStorage();
  } catch (err) {
    state.loading = false;
    state.loadError = err.message || 'Could not reach database';
    setSyncStatus('error', 'Connection issue');
    render();
    toast(state.loadError, 'error');
  }
}

/* ═══════════════════════════════════════
   LEGACY LOCALSTORAGE MIGRATION
   ═══════════════════════════════════════ */
function getLegacyLocalData() {
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const folders = Array.isArray(parsed.folders) ? parsed.folders : [];
    const bookmarks = Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [];
    const customFolders = folders.filter((f) => f && f.id !== 'root');
    if (customFolders.length === 0 && bookmarks.length === 0) return null;
    return { folders, bookmarks, customFoldersCount: customFolders.length };
  } catch {
    return null;
  }
}

function checkLegacyLocalStorage() {
  const banner = document.getElementById('migrationBanner');
  const summary = document.getElementById('migrationSummary');
  const legacy = getLegacyLocalData();
  if (!legacy) {
    banner.hidden = true;
    return;
  }
  summary.textContent = `${legacy.customFoldersCount} folder${legacy.customFoldersCount === 1 ? '' : 's'} and ${legacy.bookmarks.length} bookmark${legacy.bookmarks.length === 1 ? '' : 's'} stored locally.`;
  banner.hidden = false;
}

async function importLegacyData() {
  const legacy = getLegacyLocalData();
  if (!legacy) return;
  const btn = document.getElementById('importMigrationBtn');
  btn.disabled = true;
  setSyncStatus('saving', 'Importing…');

  try {
    const res = await apiRequest('/api/import', {
      method: 'POST',
      body: JSON.stringify({ folders: legacy.folders, bookmarks: legacy.bookmarks }),
    });
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    document.getElementById('migrationBanner').hidden = true;
    await loadFromDatabase();
    toast(`Imported ${res.importedFolders} folder(s) and ${res.importedBookmarks} bookmark(s) to Neon`);
  } catch (err) {
    setSyncStatus('error', 'Import failed');
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

/* ═══════════════════════════════════════
   TREE & FOLDER HELPERS
   ═══════════════════════════════════════ */
function getChildFolders(parentId) {
  return state.folders.filter((f) => f.parentId === parentId);
}

function getFolderBookmarks(folderId) {
  return state.bookmarks.filter((b) => b.folderId === folderId);
}

function getFolderPath(folderId) {
  const path = [];
  let current = state.folders.find((f) => f.id === folderId);
  while (current) {
    path.unshift(current);
    current = state.folders.find((f) => f.id === current.parentId);
  }
  return path;
}

function countItems(folderId) {
  let total = getFolderBookmarks(folderId).length;
  for (const child of getChildFolders(folderId)) {
    total += countItems(child.id);
  }
  return total;
}

function extractDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function searchBookmarks(query) {
  const q = query.toLowerCase().trim();
  if (!q) return null;
  return state.bookmarks.filter(
    (b) => b.title.toLowerCase().includes(q) || b.url.toLowerCase().includes(q)
  );
}

/* ═══════════════════════════════════════
   CRUD OPERATIONS (NEON BACKED)
   ═══════════════════════════════════════ */
async function createFolder(name, parentId) {
  setSyncStatus('saving', 'Saving…');
  try {
    const folder = await apiRequest('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name, parentId: parentId || state.currentFolderId }),
    });
    state.folders.push(folder);
    state.openFolders.add(folder.parentId);
    setSyncStatus('synced', 'Saved to Neon');
    render();
    toast(`Folder "${folder.name}" created`);
  } catch (err) {
    setSyncStatus('error', 'Save failed');
    toast(err.message, 'error');
  }
}

async function renameFolder(id, name) {
  setSyncStatus('saving', 'Saving…');
  try {
    const updated = await apiRequest(`/api/folders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
    const idx = state.folders.findIndex((f) => f.id === id);
    if (idx !== -1) state.folders[idx] = updated;
    setSyncStatus('synced', 'Saved to Neon');
    render();
    toast(`Renamed to "${updated.name}"`);
  } catch (err) {
    setSyncStatus('error', 'Save failed');
    toast(err.message, 'error');
  }
}

function collectDescendantIds(folderId) {
  const ids = new Set([folderId]);
  for (const child of getChildFolders(folderId)) {
    for (const id of collectDescendantIds(child.id)) ids.add(id);
  }
  return ids;
}

async function deleteFolder(id) {
  if (id === 'root') return;
  setSyncStatus('saving', 'Saving…');
  try {
    await apiRequest(`/api/folders/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const removedIds = collectDescendantIds(id);
    state.bookmarks = state.bookmarks.filter((b) => !removedIds.has(b.folderId));
    state.folders = state.folders.filter((f) => !removedIds.has(f.id));
    if (removedIds.has(state.currentFolderId)) {
      state.currentFolderId = 'root';
    }
    setSyncStatus('synced', 'Saved to Neon');
    render();
    toast('Folder deleted');
  } catch (err) {
    setSyncStatus('error', 'Delete failed');
    toast(err.message, 'error');
  }
}

async function createBookmark(title, url, folderId) {
  setSyncStatus('saving', 'Saving…');
  try {
    const bookmark = await apiRequest('/api/bookmarks', {
      method: 'POST',
      body: JSON.stringify({ title, url, folderId: folderId || state.currentFolderId }),
    });
    state.bookmarks.unshift(bookmark);
    setSyncStatus('synced', 'Saved to Neon');
    render();
    toast(`"${bookmark.title}" saved`);
  } catch (err) {
    setSyncStatus('error', 'Save failed');
    toast(err.message, 'error');
  }
}

async function updateBookmark(id, title, url, folderId) {
  setSyncStatus('saving', 'Saving…');
  try {
    const updated = await apiRequest(`/api/bookmarks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title, url, folderId }),
    });
    const idx = state.bookmarks.findIndex((b) => b.id === id);
    if (idx !== -1) state.bookmarks[idx] = updated;
    setSyncStatus('synced', 'Saved to Neon');
    render();
    toast('Bookmark updated');
  } catch (err) {
    setSyncStatus('error', 'Save failed');
    toast(err.message, 'error');
  }
}

async function deleteBookmark(id) {
  setSyncStatus('saving', 'Saving…');
  try {
    await apiRequest(`/api/bookmarks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.bookmarks = state.bookmarks.filter((b) => b.id !== id);
    setSyncStatus('synced', 'Saved to Neon');
    render();
    toast('Bookmark deleted');
  } catch (err) {
    setSyncStatus('error', 'Delete failed');
    toast(err.message, 'error');
  }
}

/* ═══════════════════════════════════════
   RENDERING — SIDEBAR TREE
   ═══════════════════════════════════════ */
function renderTree() {
  const container = document.getElementById('sidebarTree');
  container.innerHTML = '';
  container.appendChild(buildTreeNode('root'));
}

function buildTreeNode(folderId) {
  const folder = state.folders.find((f) => f.id === folderId);
  if (!folder) return document.createDocumentFragment();

  const children = getChildFolders(folderId);
  const isOpen = state.openFolders.has(folderId);
  const isActive = state.currentFolderId === folderId;
  const count = countItems(folderId);

  const item = document.createElement('div');
  item.className = 'tree-item';

  const row = document.createElement('div');
  row.className = 'tree-row' + (isActive ? ' active' : '');

  const chevron = document.createElement('span');
  chevron.className = 'tree-chevron' + (isOpen ? ' open' : '') + (children.length === 0 ? ' hidden' : '');
  chevron.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="9 18 15 12 9 6"></polyline></svg>`;
  chevron.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.openFolders.has(folderId)) state.openFolders.delete(folderId);
    else state.openFolders.add(folderId);
    renderTree();
  });

  const icon = document.createElement('span');
  icon.className = 'tree-icon';
  icon.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`;

  const label = document.createElement('span');
  label.className = 'tree-label';
  label.textContent = folder.name;

  const countEl = document.createElement('span');
  countEl.className = 'tree-count';
  countEl.textContent = String(count);

  row.append(chevron, icon, label, countEl);
  row.addEventListener('click', () => {
    state.currentFolderId = folderId;
    state.openFolders.add(folderId);
    render();
  });
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showContextMenu(e, 'folder', folder);
  });

  item.appendChild(row);

  if (children.length > 0) {
    const childContainer = document.createElement('div');
    childContainer.className = 'tree-children' + (isOpen ? ' open' : '');
    for (const child of children) {
      childContainer.appendChild(buildTreeNode(child.id));
    }
    item.appendChild(childContainer);
  }

  return item;
}

/* ═══════════════════════════════════════
   RENDERING — MAIN CONTENT
   ═══════════════════════════════════════ */
function renderContent() {
  const container = document.getElementById('content');
  const titleEl = document.getElementById('currentTitle');
  const breadcrumbEl = document.getElementById('breadcrumb');

  if (state.loading) {
    container.innerHTML = emptyHTML('Loading your bookmarks…', 'Connecting to Neon PostgreSQL');
    return;
  }

  if (state.loadError) {
    container.innerHTML = `
      ${emptyHTML('Connection issue', state.loadError)}
      <div style="display:flex;justify-content:center;margin-top:-64px;">
        <button class="btn primary" id="retryLoadBtn" type="button">Retry Connection</button>
      </div>
    `;
    document.getElementById('retryLoadBtn').addEventListener('click', loadFromDatabase);
    return;
  }

  const searchQuery = document.getElementById('searchInput').value;
  const searchResults = searchBookmarks(searchQuery);

  if (searchResults !== null) {
    titleEl.textContent = `Search Results (${searchResults.length})`;
    breadcrumbEl.innerHTML = '';
    container.innerHTML = '';
    if (searchResults.length === 0) {
      container.innerHTML = emptyHTML('No results found', 'Try a different keyword or URL');
      return;
    }
    const grid = document.createElement('div');
    grid.className = 'grid';
    for (const bm of searchResults) {
      grid.appendChild(createBookmarkCard(bm));
    }
    container.appendChild(grid);
    return;
  }

  const folder = state.folders.find((f) => f.id === state.currentFolderId) || state.folders[0];
  titleEl.textContent = folder.name;

  const path = getFolderPath(folder.id);
  breadcrumbEl.innerHTML = '';
  path.forEach((f, idx) => {
    const span = document.createElement('span');
    if (idx === path.length - 1) {
      span.className = 'current';
      span.textContent = f.name;
    } else {
      span.textContent = f.name;
      span.addEventListener('click', () => {
        state.currentFolderId = f.id;
        render();
      });
    }
    breadcrumbEl.appendChild(span);
    if (idx < path.length - 1) {
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = '›';
      breadcrumbEl.appendChild(sep);
    }
  });

  const childFolders = getChildFolders(folder.id);
  const bookmarks = getFolderBookmarks(folder.id);
  container.innerHTML = '';

  if (childFolders.length === 0 && bookmarks.length === 0) {
    container.innerHTML = emptyHTML(
      'Nothing here yet',
      'Add a bookmark or create a folder to organize your links'
    );
    return;
  }

  const grid = document.createElement('div');
  grid.className = 'grid';
  for (const child of childFolders) {
    grid.appendChild(createFolderCard(child));
  }
  for (const bm of bookmarks) {
    grid.appendChild(createBookmarkCard(bm));
  }
  container.appendChild(grid);
}

function createFolderCard(folder) {
  const card = document.createElement('div');
  card.className = 'card';
  const count = countItems(folder.id);

  card.innerHTML = `
    <div class="card-top">
      <div class="card-icon folder">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
        </svg>
      </div>
      <div class="card-info">
        <div class="card-title">${esc(folder.name)}</div>
        <div class="card-meta">${count} item${count === 1 ? '' : 's'}</div>
      </div>
    </div>
    <div class="card-actions">
      <button class="icon-btn edit-btn" title="Rename" aria-label="Rename folder">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
      </button>
      <button class="icon-btn del-btn" title="Delete" aria-label="Delete folder">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 0V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2"></path></svg>
      </button>
    </div>
  `;

  card.addEventListener('click', (e) => {
    if (e.target.closest('.card-actions')) return;
    state.currentFolderId = folder.id;
    state.openFolders.add(folder.id);
    render();
  });

  card.querySelector('.edit-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    state.editingItem = { type: 'folder', data: folder };
    showModal('folder');
  });

  card.querySelector('.del-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (confirm(`Delete "${folder.name}" and all its contents?`)) {
      deleteFolder(folder.id);
    }
  });

  card.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showContextMenu(e, 'folder', folder);
  });

  return card;
}

function createBookmarkCard(bm) {
  const card = document.createElement('div');
  card.className = 'card';
  const domain = extractDomain(bm.url);
  const faviconUrl = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=32`;

  card.innerHTML = `
    <div class="card-top">
      <div class="card-icon bookmark">
        <img src="${faviconUrl}" width="18" height="18" alt="" style="border-radius:3px" />
      </div>
      <div class="card-info">
        <div class="card-title">${esc(bm.title)}</div>
        <div class="card-meta">${esc(domain)}</div>
      </div>
    </div>
    <div class="card-actions">
      <button class="icon-btn edit-btn" title="Edit" aria-label="Edit bookmark">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
      </button>
      <button class="icon-btn del-btn" title="Delete" aria-label="Delete bookmark">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 0V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2"></path></svg>
      </button>
    </div>
  `;

  const img = card.querySelector('img');
  img.addEventListener('error', () => {
    img.parentElement.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>`;
  });

  card.addEventListener('click', (e) => {
    if (e.target.closest('.card-actions')) return;
    window.open(bm.url, '_blank', 'noopener,noreferrer');
  });

  card.querySelector('.edit-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    state.editingItem = { type: 'bookmark', data: bm };
    showModal('bookmark');
  });

  card.querySelector('.del-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (confirm(`Delete "${bm.title}"?`)) {
      deleteBookmark(bm.id);
    }
  });

  card.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showContextMenu(e, 'bookmark', bm);
  });

  return card;
}

function emptyHTML(title, desc) {
  return `
    <div class="empty-state">
      <div class="empty-icon">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path>
        </svg>
      </div>
      <h3>${esc(title)}</h3>
      <p>${esc(desc)}</p>
    </div>
  `;
}

/* ═══════════════════════════════════════
   MODAL
   ═══════════════════════════════════════ */
function buildFolderOptions(selectedId, parentId = 'root', depth = 0) {
  const folder = state.folders.find((f) => f.id === parentId);
  if (!folder) return '';
  const selected = folder.id === selectedId ? ' selected' : '';
  let opts = `<option value="${esc(folder.id)}"${selected}>${'— '.repeat(depth)}${esc(folder.name)}</option>`;
  for (const child of getChildFolders(parentId)) {
    opts += buildFolderOptions(selectedId, child.id, depth + 1);
  }
  return opts;
}

function showModal(type) {
  const container = document.getElementById('modalContainer');
  const isEditing = state.editingItem && state.editingItem.type === type;
  const item = isEditing ? state.editingItem.data : null;
  const defaultFolderId = isEditing && type === 'bookmark' ? item.folderId : state.currentFolderId;

  if (type === 'folder') {
    container.innerHTML = `
      <div class="modal-overlay" id="modalOverlay">
        <div class="modal" role="dialog" aria-modal="true">
          <div class="modal-header">
            <h3>${isEditing ? 'Rename Folder' : 'New Folder'}</h3>
            <button class="icon-btn" id="modalCloseBtn" aria-label="Close">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
          </div>
          <div class="modal-body">
            <div class="form-group">
              <label for="folderNameInput">Folder Name</label>
              <input type="text" id="folderNameInput" placeholder="Reading List" value="${isEditing ? esc(item.name) : ''}" />
            </div>
            ${!isEditing ? `
              <div class="form-group">
                <label for="parentFolderSelect">Parent Folder</label>
                <select id="parentFolderSelect">${buildFolderOptions(state.currentFolderId)}</select>
              </div>
            ` : ''}
          </div>
          <div class="modal-footer">
            <button class="btn" id="modalCancelBtn" type="button">Cancel</button>
            <button class="btn primary" id="modalSubmitBtn" type="button">${isEditing ? 'Save' : 'Create'}</button>
          </div>
        </div>
      </div>
    `;
  } else {
    container.innerHTML = `
      <div class="modal-overlay" id="modalOverlay">
        <div class="modal" role="dialog" aria-modal="true">
          <div class="modal-header">
            <h3>${isEditing ? 'Edit Bookmark' : 'Add Bookmark'}</h3>
            <button class="icon-btn" id="modalCloseBtn" aria-label="Close">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
          </div>
          <div class="modal-body">
            <div class="form-group">
              <label for="bookmarkUrlInput">URL</label>
              <input type="url" id="bookmarkUrlInput" placeholder="https://example.com" value="${isEditing ? esc(item.url) : ''}" />
            </div>
            <div class="form-group">
              <label for="bookmarkTitleInput">Title (optional)</label>
              <input type="text" id="bookmarkTitleInput" placeholder="My Website" value="${isEditing ? esc(item.title) : ''}" />
            </div>
            <div class="form-group">
              <label for="bookmarkFolderSelect">Folder</label>
              <select id="bookmarkFolderSelect">${buildFolderOptions(defaultFolderId)}</select>
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn" id="modalCancelBtn" type="button">Cancel</button>
            <button class="btn primary" id="modalSubmitBtn" type="button">${isEditing ? 'Save' : 'Add'}</button>
          </div>
        </div>
      </div>
    `;
  }

  document.getElementById('modalOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'modalOverlay') closeModal();
  });
  document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
  document.getElementById('modalCancelBtn').addEventListener('click', closeModal);
  document.getElementById('modalSubmitBtn').addEventListener('click', () => {
    if (type === 'folder') submitFolderModal();
    else submitBookmarkModal();
  });

  const firstInput = container.querySelector('input');
  if (firstInput) setTimeout(() => firstInput.focus(), 40);

  container.querySelectorAll('input').forEach((input) => {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (type === 'folder') submitFolderModal();
        else submitBookmarkModal();
      }
    });
  });
}

function closeModal() {
  document.getElementById('modalContainer').innerHTML = '';
  state.editingItem = null;
}

async function submitFolderModal() {
  const name = document.getElementById('folderNameInput').value.trim();
  if (!name) {
    toast('Please enter a folder name', 'error');
    return;
  }
  const btn = document.getElementById('modalSubmitBtn');
  btn.disabled = true;

  if (state.editingItem?.type === 'folder') {
    const id = state.editingItem.data.id;
    closeModal();
    await renameFolder(id, name);
  } else {
    const parentId = document.getElementById('parentFolderSelect').value;
    closeModal();
    await createFolder(name, parentId);
  }
}

async function submitBookmarkModal() {
  const url = document.getElementById('bookmarkUrlInput').value.trim();
  if (!url) {
    toast('Please enter a URL', 'error');
    return;
  }
  const title = document.getElementById('bookmarkTitleInput').value.trim();
  const folderId = document.getElementById('bookmarkFolderSelect').value;
  const btn = document.getElementById('modalSubmitBtn');
  btn.disabled = true;

  if (state.editingItem?.type === 'bookmark') {
    const id = state.editingItem.data.id;
    closeModal();
    await updateBookmark(id, title, url, folderId);
  } else {
    closeModal();
    await createBookmark(title, url, folderId);
  }
}

/* ═══════════════════════════════════════
   CONTEXT MENU
   ═══════════════════════════════════════ */
function showContextMenu(event, type, item) {
  hideContextMenu();
  const menu = document.createElement('div');
  menu.className = 'context-menu';

  if (type === 'folder') {
    menu.innerHTML = `
      <button class="context-menu-item" data-action="open">Open</button>
      <button class="context-menu-item" data-action="add-bookmark">Add Bookmark Here</button>
      <button class="context-menu-item" data-action="add-subfolder">New Sub-folder</button>
      <div class="context-menu-sep"></div>
      <button class="context-menu-item" data-action="rename">Rename</button>
      ${item.id !== 'root' ? '<button class="context-menu-item danger" data-action="delete">Delete</button>' : ''}
    `;
  } else {
    menu.innerHTML = `
      <button class="context-menu-item" data-action="open-link">Open Link</button>
      <button class="context-menu-item" data-action="copy-url">Copy URL</button>
      <div class="context-menu-sep"></div>
      <button class="context-menu-item" data-action="edit">Edit</button>
      <button class="context-menu-item danger" data-action="delete">Delete</button>
    `;
  }

  let x = event.clientX;
  let y = event.clientY;
  document.getElementById('contextMenuContainer').appendChild(menu);
  const rect = menu.getBoundingClientRect();
  if (x + rect.width > window.innerWidth) x = window.innerWidth - rect.width - 8;
  if (y + rect.height > window.innerHeight) y = window.innerHeight - rect.height - 8;
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  menu.querySelectorAll('.context-menu-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.action;
      hideContextMenu();
      if (action === 'open') {
        state.currentFolderId = item.id;
        state.openFolders.add(item.id);
        render();
      } else if (action === 'add-bookmark') {
        state.currentFolderId = item.id;
        showModal('bookmark');
      } else if (action === 'add-subfolder') {
        state.currentFolderId = item.id;
        showModal('folder');
      } else if (action === 'rename') {
        state.editingItem = { type: 'folder', data: item };
        showModal('folder');
      } else if (action === 'delete') {
        if (type === 'folder') {
          if (confirm(`Delete "${item.name}" and all contents?`)) deleteFolder(item.id);
        } else {
          if (confirm(`Delete "${item.title}"?`)) deleteBookmark(item.id);
        }
      } else if (action === 'open-link') {
        window.open(item.url, '_blank', 'noopener,noreferrer');
      } else if (action === 'copy-url') {
        navigator.clipboard.writeText(item.url).then(() => toast('URL copied'));
      } else if (action === 'edit') {
        state.editingItem = { type: 'bookmark', data: item };
        showModal('bookmark');
      }
    });
  });
}

function hideContextMenu() {
  document.getElementById('contextMenuContainer').innerHTML = '';
}

/* ═══════════════════════════════════════
   TOAST & UTILS
   ═══════════════════════════════════════ */
function toast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const icon = type === 'success'
    ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="2.2"><polyline points="20 6 9 17 4 12"></polyline></svg>`
    : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--danger)" stroke-width="2.2"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>`;
  el.innerHTML = `${icon}<span>${esc(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.3s var(--ease)';
    setTimeout(() => el.remove(), 300);
  }, 2600);
}

function esc(value) {
  const div = document.createElement('div');
  div.textContent = String(value ?? '');
  return div.innerHTML;
}

function render() {
  renderTree();
  renderContent();
}

/* ═══════════════════════════════════════
   EVENT BINDINGS & INIT
   ═══════════════════════════════════════ */
document.getElementById('sidebarNewFolderBtn').addEventListener('click', () => {
  state.editingItem = null;
  showModal('folder');
});
document.getElementById('newFolderBtn').addEventListener('click', () => {
  state.editingItem = null;
  showModal('folder');
});
document.getElementById('newBookmarkBtn').addEventListener('click', () => {
  state.editingItem = null;
  showModal('bookmark');
});
document.getElementById('searchInput').addEventListener('input', () => renderContent());
document.getElementById('importMigrationBtn').addEventListener('click', importLegacyData);
document.getElementById('dismissMigrationBtn').addEventListener('click', () => {
  document.getElementById('migrationBanner').hidden = true;
});

document.addEventListener('click', hideContextMenu);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeModal();
    hideContextMenu();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    document.getElementById('searchInput').focus();
  }
});

loadFromDatabase();
