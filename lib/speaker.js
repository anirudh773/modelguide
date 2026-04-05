/**
 * Text-to-speech for ModelGuide.
 * Uses the `say` package which wraps:
 *   macOS   → the built-in `say` command
 *   Windows → SAPI
 *   Linux   → espeak
 *
 * All speech is fire-and-forget by default so it never blocks the guidance loop.
 */

const say = require('say');

let enabled = true;
let activeVoice = null; // null = system default (English)

// Maps friendly language names → macOS voice names
const LANGUAGE_VOICES = {
  english:    null,       // system default
  hindi:      'Lekha',   // hi_IN
  french:     'Thomas',  // fr_FR
  spanish:    'Monica',  // es_ES
  german:     'Anna',    // de_DE
  japanese:   'Kyoko',   // ja_JP
  chinese:    'Ting-Ting', // zh_CN
};

/**
 * Set the voice by language name or exact macOS voice name.
 * @param {string} language - e.g. "hindi", "english", or a raw voice like "Lekha"
 */
function setLanguage(language) {
  if (!language) { activeVoice = null; return; }
  const key = language.toLowerCase();
  if (key in LANGUAGE_VOICES) {
    activeVoice = LANGUAGE_VOICES[key];
  } else {
    // Treat as a raw voice name (e.g. "Lekha")
    activeVoice = language;
  }
}

/** Return the currently active voice name (null = system default). */
function getVoice() { return activeVoice; }

/** List supported language names. */
function listLanguages() { return Object.keys(LANGUAGE_VOICES); }

/**
 * Speak text aloud. Non-blocking — returns immediately.
 * @param {string} text
 */
function speak(text) {
  if (!enabled) return;
  say.stop();
  say.speak(text, activeVoice);
}

/**
 * Speak and wait until finished.
 * @param {string} text
 * @returns {Promise<void>}
 */
function speakAndWait(text) {
  if (!enabled) return Promise.resolve();
  return new Promise((resolve, reject) => {
    say.stop();
    say.speak(text, activeVoice, null, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/** Stop any currently playing speech. */
function stop() { say.stop(); }

/** Disable speech globally (e.g. --no-speak flag). */
function disable() { enabled = false; }

/** Enable speech globally. */
function enable()  { enabled = true; }

/** Whether speech is currently enabled. */
function isEnabled() { return enabled; }

module.exports = {
  speak, speakAndWait, stop,
  disable, enable, isEnabled,
  setLanguage, getVoice, listLanguages,
  LANGUAGE_VOICES,
};
