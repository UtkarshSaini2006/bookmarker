-- Bookmarker PostgreSQL Schema (Lakebase Postgres on Neon)

CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT folders_root_parent_check CHECK (
    (id = 'root' AND parent_id IS NULL) OR (id <> 'root' AND parent_id IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (char_length(trim(title)) > 0),
  url TEXT NOT NULL CHECK (char_length(trim(url)) > 0),
  folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_folders_parent_id ON folders(parent_id);
CREATE INDEX IF NOT EXISTS idx_bookmarks_folder_id ON bookmarks(folder_id);

-- Ensure the root folder always exists
INSERT INTO folders (id, name, parent_id)
VALUES ('root', 'Root', NULL)
ON CONFLICT (id) DO NOTHING;
