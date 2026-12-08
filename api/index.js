import { handleApi, sendError } from '../lib/api.js';

export default async function handler(req, res) {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    await handleApi(req, res, url);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) {
      console.error('Vercel API error:', err);
    }
    if (!res.headersSent) {
      sendError(res, status, status >= 500 ? 'Internal server error' : err.message);
    }
  }
}
