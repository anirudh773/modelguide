/**
 * Speech-to-text transcription using OpenAI Whisper API.
 * Accepts audio buffer (from WhatsApp voice messages) and returns text.
 */

const fs      = require('fs');
const path    = require('path');
const os      = require('os');
const axios   = require('axios');
const FormData = require('form-data');
const config  = require('./config');

/**
 * Find the first OpenAI API key stored in config.
 * @returns {string|null}
 */
function getOpenAIKey() {
  const cfg = config.readConfig();
  for (const entry of Object.values(cfg.models || {})) {
    if (entry.provider === 'openai' && entry.apiKey) {
      // Decrypt the key
      return config.getModel(
        Object.keys(cfg.models).find(k => cfg.models[k] === entry)
      )?.apiKey || null;
    }
  }
  return null;
}

/**
 * Transcribe an audio buffer using OpenAI Whisper.
 * @param {Buffer} audioBuffer  - Raw audio bytes (OGG/Opus from WhatsApp)
 * @param {string} [apiKey]     - OpenAI API key (auto-loaded from config if omitted)
 * @param {string} [language]   - Language hint e.g. 'hi' for Hindi, 'en' for English
 * @returns {Promise<string>}   - Transcribed text
 */
async function transcribe(audioBuffer, apiKey = null, language = null) {
  const key = apiKey || getOpenAIKey();
  if (!key) throw new Error('No OpenAI API key found. Add one with: modelguide add-model');

  // Write buffer to a temp .ogg file (Whisper API needs a real file)
  const tempFile = path.join(os.tmpdir(), `modelguide-voice-${Date.now()}.ogg`);
  fs.writeFileSync(tempFile, audioBuffer);

  try {
    const form = new FormData();
    form.append('file', fs.createReadStream(tempFile), { filename: 'audio.ogg', contentType: 'audio/ogg' });
    form.append('model', 'whisper-1');
    if (language) form.append('language', language);

    const response = await axios.post(
      'https://api.openai.com/v1/audio/transcriptions',
      form,
      {
        headers: { ...form.getHeaders(), Authorization: `Bearer ${key}` },
        timeout: 30_000,
      }
    );

    return response.data.text.trim();
  } finally {
    // Always clean up temp file
    try { fs.unlinkSync(tempFile); } catch { /* ignore */ }
  }
}

module.exports = { transcribe, getOpenAIKey };
