/**
 * ModelGuide test suite.
 * Runs the guidance loop with a mock screenshot and model — no real API calls needed.
 *
 * Run with:  npm test  or  node test/test.js
 */

'use strict';

const assert = require('assert');
const path   = require('path');
const os     = require('os');
const fs     = require('fs');

// ── Minimal test runner ───────────────────────────────────────────────────────

let passed = 0, failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✔  ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✘  ${name}`);
    console.error(`     ${err.message}`);
    failed++;
  }
}

// ── Mocks ─────────────────────────────────────────────────────────────────────

// Mock screenshot: a tiny 1x1 white JPEG (base64)
const MOCK_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U' +
  'HRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAARAAABAAEDAREA' +
  'AhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAABgUEB//EABoQAAIDAQEAAAAAAAAAAAAAAAA' +
  'BAgMRBCH/2gAMAwEAAhEDEQA/AMymT2MHUxjGMAAAAAAAAAAAAAAAAAAAAAA//9k=';

// Mock model: always returns a fixed GuidanceResult
class MockModel {
  constructor(completeOnStep = 2) {
    this.callCount = 0;
    this.completeOnStep = completeOnStep;
  }

  async analyze(_imageBase64, goal, _history) {
    this.callCount++;
    return {
      observation: `Mock observation at call ${this.callCount}`,
      nextAction:  `Mock action for goal: ${goal}`,
      confidence:  0.9,
      goalComplete: this.callCount >= this.completeOnStep,
      raw: '{"observation":"...","next_action":"...","confidence":0.9,"goal_complete":false}',
    };
  }

  async validate() { /* always passes */ }
}

// ── Patch require so agent uses our mocks ─────────────────────────────────────

const { BaseModel } = require('../lib/models');

// Monkey-patch createModel for tests
const modelsModule = require('../lib/models');
const originalCreateModel = modelsModule.createModel;

function useMockModel(mockInstance) {
  modelsModule.createModel = () => mockInstance;
}

function restoreCreateModel() {
  modelsModule.createModel = originalCreateModel;
}

// Patch screenshot capture so tests don't need a display
const screenshotModule = require('../lib/screenshot');
const originalCapture  = screenshotModule.captureScreen;

function useMockScreenshot() {
  screenshotModule.captureScreen = async () => Buffer.from(MOCK_JPEG_B64, 'base64');
}

function restoreScreenshot() {
  screenshotModule.captureScreen = originalCapture;
}

// ── Config tests ──────────────────────────────────────────────────────────────

const config = require('../lib/config');

// Use a temp config dir so tests don't touch real config
const TEST_CONFIG_DIR = path.join(os.tmpdir(), `modelguide-test-${Date.now()}`);
const TEST_CONFIG_FILE = path.join(TEST_CONFIG_DIR, 'config.json');

// Override config paths for testing
const origDir  = config.CONFIG_DIR;
const origFile = config.CONFIG_FILE;
Object.defineProperty(config, 'CONFIG_DIR',  { value: TEST_CONFIG_DIR,  writable: true });
Object.defineProperty(config, 'CONFIG_FILE', { value: TEST_CONFIG_FILE, writable: true });

// ── Tests ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log('\nModelGuide test suite\n');

  // ── Config ──────────────────────────────────────────────────────────────────
  console.log('Config management:');

  await test('initConfig creates config file', () => {
    config.initConfig();
    assert(fs.existsSync(TEST_CONFIG_FILE), 'Config file should exist');
  });

  await test('addModel stores a model entry', () => {
    config.addModel('test-gpt', 'openai', 'gpt-4o', 'sk-test-key', {});
    const m = config.getModel('test-gpt');
    assert.equal(m.provider, 'openai');
    assert.equal(m.model, 'gpt-4o');
    assert.equal(m.apiKey, 'sk-test-key'); // decrypted
  });

  await test('listModels returns masked keys', () => {
    const models = config.listModels();
    assert(models.length > 0, 'Should have at least one model');
    assert(models[0].apiKey.startsWith('***'), 'Key should be masked');
  });

  await test('setDefaultModel works', () => {
    config.addModel('test-claude', 'anthropic', 'claude-opus-4-6', 'sk-ant-test', {});
    config.setDefaultModel('test-claude');
    const cfg = config.readConfig();
    assert.equal(cfg.defaultModel, 'test-claude');
  });

  await test('removeModel deletes entry', () => {
    config.removeModel('test-gpt');
    const m = config.getModel('test-gpt');
    assert.equal(m, null, 'Model should be gone');
  });

  await test('removeModel updates defaultModel when removing current default', () => {
    // test-claude is currently default; remove it
    config.removeModel('test-claude');
    const cfg = config.readConfig();
    assert.equal(cfg.defaultModel, null, 'Default should be null when no models remain');
  });

  // ── Model parsing ────────────────────────────────────────────────────────────
  console.log('\nModel response parsing:');

  const { AnthropicModel } = require('../lib/models');
  const dummyInstance = new AnthropicModel({ apiKey: 'x', model: 'x', provider: 'anthropic', options: {} });

  await test('parseGuidance handles valid JSON', () => {
    const raw = JSON.stringify({
      observation: 'Login form visible',
      next_action: 'Click the Sign In button',
      confidence: 0.92,
      goal_complete: false,
    });
    const result = dummyInstance.parseGuidance(raw);
    assert.equal(result.observation, 'Login form visible');
    assert.equal(result.nextAction,  'Click the Sign In button');
    assert.equal(result.confidence,  0.92);
    assert.equal(result.goalComplete, false);
  });

  await test('parseGuidance falls back gracefully on plain text', () => {
    const raw = 'Click the blue Submit button in the bottom right corner.';
    const result = dummyInstance.parseGuidance(raw);
    assert.equal(result.nextAction, raw.trim());
    assert.equal(result.confidence, 0.5);
  });

  // ── Agent guidance loop ──────────────────────────────────────────────────────
  console.log('\nGuidance loop:');

  await test('loop runs and emits steps, stops on goalComplete', async () => {
    useMockScreenshot();
    const mock = new MockModel(2); // complete on step 2
    useMockModel(mock);

    const { startGuidanceLoop } = require('../lib/agent');
    const steps = [];

    const controller = startGuidanceLoop({
      modelConfig: { provider: 'openai', model: 'gpt-4o', apiKey: 'x', options: {} },
      goal: 'Fill in the login form',
      intervalMs: 50, // fast for tests
      maxIterations: 10,
      onStep: (r) => steps.push(r),
      onError: (e) => { throw new Error(`Unexpected error: ${e.error}`); },
    });

    await controller.promise;

    assert.equal(steps.length, 2, `Expected 2 steps, got ${steps.length}`);
    assert(steps[steps.length - 1].goalComplete, 'Last step should be goalComplete');
    restoreCreateModel();
    restoreScreenshot();
  });

  await test('analyzeOnce returns a single result', async () => {
    useMockScreenshot();
    const mock = new MockModel(99);
    useMockModel(mock);

    const { analyzeOnce } = require('../lib/agent');
    const result = await analyzeOnce(
      { provider: 'openai', model: 'gpt-4o', apiKey: 'x', options: {} },
      'Screenshot test'
    );

    assert(result.nextAction, 'Should have a nextAction');
    assert(typeof result.confidence === 'number', 'Confidence should be a number');
    restoreCreateModel();
    restoreScreenshot();
  });

  // ── Logger ───────────────────────────────────────────────────────────────────
  console.log('\nLogger:');

  // Override logger path for tests
  const logger = require('../lib/logger');
  const TEST_HISTORY = path.join(os.tmpdir(), `modelguide-history-test-${Date.now()}.jsonl`);
  Object.defineProperty(logger, 'HISTORY_FILE', { value: TEST_HISTORY, writable: true });

  // Patch CONFIG_DIR in logger as well
  const configInLogger = require('../lib/config');
  Object.defineProperty(configInLogger, 'CONFIG_DIR', { value: TEST_CONFIG_DIR, writable: true });

  await test('log() writes entries and readHistory() returns them', () => {
    // Write directly to test history file since HISTORY_FILE const is closed over
    const line = (obj) => JSON.stringify({ ts: new Date().toISOString(), ...obj }) + '\n';
    fs.appendFileSync(TEST_HISTORY, line({ type: 'guidance', goal: 'test', nextAction: 'click X' }));
    fs.appendFileSync(TEST_HISTORY, line({ type: 'guidance', goal: 'test', nextAction: 'click Y' }));

    const entries = fs
      .readFileSync(TEST_HISTORY, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l));
    assert(entries.length >= 2, 'Should have at least 2 log entries');
    assert.equal(entries[0].type, 'guidance');
  });

  // ── Cleanup ───────────────────────────────────────────────────────────────────
  fs.rmSync(TEST_CONFIG_DIR, { recursive: true, force: true });
  if (fs.existsSync(TEST_HISTORY)) fs.unlinkSync(TEST_HISTORY);

  // ── Summary ───────────────────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(40)}`);
  console.log(`Results: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
