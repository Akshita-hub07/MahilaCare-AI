import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.join(__dirname, 'dist');
const PORT = process.env.PORT || 8000;

/**
 * Load .env into process.env if present without overriding platform env variables.
 */
function loadLocalEnv() {
  const envPath = path.join(__dirname, '.env');
  try {
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn('[server.js] Could not read .env file:', err.message);
  }
}

loadLocalEnv();

const [{ default: chatHandler }, { default: nearbyHealthcareHandler }, { default: transportHandler }] =
  await Promise.all([
    import('./api/chat.js'),
    import('./api/nearby-healthcare.js'),
    import('./api/transport.js')
  ]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function attachExpressHelpers(req, res, parsedUrl) {
  req.query = Object.fromEntries(parsedUrl.searchParams.entries());

  res.status = (statusCode) => {
    res.statusCode = statusCode;
    return res;
  };

  res.json = (payload) => {
    if (!res.headersSent) {
      res.writeHead(res.statusCode || 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Api-Key',
        'Cache-Control': 'no-cache'
      });
    }
    res.end(JSON.stringify(payload));
  };
}

const API_ROUTES = {
  '/api/chat': chatHandler,
  '/v1/chat/completions': chatHandler,
  '/api/nearby-healthcare': nearbyHealthcareHandler,
  '/api/transport': transportHandler
};

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  if (req.method === 'OPTIONS' && pathname.startsWith('/api/')) {
    res.writeHead(200, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Api-Key'
    });
    res.end();
    return;
  }

  const apiHandler = API_ROUTES[pathname];
  if (apiHandler) {
    attachExpressHelpers(req, res, parsedUrl);
    try {
      await apiHandler(req, res);
    } catch (err) {
      res.status(500).json({ error: true, errorMessage: err?.message || 'Internal server error.' });
    }
    return;
  }

  let safeSubPath = pathname.replace(/^\/+/, '');
  let filePath = path.resolve(DIST_DIR, safeSubPath);

  if (!filePath.startsWith(DIST_DIR) || !path.extname(pathname)) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      filePath = path.join(DIST_DIR, 'index.html');
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    });

    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`=======================================================`);
  console.log(`MahilaCare AI Live Server Active!`);
  console.log(`➜ Local URL:   http://127.0.0.1:${PORT}/`);
  console.log(`➜ Localhost:   http://localhost:${PORT}/`);
  console.log(`➜ Nearby Page: http://127.0.0.1:${PORT}/nearby`);
  console.log(`➜ AI Endpoint: http://127.0.0.1:${PORT}/api/chat`);
  console.log(`=======================================================`);
});
