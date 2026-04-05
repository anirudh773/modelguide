/**
 * Task guidance agent for ModelGuide.
 * Runs the capture → analyze → display loop until:
 *  - The model reports goalComplete = true
 *  - The user presses Ctrl-C
 *  - maxIterations is reached
 */

const { captureScreen, bufferToBase64 } = require('./screenshot');
const { createModel } = require('./models');
const { log, trimHistory } = require('./logger');
const speaker = require('./speaker');

/**
 * @typedef {object} AgentOptions
 * @property {object}   modelConfig     - Decrypted model entry from config.getModel()
 * @property {string}   goal            - What the user wants to accomplish
 * @property {number}  [intervalMs]     - Milliseconds between captures (default 5000)
 * @property {number}  [maxIterations]  - Safety cap on loop iterations (default 100)
 * @property {function}[onStep]         - Called after each step with the GuidanceResult
 * @property {function}[onError]        - Called when a non-fatal error occurs
 * @property {boolean} [speak]          - Speak guidance aloud (default true)
 */

/**
 * Start the guidance loop.
 * Returns a controller object with a `stop()` method.
 *
 * @param {AgentOptions} options
 * @returns {{ stop: function, promise: Promise<void> }}
 */
function startGuidanceLoop(options) {
  const {
    modelConfig,
    goal,
    intervalMs = 5_000,
    maxIterations = 100,
    speak = true,
    onStep = () => {},
    onError = () => {},
  } = options;

  if (!speak) speaker.disable();

  let stopped = false;
  let iteration = 0;
  const history = [];

  const model = createModel(modelConfig);

  const promise = (async () => {
    while (!stopped && iteration < maxIterations) {
      iteration++;

      // ── 1. Capture screenshot ──────────────────────────────────────────────
      let imageBase64;
      try {
        const buf = await captureScreen({ timeoutMs: 10_000 });
        imageBase64 = bufferToBase64(buf);
      } catch (err) {
        onError({ phase: 'screenshot', error: err.message, iteration });
        log({ type: 'error', phase: 'screenshot', error: err.message, iteration });
        // Wait before retrying
        await sleep(intervalMs);
        continue;
      }

      // ── 2. Analyze with model ──────────────────────────────────────────────
      let result;
      try {
        result = await model.analyze(imageBase64, goal, history);
      } catch (err) {
        onError({ phase: 'model', error: err.message, iteration });
        log({ type: 'error', phase: 'model', error: err.message, iteration });
        await sleep(intervalMs);
        continue;
      }

      // ── 3. Record & emit ──────────────────────────────────────────────────
      history.push(result);
      log({
        type: 'guidance',
        goal,
        iteration,
        observation: result.observation,
        nextAction: result.nextAction,
        confidence: result.confidence,
        goalComplete: result.goalComplete,
      });
      onStep({ ...result, iteration });

      // ── 4. Speak the next action aloud ────────────────────────────────────
      if (result.goalComplete) {
        speaker.speak('Goal complete!');
      } else {
        speaker.speak(result.nextAction);
      }

      // ── 5. Check completion ───────────────────────────────────────────────
      if (result.goalComplete) {
        stopped = true;
        break;
      }

      // ── 5. Wait before next capture ───────────────────────────────────────
      await sleep(intervalMs);
    }

    // Housekeeping: trim log file periodically
    trimHistory();
  })();

  return {
    /** Gracefully stop the guidance loop. */
    stop() { stopped = true; },
    /** Promise that resolves when the loop ends. */
    promise,
  };
}

/**
 * Run a single analysis pass (no loop). Useful for one-off checks.
 *
 * @param {object} modelConfig
 * @param {string} goal
 * @param {string} [imageBase64] - Provide a pre-captured image or omit to capture now
 * @returns {Promise<GuidanceResult>}
 */
async function analyzeOnce(modelConfig, goal, imageBase64 = null) {
  const model = createModel(modelConfig);

  if (!imageBase64) {
    const buf = await captureScreen();
    imageBase64 = bufferToBase64(buf);
  }

  const result = await model.analyze(imageBase64, goal, []);
  log({ type: 'guidance', goal, iteration: 1, ...result });
  return result;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = { startGuidanceLoop, analyzeOnce };
