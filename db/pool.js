import pg from 'pg';
import { loadEnv } from './env.js';

loadEnv();

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    'DATABASE_URL is missing. Run `neon link` or copy .env.example to .env.local with your Neon connection string.'
  );
}

/**
 * Shared pooled PostgreSQL client for application queries.
 */
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

// Prevent idle client disconnects (e.g., Neon scale-to-zero) from crashing the server.
pool.on('error', (err) => {
  if (err?.code === '57P01' || err?.code === 'ECONNRESET') return;
  console.error('Unexpected Postgres pool error:', err.message);
});
