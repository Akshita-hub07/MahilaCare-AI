/**
 * Serverless & Node API Handler for Ollama Cloud Chat (/api/chat)
 *
 * SECURITY:
 * - Keeps OLLAMA_API_KEY strictly server-side in process.env.
 * - Proxies chat requests from the deployed frontend to Ollama Cloud without exposing secrets or hitting browser CORS issues.
 */

const safeEnv = typeof process !== 'undefined' && process.env ? process.env : {};

async function readJsonBody(req) {
  if (req?.body && typeof req.body === 'object') {
    return req.body;
  }
  if (typeof req?.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  if (!req || typeof req.on !== 'function') {
    return {};
  }

  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('Invalid JSON request body.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  if (res && typeof res.status === 'function') {
    return res.status(statusCode).json(payload);
  }
  if (res && typeof res.writeHead === 'function') {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Api-Key'
    });
    res.end(JSON.stringify(payload));
    return;
  }
  return payload;
}

function extractReplyText(data) {
  return (
    data?.choices?.[0]?.message?.content?.trim() ||
    data?.message?.content?.trim() ||
    (typeof data?.response === 'string' ? data.response.trim() : '') ||
    (typeof data?.text === 'string' ? data.text.trim() : '')
  );
}

function buildCandidateTargets(configuredBaseUrl) {
  const normalized = (configuredBaseUrl || 'https://ollama.com').replace(/\/+$/, '');
  const baseHosts = [normalized];

  if (!baseHosts.includes('https://ollama.com')) {
    baseHosts.push('https://ollama.com');
  }
  if (!baseHosts.includes('https://api.ollama.com')) {
    baseHosts.push('https://api.ollama.com');
  }

  const targets = [];
  for (const host of baseHosts) {
    targets.push({ url: `${host}/api/chat`, kind: 'native' });
    targets.push({ url: `${host}/v1/chat/completions`, kind: 'openai' });
  }
  return targets;
}

export default async function handler(req, res) {
  if (req?.method === 'OPTIONS') {
    return sendJson(res, 200, { ok: true });
  }

  if (req?.method && req.method !== 'POST') {
    return sendJson(res, 405, {
      error: true,
      errorMessage: 'Method not allowed. Use POST /api/chat.'
    });
  }

  try {
    const body = await readJsonBody(req);
    const messages = Array.isArray(body?.messages) ? body.messages : [];

    if (messages.length === 0) {
      return sendJson(res, 400, {
        error: true,
        errorMessage: 'Request must include a non-empty messages array.'
      });
    }

    const headerAuth = req?.headers?.authorization?.replace(/^Bearer\s+/i, '') || req?.headers?.['x-api-key'] || '';
    const apiKey = (
      safeEnv.OLLAMA_API_KEY ||
      safeEnv.OLLAMA_CLOUD_API_KEY ||
      safeEnv.VITE_OLLAMA_CLOUD_API_KEY ||
      headerAuth ||
      ''
    ).trim();

    if (!apiKey) {
      return sendJson(res, 503, {
        error: true,
        code: 'MISSING_API_KEY',
        errorMessage: 'Ollama Cloud API key (OLLAMA_API_KEY) is not configured on the server.'
      });
    }

    const configuredBaseUrl =
      safeEnv.OLLAMA_CLOUD_URL ||
      safeEnv.VITE_OLLAMA_CLOUD_URL ||
      'https://ollama.com';

    const model =
      body?.model ||
      safeEnv.OLLAMA_MODEL ||
      safeEnv.VITE_OLLAMA_MODEL ||
      safeEnv.VITE_LOCAL_AI_MODEL ||
      'qwen2.5:1.5b-instruct';

    const temperature = typeof body?.temperature === 'number' ? body.temperature : 0.3;
    const maxTokens = typeof body?.max_tokens === 'number'
      ? body.max_tokens
      : (typeof body?.options?.num_predict === 'number' ? body.options.num_predict : 800);

    const targets = buildCandidateTargets(configuredBaseUrl);
    const headers = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
      'X-Api-Key': apiKey
    };

    let lastStatus = 502;
    let lastError = 'Unable to reach Ollama Cloud.';

    for (const target of targets) {
      const payload =
        target.kind === 'native'
          ? {
              model,
              messages,
              stream: false,
              options: {
                temperature,
                num_predict: maxTokens
              }
            }
          : {
              model,
              messages,
              temperature,
              max_tokens: maxTokens,
              stream: false
            };

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 20000);

      try {
        const upstream = await fetch(target.url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (upstream.ok) {
          const data = await upstream.json();
          const replyText = extractReplyText(data);

          if (replyText) {
            return sendJson(res, 200, {
              ...data,
              model: data.model || model,
              provider: 'ollama-cloud',
              message: data.message || { role: 'assistant', content: replyText },
              choices: data.choices || [{ index: 0, message: { role: 'assistant', content: replyText } }]
            });
          }
          lastStatus = 502;
          lastError = 'Ollama Cloud returned an empty completion.';
          continue;
        }

        lastStatus = upstream.status;
        const errBody = await upstream.text().catch(() => '');
        lastError = errBody || upstream.statusText || `HTTP ${upstream.status}`;

        // Do not retry alternate host formats if credentials themselves are rejected
        if (upstream.status === 401 || upstream.status === 403) {
          break;
        }
      } catch (err) {
        clearTimeout(timeoutId);
        lastStatus = err?.name === 'AbortError' ? 504 : 502;
        lastError = err?.message || 'Upstream request failed.';
      }
    }

    return sendJson(res, lastStatus, {
      error: true,
      errorMessage: `Ollama Cloud request failed (${lastStatus}): ${lastError}`
    });
  } catch (err) {
    return sendJson(res, 500, {
      error: true,
      errorMessage: err?.message || 'Internal chat proxy error.'
    });
  }
}
