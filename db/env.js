import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Load environment variables from .env.local and .env if present.
 * Existing process.env values take precedence.
 */
export function loadEnv() {
  for (const file of ['.env.local', '.env']) {
    const fullPath = path.join(rootDir, file);
    if (fs.existsSync(fullPath)) {
      dotenv.config({ path: fullPath, override: false });
    }
  }
}
