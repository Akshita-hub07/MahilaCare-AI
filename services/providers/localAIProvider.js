/**
 * MahilaCare AI - Ollama Cloud AI Provider
 *
 * Connects MahilaCare AI to Ollama Cloud API endpoint:
 * https://ollama.com/v1/chat/completions or https://ollama.com/api/chat
 *
 * Environment Variables (configurable):
 * - OLLAMA_CLOUD_URL / VITE_OLLAMA_CLOUD_URL (default: https://ollama.com)
 * - OLLAMA_API_KEY / VITE_OLLAMA_CLOUD_API_KEY (stored in env/backend configuration)
 * - VITE_OLLAMA_MODEL (default: qwen2.5:1.5b-instruct)
 */

import { BaseLLMProvider } from './llmProvider.js';
import { stripCodeAndJsonFences } from '../../utils/textCleaner.js';

export class LocalAIProvider extends BaseLLMProvider {
  constructor(config = {}) {
    super();
    const metaEnv = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};
    const defaultUrl = 'https://ollama.com';

    this.baseUrl = (
      config.baseUrl !== undefined
        ? config.baseUrl
        : (metaEnv.VITE_OLLAMA_CLOUD_URL || metaEnv.OLLAMA_CLOUD_URL || defaultUrl)
    ).replace(/\/+$/, '');

    this.model =
      config.model ||
      metaEnv.VITE_OLLAMA_MODEL ||
      metaEnv.VITE_LOCAL_AI_MODEL ||
      'qwen2.5:1.5b-instruct';

    const processEnv = typeof process !== 'undefined' && process.env ? process.env : {};
    this.apiKey = config.apiKey || metaEnv.VITE_OLLAMA_CLOUD_API_KEY || metaEnv.OLLAMA_API_KEY || processEnv.OLLAMA_API_KEY || processEnv.VITE_OLLAMA_CLOUD_API_KEY || '';

    this.name = "MahilaCare AI Engine";
  }

  /**
   * Main completion function sending requests to Ollama Cloud inference server
   */
  async generateCompletion({
    prompt,
    conversationHistory = [],
    systemInstruction = '',
    temperature = 0.3,
    maxTokens = 800
  }) {
    if (!prompt || !prompt.trim()) {
      return {
        error: true,
        errorMessage: 'Please enter a health question or statement.'
      };
    }

    const messages = [];

    // 1. Append system instructions
    if (systemInstruction && systemInstruction.trim()) {
      messages.push({
        role: 'system',
        content: systemInstruction.trim()
      });
    }

    // 2. Append recent multi-turn conversation history (up to 6 turns)
    const recentHistory = conversationHistory.slice(-6);
    for (const msg of recentHistory) {
      const text = msg.text || msg.content || '';
      if (!text.trim()) continue;
      messages.push({
        role: msg.sender === 'user' || msg.role === 'user' ? 'user' : 'assistant',
        content: text.trim()
      });
    }

    // 3. Append current user query
    messages.push({
      role: 'user',
      content: prompt.trim()
    });

    const isBrowser = typeof window !== 'undefined';
    const origin = isBrowser && window.location?.origin ? window.location.origin : '';
    const hostname = isBrowser && window.location?.hostname ? window.location.hostname : '';
    const isLocalHost = !isBrowser || hostname === 'localhost' || hostname === '127.0.0.1';
    const primaryEndpoint = origin ? `${origin}/api/chat` : '/api/chat';
    const requestId = `req_cloud_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    console.log(`[MahilaCare AI Engine] START requestId=${requestId} model=${this.model} endpoint=${primaryEndpoint}`);

    const headers = {
      'Content-Type': 'application/json'
    };

    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
      headers['X-Api-Key'] = this.apiKey;
    }

    const requestBodyOpenAI = {
      model: this.model,
      messages,
      temperature: temperature || 0.3,
      max_tokens: maxTokens || 800
    };

    const tryFetchJson = async (url, reqHeaders, bodyObj, timeoutMs) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify(bodyObj),
          signal: controller.signal
        });
        const contentType = res.headers?.get('content-type') || '';
        const textBody = await res.text().catch(() => '');
        let json = null;
        if (contentType.includes('application/json') || textBody.trim().startsWith('{')) {
          try {
            json = JSON.parse(textBody);
          } catch {
            json = null;
          }
        }
        return { ok: res.ok && Boolean(json), status: res.status, json, textBody };
      } catch (err) {
        return { ok: false, status: err?.name === 'AbortError' ? 504 : undefined, json: null, textBody: err?.message || 'network_error' };
      } finally {
        clearTimeout(timer);
      }
    };

    let result = null;
    let usedEndpoint = primaryEndpoint;

    try {
      // Attempt 1: Call Deployed Backend / Serverless Proxy (/api/chat) when running in browser
      if (isBrowser && origin) {
        result = await tryFetchJson(primaryEndpoint, headers, requestBodyOpenAI, 22000);
      }

      const missingServerKey = result?.json?.code === 'MISSING_API_KEY';

      // Attempt 2 & 3: Direct Ollama Cloud Fallback (when in Node CLI, static host without /api/chat, or client key configured)
      if (!result?.ok && (!missingServerKey || this.apiKey)) {
        const cloudFallbackEndpoint = `${this.baseUrl}/v1/chat/completions`;
        console.warn(`[MahilaCare AI Engine] /api/chat status=${result?.status || 'skipped'}, trying Ollama Cloud: ${cloudFallbackEndpoint}`);
        usedEndpoint = cloudFallbackEndpoint;
        result = await tryFetchJson(cloudFallbackEndpoint, headers, requestBodyOpenAI, 8000);
      }

      if (!result?.ok && (!missingServerKey || this.apiKey)) {
        const nativeEndpoint = `${this.baseUrl}/api/chat`;
        usedEndpoint = nativeEndpoint;
        result = await tryFetchJson(
          nativeEndpoint,
          headers,
          {
            model: this.model,
            messages,
            stream: false,
            options: { temperature: temperature || 0.3, num_predict: maxTokens || 800 }
          },
          8000
        );
      }

      // Attempt 4: Local Ollama Fallback (only in Node CLI or local dev browser)
      if (!result?.ok && isLocalHost) {
        const localFallbackEndpoint = 'http://localhost:11434/api/chat';
        console.warn(`[MahilaCare AI Engine] Cloud status=${result?.status || 'FAILED'} (${usedEndpoint}), trying local fallback ${localFallbackEndpoint}`);
        const localResult = await tryFetchJson(
          localFallbackEndpoint,
          { 'Content-Type': 'application/json' },
          {
            model: this.model,
            messages,
            stream: false,
            options: { temperature: temperature || 0.3, num_predict: maxTokens || 800 }
          },
          5000
        );
        if (localResult.ok) {
          result = localResult;
          usedEndpoint = localFallbackEndpoint;
        }
      }

      if (!result?.ok) {
        console.error(`[MahilaCare AI Engine FINAL ERROR] status=${result?.status} endpoint=${usedEndpoint} body=${result?.textBody || 'No response'}`);
        const friendlyError =
          result?.json?.code === 'MISSING_API_KEY'
            ? 'MahilaCare AI server is missing OLLAMA_API_KEY. Please configure OLLAMA_API_KEY in your deployment environment variables.'
            : 'MahilaCare AI is temporarily unavailable. Please try again shortly.';
        return {
          error: true,
          errorMessage: friendlyError,
          status: result?.status
        };
      }

      const data = result.json;
      console.log(`[MahilaCare AI Engine] END requestId=${requestId} status=200 endpoint=${usedEndpoint}`);

      const rawText = data?.choices?.[0]?.message?.content?.trim() || data?.message?.content?.trim() || (typeof data?.response === 'string' ? data.response.trim() : (typeof data?.text === 'string' ? data.text.trim() : null));

      if (!rawText) {
        console.error(`[MahilaCare AI Engine] Received empty response content.`);
        return {
          error: true,
          errorMessage: 'MahilaCare AI is temporarily unavailable. Please try again shortly.',
          status: 200
        };
      }

      const { text, action } = this.parseActionFromResponse(rawText);

      return {
        error: false,
        text,
        action,
        rawText,
        modelUsed: "MahilaCare AI Engine" // Clean user-facing branding
      };

    } catch (error) {
      if (error?.name === 'AbortError') {
        console.error('[MahilaCare AI Engine] Request timeout.');
        return {
          error: true,
          errorMessage: 'MahilaCare AI is temporarily unavailable. Please try again shortly.'
        };
      }

      console.error('[MahilaCare AI Engine Exception]:', error);
      return {
        error: true,
        errorMessage: 'MahilaCare AI is temporarily unavailable. Please try again shortly.'
      };
    }
  }

  /**
   * Helper to parse structured JSON action blocks (e.g. navigation intent) embedded in model response
   */
  parseActionFromResponse(rawText) {
    let action = null;

    const jsonMatch = rawText.match(/```(?:json)?\s*([\s\S]*?)\s*```/i) || rawText.match(/(\{[\s\S]*"action"[\s\S]*\})/i) || rawText.match(/(\{[\s\S]*"intent"[\s\S]*\})/i);

    if (jsonMatch && (jsonMatch[1] || jsonMatch[0])) {
      const jsonStr = (jsonMatch[1] || jsonMatch[0]).trim();
      try {
        const parsed = JSON.parse(jsonStr);
        if (parsed && (parsed.intent === 'NAVIGATION' || parsed.destination || (typeof parsed.action === 'string' && (parsed.action.startsWith('OPEN_') || parsed.action.startsWith('SWITCH_'))))) {
          action = parsed;
        }
      } catch (err) {
        console.warn('MahilaCare AI Engine: Failed to parse action JSON:', err);
      }
    }

    let cleanText = stripCodeAndJsonFences(rawText);

    if (!cleanText && action) {
      cleanText = `Navigating to ${action.destination || action.action || 'requested section'}...`;
    }

    return { text: cleanText || 'I am here to help with your healthcare questions.', action };
  }
}
