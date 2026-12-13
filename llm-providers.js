/**
 * Multi-provider LLM adapter for chess move generation.
 * Supports OpenAI, xAI (Grok), Anthropic (Claude), Google Gemini,
 * OpenRouter, Ollama (local), and any OpenAI-compatible custom endpoint.
 */
'use strict';

const { Chess } = require('./public/chess-engine.js');

const PROVIDERS = {
  openai: {
    id: 'openai',
    name: 'OpenAI',
    envKey: 'OPENAI_API_KEY',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    suggestedModels: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'o3-mini'],
    requiresKey: true,
    protocol: 'openai',
  },
  xai: {
    id: 'xai',
    name: 'xAI (Grok)',
    envKey: 'XAI_API_KEY',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-4.7',
    suggestedModels: ['grok-4.7', 'grok-4.3', 'grok-4.20', 'grok-3', 'grok-3-mini'],
    requiresKey: true,
    protocol: 'openai',
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    envKey: 'ANTHROPIC_API_KEY',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    suggestedModels: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    requiresKey: true,
    protocol: 'anthropic',
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    envKey: 'GEMINI_API_KEY',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-4-hydrogen',
    suggestedModels: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.5-flash-lite'],
    requiresKey: true,
    protocol: 'gemini',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    envKey: 'OPENROUTER_API_KEY',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o',
    suggestedModels: ['openai/gpt-4o', 'x-ai/grok-3', 'anthropic/claude-sonnet-4', 'google/gemini-2.5-flash'],
    requiresKey: true,
    protocol: 'openai',
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama (Local)',
    envKey: 'OLLAMA_API_KEY',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.1',
    suggestedModels: ['llama3.1', 'qwen2.5', 'mistral', 'deepseek-r1'],
    requiresKey: false,
    protocol: 'openai',
  },
  custom: {
    id: 'custom',
    name: 'Custom (OpenAI-Compatible)',
    envKey: 'CUSTOM_LLM_API_KEY',
    defaultBaseUrl: 'http://localhost:8000/v1',
    defaultModel: 'my-model',
    suggestedModels: [],
    requiresKey: false,
    protocol: 'openai',
  },
};

function getProviderPublicMetadata() {
  return Object.values(PROVIDERS).map((p) => ({
    id: p.id,
    name: p.name,
    defaultBaseUrl: p.defaultBaseUrl,
    defaultModel: p.defaultModel,
    suggestedModels: p.suggestedModels,
    requiresKey: p.requiresKey,
    envKey: p.envKey,
    hasEnvKey: Boolean(process.env[p.envKey]),
  }));
}

function buildSystemPrompt(colorName, customPersona) {
  const persona = customPersona && customPersona.trim()
    ? `\nAdditional style/persona instructions: ${customPersona.trim()}`
    : '';
  return (
    `You are playing a standard FIDE chess game as ${colorName}. ` +
    `Your goal is to play strong, legal chess moves.${persona}\n` +
    `Respond ONLY with a valid JSON object in this exact format:\n` +
    `{"move": "<move in UCI format like e2e4 or e7e8q>", "thought": "<brief 1-2 sentence explanation of your plan>"}`
  );
}

function buildUserPrompt({ fen, colorName, moveHistory, legalMoves, retryFeedback }) {
  const historyStr = moveHistory && moveHistory.length > 0 ? moveHistory.join(' ') : '(opening move)';
  const legalList = legalMoves.map((m) => `${m.uci} (${m.san})`).join(', ');
  let prompt =
    `Current FEN: ${fen}\n` +
    `You are playing: ${colorName}\n` +
    `Move history (SAN): ${historyStr}\n` +
    `Legal moves available: ${legalList}\n\n` +
    `Choose one move strictly from the legal moves list above and respond in JSON.`;

  if (retryFeedback) {
    prompt += `\n\nIMPORTANT CORRECTION: ${retryFeedback}`;
  }
  return prompt;
}

async function callOpenAICompatible({ baseUrl, apiKey, model, systemPrompt, userPrompt, temperature }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const body = {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };
  if (typeof temperature === 'number' && !/^o[134]/i.test(model)) {
    body.temperature = temperature;
  }

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  } catch (err) {
    const detail = err?.cause?.code || err?.cause?.message || err.message;
    throw new Error(`Network error reaching ${url}: ${detail}`);
  }

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Provider HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  const data = JSON.parse(text);
  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('Provider returned an empty message.');
  }
  return content;
}

async function callAnthropic({ baseUrl, apiKey, model, systemPrompt, userPrompt, temperature }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/messages`;
  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
  };

  const body = {
    model,
    max_tokens: 300,
    system: systemPrompt,
    messages: [{ role: 'user', content: userPrompt }],
  };
  if (typeof temperature === 'number') {
    body.temperature = temperature;
  }

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  } catch (err) {
    const detail = err?.cause?.code || err?.cause?.message || err.message;
    throw new Error(`Network error reaching ${url}: ${detail}`);
  }

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Anthropic HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  const data = JSON.parse(text);
  const block = Array.isArray(data.content) ? data.content.find((b) => b.type === 'text') : null;
  if (!block || !block.text) {
    throw new Error('Anthropic returned an empty response.');
  }
  return block.text;
}

async function callGemini({ baseUrl, apiKey, model, systemPrompt, userPrompt, temperature }) {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const url = `${cleanBase}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const body = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      ...(typeof temperature === 'number' ? { temperature } : {}),
    },
  };

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    const detail = err?.cause?.code || err?.cause?.message || err.message;
    throw new Error(`Network error reaching Gemini API: ${detail}`);
  }

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Gemini HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  const data = JSON.parse(text);
  const content = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  if (!content) {
    throw new Error('Gemini returned an empty response.');
  }
  return content;
}

function extractMoveAndThought(rawText, legalMoves) {
  let candidateMove = '';
  let thought = '';

  // 1. Try JSON extraction (handling ```json ... ``` fences too)
  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.move) candidateMove = String(parsed.move).trim();
      if (parsed.thought || parsed.reasoning || parsed.explanation) {
        thought = String(parsed.thought || parsed.reasoning || parsed.explanation).trim();
      }
    } catch (_) {
      // fall through to heuristic parsing
    }
  }

  const findMatchingLegal = (str) => {
    if (!str) return null;
    const cleaned = str.trim();
    const uciClean = cleaned.toLowerCase().replace(/[^a-h1-8qrbn]/g, '');
    const stripSan = (s) => s.replace(/[+#!?]/g, '').replace(/0/g, 'O');

    return (
      legalMoves.find((m) => m.uci === uciClean) ||
      legalMoves.find((m) => m.san === cleaned) ||
      legalMoves.find((m) => stripSan(m.san) === stripSan(cleaned)) ||
      (uciClean.length === 4 ? legalMoves.find((m) => m.uci === uciClean + 'q') : null)
    );
  };

  let matched = findMatchingLegal(candidateMove);

  // 2. Fallback: scan tokens in rawText for any legal UCI or SAN move
  if (!matched) {
    const tokens = rawText.replace(/["'`,.:;()\[\]{}]/g, ' ').split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      const found = findMatchingLegal(tok);
      if (found) {
        matched = found;
        break;
      }
    }
  }

  return {
    matched,
    rawCandidate: candidateMove || rawText.slice(0, 120),
    thought: thought || '',
  };
}

async function requestLLMMove({
  providerId,
  model,
  apiKey,
  baseUrl,
  fen,
  moveHistory = [],
  systemPrompt: customPersona = '',
  temperature = 0.4,
  maxRetries = 2,
}) {
  const provider = PROVIDERS[providerId];
  if (!provider) {
    throw new Error(`Unknown provider: ${providerId}`);
  }

  const resolvedKey = (apiKey && apiKey.trim()) || process.env[provider.envKey] || '';
  if (provider.requiresKey && !resolvedKey) {
    throw new Error(
      `Missing API key for ${provider.name}. Enter it in Player Settings or set ${provider.envKey} in .env.`
    );
  }

  const resolvedBaseUrl = (baseUrl && baseUrl.trim()) || provider.defaultBaseUrl;
  const resolvedModel = (model && model.trim()) || provider.defaultModel;

  const game = new Chess(fen);
  const legalMoves = game.legalMoves({ verbose: true });
  if (legalMoves.length === 0) {
    throw new Error('No legal moves available in this position.');
  }

  const colorName = game.turn === 'w' ? 'White' : 'Black';
  const sysPrompt = buildSystemPrompt(colorName, customPersona);
  let retryFeedback = '';
  let lastRaw = '';

  const startTime = Date.now();

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const userPrompt = buildUserPrompt({
      fen,
      colorName,
      moveHistory,
      legalMoves,
      retryFeedback,
    });

    if (provider.protocol === 'anthropic') {
      lastRaw = await callAnthropic({
        baseUrl: resolvedBaseUrl,
        apiKey: resolvedKey,
        model: resolvedModel,
        systemPrompt: sysPrompt,
        userPrompt,
        temperature,
      });
    } else if (provider.protocol === 'gemini') {
      lastRaw = await callGemini({
        baseUrl: resolvedBaseUrl,
        apiKey: resolvedKey,
        model: resolvedModel,
        systemPrompt: sysPrompt,
        userPrompt,
        temperature,
      });
    } else {
      lastRaw = await callOpenAICompatible({
        baseUrl: resolvedBaseUrl,
        apiKey: resolvedKey,
        model: resolvedModel,
        systemPrompt: sysPrompt,
        userPrompt,
        temperature,
      });
    }

    const { matched, rawCandidate, thought } = extractMoveAndThought(lastRaw, legalMoves);
    if (matched) {
      return {
        uci: matched.uci,
        san: matched.san,
        thought: thought || 'Selected move.',
        attempts: attempt + 1,
        latencyMs: Date.now() - startTime,
        model: resolvedModel,
        provider: provider.name,
      };
    }

    retryFeedback = `Your previous answer ("${rawCandidate}") was NOT a legal move. You MUST choose one of: ${legalMoves
      .map((m) => m.uci)
      .join(', ')}.`;
  }

  throw new Error(
    `${provider.name} (${resolvedModel}) failed to return a legal move after ${maxRetries + 1} attempts. Last output: ${lastRaw.slice(0, 160)}`
  );
}

async function listProviderModels({ providerId, apiKey, baseUrl }) {
  const provider = PROVIDERS[providerId];
  if (!provider) throw new Error(`Unknown provider: ${providerId}`);

  const resolvedKey = (apiKey && apiKey.trim()) || process.env[provider.envKey] || '';
  if (provider.requiresKey && !resolvedKey) {
    throw new Error(`Enter an API key for ${provider.name} first to fetch live models.`);
  }
  const cleanBase = ((baseUrl && baseUrl.trim()) || provider.defaultBaseUrl).replace(/\/+$/, '');

  if (provider.protocol === 'gemini') {
    const url = `${cleanBase}/models?key=${encodeURIComponent(resolvedKey)}`;
    const res = await fetch(url);
    const text = await res.text();
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${text.slice(0, 220)}`);
    const data = JSON.parse(text);
    const models = (data.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((name) => name && !/embedding|imagen|veo|tts|aqa/i.test(name));
    return models;
  }

  if (provider.protocol === 'anthropic') {
    const res = await fetch(`${cleanBase}/models`, {
      headers: {
        'x-api-key': resolvedKey,
        'anthropic-version': '2023-06-01',
      },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}: ${text.slice(0, 220)}`);
    const data = JSON.parse(text);
    return (data.data || []).map((m) => m.id).filter(Boolean);
  }

  // OpenAI-compatible (/models)
  const headers = {};
  if (resolvedKey) headers.Authorization = `Bearer ${resolvedKey}`;
  const res = await fetch(`${cleanBase}/models`, { headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`${provider.name} HTTP ${res.status}: ${text.slice(0, 220)}`);
  const data = JSON.parse(text);
  return (data.data || [])
    .map((m) => m.id)
    .filter((id) => id && !/embed|whisper|tts|dall-e|image|video|moderation/i.test(id))
    .sort();
}

module.exports = {
  PROVIDERS,
  getProviderPublicMetadata,
  requestLLMMove,
  listProviderModels,
};
