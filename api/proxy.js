// api/proxy.js — Vercel serverless CORS proxy for the Tube Grab app.
// Usage: /api/proxy?url=<encoded target url>
// Returns the target response body with permissive CORS headers.

const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

module.exports = async (req, res) => {
  // CORS preflight
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const target = req.query && req.query.url;
  if (!target) {
    res.status(400).json({ error: 'missing ?url=' });
    return;
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    res.status(400).json({ error: 'invalid url' });
    return;
  }

  // Only allow the YouTube download API host (avoid an open proxy / SSRF).
  const ALLOWED_HOSTS = ['you-tube-dl-psi.vercel.app'];
  if (!ALLOWED_HOSTS.includes(parsed.hostname)) {
    res.status(403).json({ error: 'host not allowed' });
    return;
  }

  try {
    const upstream = await fetch(target, {
      method: 'GET',
      headers: { 'User-Agent': 'TubeGrab/1.0' },
    });

    const contentType = upstream.headers.get('content-type');

    res.status(upstream.status);
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');

    // Save with the original video/audio title instead of "proxy.mp4".
    const rawName = req.query && req.query.filename;
    if (rawName && upstream.ok) {
      const name = String(rawName)
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 150) || 'download';
      const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["%]/g, '_');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
      );
    }

    // Content-Length only matches the bytes we send if fetch didn't decompress.
    const length = upstream.headers.get('content-length');
    if (length && !upstream.headers.get('content-encoding')) {
      res.setHeader('Content-Length', length);
    }

    // Stream instead of buffering: Vercel rejects buffered responses over 4.5 MB.
    if (!upstream.body) {
      res.end();
      return;
    }
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (err) {
    // Once bytes are on the wire we can only drop the connection.
    if (res.headersSent) {
      res.destroy(err);
      return;
    }
    res.removeHeader('Content-Length');
    res.removeHeader('Content-Disposition');
    res.status(502).json({ error: 'upstream fetch failed', detail: String(err) });
  }
};