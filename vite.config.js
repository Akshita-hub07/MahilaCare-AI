import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import chatHandler from './api/chat.js';
import nearbyHealthcareHandler from './api/nearby-healthcare.js';
import transportHandler from './api/transport.js';

function attachApiDevMiddleware(server) {
  const routes = {
    '/api/chat': chatHandler,
    '/api/nearby-healthcare': nearbyHealthcareHandler,
    '/api/transport': transportHandler
  };

  server.middlewares.use(async (req, res, next) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const handler = routes[parsedUrl.pathname];
    if (!handler) {
      return next();
    }

    req.query = Object.fromEntries(parsedUrl.searchParams.entries());
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.json = (payload) => {
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      res.end(JSON.stringify(payload));
    };

    try {
      await handler(req, res);
    } catch (err) {
      res.status(500).json({ error: true, errorMessage: err?.message || 'Dev API error.' });
    }
  });
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  for (const [k, v] of Object.entries(env)) {
    if (k && !(k in process.env)) {
      process.env[k] = v;
    }
  }

  const cloudUrl = env.OLLAMA_CLOUD_URL || env.VITE_OLLAMA_CLOUD_URL || 'https://ollama.com';
  const apiKey = env.OLLAMA_API_KEY || env.OLLAMA_CLOUD_API_KEY || env.VITE_OLLAMA_CLOUD_API_KEY || '';

  return {
    plugins: [
      react(),
      {
        name: 'mahilacare-api-dev-routes',
        configureServer: attachApiDevMiddleware
      }
    ],
    server: {
      port: 5173,
      host: true,
      proxy: {
        '/v1': {
          target: cloudUrl,
          changeOrigin: true,
          secure: true,
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq) => {
              if (apiKey) {
                proxyReq.setHeader('Authorization', `Bearer ${apiKey}`);
              }
            });
          }
        }
      }
    }
  };
});
