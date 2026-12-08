import crypto from 'node:crypto';
import { pool } from '../db/pool.js';

function genId() {
  return Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

export function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

async function readJsonBody(req) {
  // Vercel's Node runtime may pre-parse req.body before invoking the handler.
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      const trimmed = req.body.trim();
      if (!trimmed) return {};
      try {
        return JSON.parse(trimmed);
      } catch {
        const err = new Error('Invalid JSON payload');
        err.status = 400;
        throw err;
      }
    }
    return req.body && typeof req.body === 'object' ? req.body : {};
  }

  const chunks = [];
  let totalSize = 0;
  const maxBytes = 1024 * 1024; // 1 MiB

  for await (const chunk of req) {
    totalSize += chunk.length;
    if (totalSize > maxBytes) {
      const err = new Error('Request body too large');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};

  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON payload');
    err.status = 400;
    throw err;
  }
}

function normalizeHttpUrl(input) {
  if (typeof input !== 'string') return null;
  let trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function extractDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

async function ensureFolderExists(client, folderId) {
  const { rowCount } = await client.query('SELECT 1 FROM folders WHERE id = $1', [folderId]);
  return rowCount > 0;
}

async function isDescendantOrSelf(client, candidateParentId, folderId) {
  const { rows } = await client.query(
    `WITH RECURSIVE tree AS (
       SELECT id FROM folders WHERE id = $1
       UNION ALL
       SELECT f.id FROM folders f INNER JOIN tree t ON f.parent_id = t.id
     )
     SELECT 1 FROM tree WHERE id = $2 LIMIT 1`,
    [folderId, candidateParentId]
  );
  return rows.length > 0;
}

export async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/health') {
    await pool.query('SELECT 1');
    return sendJson(res, 200, { ok: true, database: 'neon-postgres' });
  }

  if (method === 'GET' && pathname === '/api/data') {
    const [foldersRes, bookmarksRes] = await Promise.all([
      pool.query(
        `SELECT id, name, parent_id AS "parentId", created_at AS "createdAt"
         FROM folders
         ORDER BY CASE WHEN id = 'root' THEN 0 ELSE 1 END, created_at ASC, name ASC`
      ),
      pool.query(
        `SELECT id, title, url, folder_id AS "folderId", created_at AS "createdAt"
         FROM bookmarks
         ORDER BY created_at DESC`
      ),
    ]);
    return sendJson(res, 200, {
      folders: foldersRes.rows,
      bookmarks: bookmarksRes.rows,
    });
  }

  if (method === 'POST' && pathname === '/api/folders') {
    const body = await readJsonBody(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const parentId = typeof body.parentId === 'string' && body.parentId.trim() ? body.parentId.trim() : 'root';

    if (!name) return sendError(res, 400, 'Folder name is required');
    if (name.length > 120) return sendError(res, 400, 'Folder name must be 120 characters or fewer');

    if (!(await ensureFolderExists(pool, parentId))) {
      return sendError(res, 404, 'Parent folder not found');
    }

    const id = genId();
    const { rows } = await pool.query(
      `INSERT INTO folders (id, name, parent_id)
       VALUES ($1, $2, $3)
       RETURNING id, name, parent_id AS "parentId", created_at AS "createdAt"`,
      [id, name, parentId]
    );
    return sendJson(res, 201, rows[0]);
  }

  const folderMatch = pathname.match(/^\/api\/folders\/([^/]+)$/);
  if (folderMatch) {
    const id = decodeURIComponent(folderMatch[1]);

    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const { rows: existingRows } = await pool.query(
        'SELECT id, name, parent_id AS "parentId" FROM folders WHERE id = $1',
        [id]
      );
      if (existingRows.length === 0) return sendError(res, 404, 'Folder not found');

      const existing = existingRows[0];
      const nextName = typeof body.name === 'string' ? body.name.trim() : existing.name;
      if (!nextName) return sendError(res, 400, 'Folder name cannot be empty');
      if (nextName.length > 120) return sendError(res, 400, 'Folder name must be 120 characters or fewer');

      let nextParentId = existing.parentId;
      if (body.parentId !== undefined && body.parentId !== existing.parentId) {
        if (id === 'root') return sendError(res, 400, 'Root folder cannot have a parent');
        if (typeof body.parentId !== 'string' || !body.parentId.trim()) {
          return sendError(res, 400, 'Invalid parent folder');
        }
        nextParentId = body.parentId.trim();
        if (!(await ensureFolderExists(pool, nextParentId))) {
          return sendError(res, 404, 'Target parent folder not found');
        }
        if (await isDescendantOrSelf(pool, nextParentId, id)) {
          return sendError(res, 400, 'Cannot move a folder inside itself');
        }
      }

      const { rows } = await pool.query(
        `UPDATE folders
         SET name = $1, parent_id = $2
         WHERE id = $3
         RETURNING id, name, parent_id AS "parentId", created_at AS "createdAt"`,
        [nextName, nextParentId, id]
      );
      return sendJson(res, 200, rows[0]);
    }

    if (method === 'DELETE') {
      if (id === 'root') return sendError(res, 400, 'Cannot delete root folder');
      const { rowCount } = await pool.query('DELETE FROM folders WHERE id = $1', [id]);
      if (rowCount === 0) return sendError(res, 404, 'Folder not found');
      return sendJson(res, 200, { deleted: true, id });
    }
  }

  if (method === 'POST' && pathname === '/api/bookmarks') {
    const body = await readJsonBody(req);
    const normalizedUrl = normalizeHttpUrl(body.url);
    if (!normalizedUrl) return sendError(res, 400, 'Please enter a valid http or https URL');

    const rawTitle = typeof body.title === 'string' ? body.title.trim() : '';
    const title = rawTitle || extractDomain(normalizedUrl);
    const folderId = typeof body.folderId === 'string' && body.folderId.trim() ? body.folderId.trim() : 'root';

    if (title.length > 200) return sendError(res, 400, 'Title must be 200 characters or fewer');
    if (!(await ensureFolderExists(pool, folderId))) {
      return sendError(res, 404, 'Target folder not found');
    }

    const id = genId();
    const { rows } = await pool.query(
      `INSERT INTO bookmarks (id, title, url, folder_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id, title, url, folder_id AS "folderId", created_at AS "createdAt"`,
      [id, title, normalizedUrl, folderId]
    );
    return sendJson(res, 201, rows[0]);
  }

  const bookmarkMatch = pathname.match(/^\/api\/bookmarks\/([^/]+)$/);
  if (bookmarkMatch) {
    const id = decodeURIComponent(bookmarkMatch[1]);

    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const { rows: existingRows } = await pool.query(
        'SELECT id, title, url, folder_id AS "folderId" FROM bookmarks WHERE id = $1',
        [id]
      );
      if (existingRows.length === 0) return sendError(res, 404, 'Bookmark not found');

      const existing = existingRows[0];
      const nextUrl = body.url !== undefined ? normalizeHttpUrl(body.url) : existing.url;
      if (!nextUrl) return sendError(res, 400, 'Please enter a valid http or https URL');

      const rawTitle = body.title !== undefined
        ? (typeof body.title === 'string' ? body.title.trim() : '')
        : existing.title;
      const nextTitle = rawTitle || extractDomain(nextUrl);
      const nextFolderId = typeof body.folderId === 'string' && body.folderId.trim()
        ? body.folderId.trim()
        : existing.folderId;

      if (nextTitle.length > 200) return sendError(res, 400, 'Title must be 200 characters or fewer');
      if (!(await ensureFolderExists(pool, nextFolderId))) {
        return sendError(res, 404, 'Target folder not found');
      }

      const { rows } = await pool.query(
        `UPDATE bookmarks
         SET title = $1, url = $2, folder_id = $3
         WHERE id = $4
         RETURNING id, title, url, folder_id AS "folderId", created_at AS "createdAt"`,
        [nextTitle, nextUrl, nextFolderId, id]
      );
      return sendJson(res, 200, rows[0]);
    }

    if (method === 'DELETE') {
      const { rowCount } = await pool.query('DELETE FROM bookmarks WHERE id = $1', [id]);
      if (rowCount === 0) return sendError(res, 404, 'Bookmark not found');
      return sendJson(res, 200, { deleted: true, id });
    }
  }

  if (method === 'POST' && pathname === '/api/import') {
    const body = await readJsonBody(req);
    const incomingFolders = Array.isArray(body.folders) ? body.folders : [];
    const incomingBookmarks = Array.isArray(body.bookmarks) ? body.bookmarks : [];

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const pending = incomingFolders.filter(
        (f) => f && typeof f.id === 'string' && f.id !== 'root' && typeof f.name === 'string' && f.name.trim()
      );
      const inserted = new Set(['root']);
      const { rows: existingFolderRows } = await client.query('SELECT id FROM folders');
      for (const r of existingFolderRows) inserted.add(r.id);

      let importedFolders = 0;
      let progress = true;
      while (pending.length > 0 && progress) {
        progress = false;
        for (let i = pending.length - 1; i >= 0; i -= 1) {
          const f = pending[i];
          const parentId = typeof f.parentId === 'string' && f.parentId ? f.parentId : 'root';
          if (inserted.has(parentId)) {
            const resInsert = await client.query(
              `INSERT INTO folders (id, name, parent_id)
               VALUES ($1, $2, $3)
               ON CONFLICT (id) DO NOTHING`,
              [f.id, f.name.trim().slice(0, 120), parentId]
            );
            inserted.add(f.id);
            importedFolders += resInsert.rowCount;
            pending.splice(i, 1);
            progress = true;
          }
        }
      }

      let importedBookmarks = 0;
      for (const b of incomingBookmarks) {
        if (!b || typeof b.id !== 'string') continue;
        const normalizedUrl = normalizeHttpUrl(b.url);
        if (!normalizedUrl) continue;
        const folderId = typeof b.folderId === 'string' && inserted.has(b.folderId) ? b.folderId : 'root';
        const title = (typeof b.title === 'string' && b.title.trim())
          ? b.title.trim().slice(0, 200)
          : extractDomain(normalizedUrl);
        const resInsert = await client.query(
          `INSERT INTO bookmarks (id, title, url, folder_id)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (id) DO NOTHING`,
          [b.id, title, normalizedUrl, folderId]
        );
        importedBookmarks += resInsert.rowCount;
      }

      await client.query('COMMIT');
      return sendJson(res, 200, { importedFolders, importedBookmarks });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  return sendError(res, 404, 'API endpoint not found');
}
