/**
 * Model abstraction layer for ModelGuide.
 * All providers implement the same interface:
 *
 *   analyze(imageBase64: string, goal: string, history: Message[]) -> GuidanceResult
 *
 * Adding a new provider = subclassing BaseModel and registering it in PROVIDERS.
 */

const axios = require('axios');

// ─────────────────────────────────────────────────────────────────────────────
// Shared types (documented as JSDoc for IDE support)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {object} GuidanceResult
 * @property {string}  observation  - What the model sees on screen right now
 * @property {string}  nextAction   - The concrete next step the user should take
 * @property {number}  confidence   - 0–1 confidence that the goal is achievable
 * @property {boolean} goalComplete - True when the model believes the task is done
 * @property {string}  raw          - Raw model response (for debugging)
 */

// ─────────────────────────────────────────────────────────────────────────────
// Base class
// ─────────────────────────────────────────────────────────────────────────────

class BaseModel {
  /**
   * @param {object} config - Decrypted model entry from config.js
   */
  constructor(config) {
    this.config = config;
  }

  /**
   * Analyze a screenshot and return structured guidance.
   * @param {string}   imageBase64 - JPEG image encoded as base64
   * @param {string}   goal        - What the user wants to accomplish
   * @param {object[]} history     - Prior guidance results for context
   * @returns {Promise<GuidanceResult>}
   */
  // eslint-disable-next-line no-unused-vars
  async analyze(imageBase64, goal, history = []) {
    throw new Error(`analyze() not implemented for ${this.constructor.name}`);
  }

  /**
   * Validate the API key / connection.  Throws on failure.
   */
  async validate() {
    throw new Error(`validate() not implemented for ${this.constructor.name}`);
  }

  /**
   * Parse model text output into a GuidanceResult.
   * Models are prompted to return JSON; this falls back gracefully.
   * @param {string} raw
   * @returns {GuidanceResult}
   */
  parseGuidance(raw) {
    // Try JSON parse first
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          observation: parsed.observation || '',
          nextAction: parsed.next_action || parsed.nextAction || '',
          confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.5,
          goalComplete: parsed.goal_complete === true || parsed.goalComplete === true,
          raw,
        };
      } catch {
        // Fall through to text parsing
      }
    }

    // Fallback: treat the whole response as the next action
    return {
      observation: 'Screen analyzed',
      nextAction: raw.trim(),
      confidence: 0.5,
      goalComplete: false,
      raw,
    };
  }

  /** Build the system + user prompt pair used by all providers. */
  buildPrompt(goal, history) {
    const historySnippet =
      history.length > 0
        ? `\nPrevious steps taken:\n${history
            .slice(-3)
            .map((h, i) => `${i + 1}. ${h.nextAction}`)
            .join('\n')}`
        : '';

    const system = `You are ModelGuide, an AI assistant that analyzes screenshots and provides step-by-step task guidance.
Respond ONLY with valid JSON matching this schema:
{
  "observation": "what you see on screen right now",
  "next_action": "the single most important next step for the user to take",
  "confidence": 0.0-1.0,
  "goal_complete": true|false
}`;

    const user = `Goal: ${goal}${historySnippet}

Analyze the attached screenshot and return the next guidance step.`;

    return { system, user };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI provider (GPT-4o, GPT-4-turbo, etc.)
// ─────────────────────────────────────────────────────────────────────────────

class OpenAIModel extends BaseModel {
  constructor(config) {
    super(config);
    this.baseUrl = config.options?.baseUrl || 'https://api.openai.com/v1';
    this.headers = {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    };
  }

  async analyze(imageBase64, goal, history = []) {
    const { system, user } = this.buildPrompt(goal, history);

    const response = await axios.post(
      `${this.baseUrl}/chat/completions`,
      {
        model: this.config.model,
        max_tokens: 512,
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: { url: `data:image/jpeg;base64,${imageBase64}`, detail: 'high' },
              },
              { type: 'text', text: user },
            ],
          },
        ],
      },
      { headers: this.headers, timeout: 30_000 }
    );

    const raw = response.data.choices[0].message.content;
    return this.parseGuidance(raw);
  }

  async validate() {
    await axios.get(`${this.baseUrl}/models`, {
      headers: this.headers,
      timeout: 10_000,
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Anthropic Claude provider
// ─────────────────────────────────────────────────────────────────────────────

class AnthropicModel extends BaseModel {
  constructor(config) {
    super(config);
    this.baseUrl = 'https://api.anthropic.com/v1';
    this.headers = {
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    };
  }

  async analyze(imageBase64, goal, history = []) {
    const { system, user } = this.buildPrompt(goal, history);

    const response = await axios.post(
      `${this.baseUrl}/messages`,
      {
        model: this.config.model,
        max_tokens: 512,
        system,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/jpeg', data: imageBase64 },
              },
              { type: 'text', text: user },
            ],
          },
        ],
      },
      { headers: this.headers, timeout: 30_000 }
    );

    const raw = response.data.content[0].text;
    return this.parseGuidance(raw);
  }

  async validate() {
    // Lightweight call: list models endpoint
    await axios.get(`${this.baseUrl}/models`, {
      headers: this.headers,
      timeout: 10_000,
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Ollama provider (local models)
// ─────────────────────────────────────────────────────────────────────────────

class OllamaModel extends BaseModel {
  constructor(config) {
    super(config);
    this.baseUrl = config.options?.baseUrl || 'http://localhost:11434';
  }

  async analyze(imageBase64, goal, history = []) {
    const { system, user } = this.buildPrompt(goal, history);

    const response = await axios.post(
      `${this.baseUrl}/api/generate`,
      {
        model: this.config.model,
        system,
        prompt: user,
        images: [imageBase64],
        stream: false,
        options: { num_predict: 512 },
      },
      { timeout: 60_000 } // local models can be slower
    );

    const raw = response.data.response;
    return this.parseGuidance(raw);
  }

  async validate() {
    await axios.get(`${this.baseUrl}/api/tags`, { timeout: 10_000 });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Factory
// ─────────────────────────────────────────────────────────────────────────────

const PROVIDERS = {
  openai: OpenAIModel,
  anthropic: AnthropicModel,
  ollama: OllamaModel,
};

/**
 * Create a model instance from a config entry.
 * @param {object} modelConfig - Decrypted entry from config.getModel()
 * @returns {BaseModel}
 */
function createModel(modelConfig) {
  const Provider = PROVIDERS[modelConfig.provider];
  if (!Provider) {
    throw new Error(
      `Unknown provider "${modelConfig.provider}". Supported: ${Object.keys(PROVIDERS).join(', ')}`
    );
  }
  return new Provider(modelConfig);
}

/**
 * List supported provider names.
 * @returns {string[]}
 */
function listProviders() {
  return Object.keys(PROVIDERS);
}

module.exports = { BaseModel, OpenAIModel, AnthropicModel, OllamaModel, createModel, listProviders };
