/**
 * Config management for ModelGuide.
 * Stores user configuration (API keys, model preferences) at
 * ~/.config/modelguide/config.json using basic AES-256 encryption for keys.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

// Use `let` so tests can override these paths without touching real config
let CONFIG_DIR  = path.join(os.homedir(), '.config', 'modelguide');
let CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

// Derive a machine-specific encryption key from the hostname + username.
// Not cryptographically strong, but prevents casual plaintext exposure.
const MACHINE_SECRET = crypto
  .createHash('sha256')
  .update(`${os.hostname()}-${os.userInfo().username}-modelguide`)
  .digest('hex')
  .slice(0, 32);

function encrypt(text) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(MACHINE_SECRET), iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${encrypted.toString('hex')}`;
}

function decrypt(encryptedText) {
  try {
    const [ivHex, dataHex] = encryptedText.split(':');
    const iv = Buffer.from(ivHex, 'hex');
    const data = Buffer.from(dataHex, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(MACHINE_SECRET), iv);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    // Return as-is if decryption fails (e.g. plaintext legacy value)
    return encryptedText;
  }
}

// Internal helpers that always read paths from exports so tests can override them.
function configDir()  { return module.exports.CONFIG_DIR; }
function configFile() { return module.exports.CONFIG_FILE; }

/** Ensure config directory and file exist with sane defaults. */
function initConfig() {
  if (!fs.existsSync(configDir())) {
    fs.mkdirSync(configDir(), { recursive: true });
  }
  if (!fs.existsSync(configFile())) {
    const defaultConfig = {
      version: '1.0.0',
      defaultModel: null,
      models: {},
      screenshotInterval: 5000, // ms
      maxHistoryEntries: 100,
    };
    fs.writeFileSync(configFile(), JSON.stringify(defaultConfig, null, 2));
  }
}

/** Read and return the raw config object. */
function readConfig() {
  initConfig();
  return JSON.parse(fs.readFileSync(configFile(), 'utf8'));
}

/** Write the config object back to disk. */
function writeConfig(config) {
  initConfig();
  fs.writeFileSync(configFile(), JSON.stringify(config, null, 2));
}

/**
 * Add or update a model entry.
 * @param {string} name     - Unique name for this model entry (e.g. "gpt4")
 * @param {string} provider - "openai" | "anthropic" | "ollama"
 * @param {string} model    - Model identifier (e.g. "gpt-4o", "claude-opus-4-6")
 * @param {string} apiKey   - Raw API key (will be encrypted before storage)
 * @param {object} options  - Provider-specific options (e.g. { baseUrl })
 */
function addModel(name, provider, model, apiKey, options = {}) {
  const config = readConfig();
  config.models[name] = {
    provider,
    model,
    apiKey: apiKey ? encrypt(apiKey) : null,
    options,
    addedAt: new Date().toISOString(),
  };
  // First model becomes the default automatically
  if (!config.defaultModel) {
    config.defaultModel = name;
  }
  writeConfig(config);
}

/**
 * Remove a model entry by name.
 */
function removeModel(name) {
  const config = readConfig();
  if (!config.models[name]) throw new Error(`Model "${name}" not found`);
  delete config.models[name];
  if (config.defaultModel === name) {
    const remaining = Object.keys(config.models);
    config.defaultModel = remaining.length > 0 ? remaining[0] : null;
  }
  writeConfig(config);
}

/**
 * Get a model entry with its API key decrypted.
 */
function getModel(name) {
  const config = readConfig();
  const entry = config.models[name];
  if (!entry) return null;
  return {
    ...entry,
    apiKey: entry.apiKey ? decrypt(entry.apiKey) : null,
  };
}

/**
 * List all models (API keys are masked for display).
 */
function listModels() {
  const config = readConfig();
  return Object.entries(config.models).map(([name, entry]) => ({
    name,
    provider: entry.provider,
    model: entry.model,
    apiKey: entry.apiKey ? '***' + decrypt(entry.apiKey).slice(-4) : '(none)',
    isDefault: config.defaultModel === name,
    addedAt: entry.addedAt,
  }));
}

/**
 * Set the default model.
 */
function setDefaultModel(name) {
  const config = readConfig();
  if (!config.models[name]) throw new Error(`Model "${name}" not found`);
  config.defaultModel = name;
  writeConfig(config);
}

/**
 * Return the default model entry (decrypted).
 */
function getDefaultModel() {
  const config = readConfig();
  if (!config.defaultModel) return null;
  return getModel(config.defaultModel);
}

// ─── Project management ───────────────────────────────────────────────────────

/**
 * Save a project with a friendly name and set it as active.
 * Name defaults to the folder name if not provided.
 * @param {string} projectPath
 * @param {string} [name]
 */
function saveProject(projectPath, name) {
  const cfg = readConfig();
  if (!cfg.projects) cfg.projects = {};
  const projectName = name || require('path').basename(projectPath);
  cfg.projects[projectName] = projectPath;
  cfg.activeProject = projectPath;
  cfg.activeProjectName = projectName;
  writeConfig(cfg);
  return projectName;
}

/**
 * Switch active project by name.
 * @param {string} name
 */
function goToProject(name) {
  const cfg = readConfig();
  if (!cfg.projects || !cfg.projects[name]) return null;
  cfg.activeProject = cfg.projects[name];
  cfg.activeProjectName = name;
  writeConfig(cfg);
  return cfg.projects[name];
}

/**
 * List all saved projects.
 * @returns {{ name, path, active }[]}
 */
function listProjects() {
  const cfg = readConfig();
  const projects = cfg.projects || {};
  return Object.entries(projects).map(([name, path]) => ({
    name,
    path,
    active: cfg.activeProject === path,
  }));
}

/**
 * Remove a saved project by name.
 * @param {string} name
 */
function removeProject(name) {
  const cfg = readConfig();
  if (!cfg.projects || !cfg.projects[name]) throw new Error(`Project "${name}" not found`);
  delete cfg.projects[name];
  if (cfg.activeProjectName === name) {
    const remaining = Object.entries(cfg.projects || {});
    if (remaining.length > 0) {
      cfg.activeProject = remaining[0][1];
      cfg.activeProjectName = remaining[0][0];
    } else {
      cfg.activeProject = null;
      cfg.activeProjectName = null;
    }
  }
  writeConfig(cfg);
}

/**
 * Set the active project directory (legacy — also used internally).
 * @param {string} projectPath
 */
function setProject(projectPath) {
  const cfg = readConfig();
  cfg.activeProject = projectPath;
  writeConfig(cfg);
}

/**
 * Get the active project path.
 * @returns {string|null}
 */
function getProject() {
  const cfg = readConfig();
  return cfg.activeProject || null;
}

/**
 * Get the active project name.
 * @returns {string|null}
 */
function getProjectName() {
  const cfg = readConfig();
  return cfg.activeProjectName || null;
}

module.exports = {
  CONFIG_DIR,
  CONFIG_FILE,
  initConfig,
  readConfig,
  writeConfig,
  addModel,
  removeModel,
  getModel,
  listModels,
  setDefaultModel,
  getDefaultModel,
  setProject,
  getProject,
  getProjectName,
  saveProject,
  goToProject,
  listProjects,
  removeProject,
};
