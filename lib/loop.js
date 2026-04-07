/**
 * Infinite collaboration loop between ModelGuide AI and Claude Code.
 *
 * Flow:
 *   1. ModelGuide AI receives the problem statement + Claude Code's last output
 *   2. ModelGuide AI generates the next concrete instruction
 *   3. That instruction is sent to Claude Code inside the project folder
 *   4. Claude Code's output feeds back to ModelGuide AI
 *   5. Repeat until stopped
 */

const { createModel } = require('./models');
const { runPrompt }   = require('./claudecode');
const { log }         = require('./logger');
const axios           = require('axios');

// ── Orchestrator prompt ───────────────────────────────────────────────────────

const ORCHESTRATOR_SYSTEM = `You are an expert software architect and AI orchestrator.
You are collaborating with Claude Code (an AI coding assistant) to solve a problem step by step.

Your job:
- Read the problem statement and Claude Code's latest response
- Decide the single best next instruction to give Claude Code
- Keep instructions concrete, specific, and actionable
- Each instruction should make measurable progress toward the goal
- When the goal is fully achieved, respond ONLY with: GOAL_COMPLETE

Rules:
- Do NOT write code yourself — instruct Claude Code to do it
- One instruction at a time
- Build on what Claude Code already did
- If Claude Code made an error, guide it to fix it
- Keep each instruction under 200 words`;

/**
 * Ask the orchestrator AI what to do next.
 * @param {object} modelConfig   - Decrypted model entry
 * @param {string} problem       - Original problem statement
 * @param {string} lastOutput    - Claude Code's last response
 * @param {number} iteration     - Current loop iteration
 * @returns {Promise<string>}    - Next instruction for Claude Code, or "GOAL_COMPLETE"
 */
async function getNextInstruction(modelConfig, problem, lastOutput, iteration) {
  const userMessage = [
    `Problem statement: ${problem}`,
    '',
    iteration === 1
      ? 'This is the first step. Claude Code has not done anything yet.'
      : `Claude Code's last response:\n${lastOutput.slice(0, 3000)}`,
    '',
    'What is the single best next instruction to give Claude Code?',
  ].join('\n');

  // Use the provider's raw API since we just need text, no image
  switch (modelConfig.provider) {
    case 'openai':    return callOpenAI(modelConfig, userMessage);
    case 'anthropic': return callAnthropic(modelConfig, userMessage);
    case 'ollama':    return callOllama(modelConfig, userMessage);
    default: throw new Error(`Unsupported provider: ${modelConfig.provider}`);
  }
}

async function callOpenAI(cfg, userMessage) {
  const res = await axios.post(
    `${cfg.options?.baseUrl || 'https://api.openai.com/v1'}/chat/completions`,
    {
      model: cfg.model,
      max_tokens: 512,
      messages: [
        { role: 'system', content: ORCHESTRATOR_SYSTEM },
        { role: 'user',   content: userMessage },
      ],
    },
    { headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' }, timeout: 30_000 }
  );
  return res.data.choices[0].message.content.trim();
}

async function callAnthropic(cfg, userMessage) {
  const res = await axios.post(
    'https://api.anthropic.com/v1/messages',
    {
      model: cfg.model,
      max_tokens: 512,
      system: ORCHESTRATOR_SYSTEM,
      messages: [{ role: 'user', content: userMessage }],
    },
    {
      headers: {
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      timeout: 30_000,
    }
  );
  return res.data.content[0].text.trim();
}

async function callOllama(cfg, userMessage) {
  const res = await axios.post(
    `${cfg.options?.baseUrl || 'http://localhost:11434'}/api/generate`,
    {
      model: cfg.model,
      system: ORCHESTRATOR_SYSTEM,
      prompt: userMessage,
      stream: false,
      options: { num_predict: 512 },
    },
    { timeout: 60_000 }
  );
  return res.data.response.trim();
}

// ── Main loop ─────────────────────────────────────────────────────────────────

/**
 * Start the infinite collaboration loop.
 * @param {object} options
 * @param {object}   options.modelConfig   - Orchestrator model (from config)
 * @param {string}   options.problem       - Problem statement
 * @param {string}   options.projectPath   - Folder where Claude Code runs
 * @param {function} options.onIteration   - Called each loop: ({ iteration, instruction, output })
 * @param {function} options.onStop        - Called when loop ends
 * @param {function} [options.onError]     - Called on non-fatal errors
 * @returns {{ stop: function, promise: Promise }}
 */
function startCollabLoop({ modelConfig, problem, projectPath, onIteration, onStop, onError = () => {} }) {
  let stopped  = false;
  let iteration = 0;
  let lastOutput = '';

  const promise = (async () => {
    while (!stopped) {
      iteration++;

      // ── Step 1: Orchestrator decides next instruction ──────────────────────
      let instruction;
      try {
        instruction = await getNextInstruction(modelConfig, problem, lastOutput, iteration);
      } catch (err) {
        onError({ phase: 'orchestrator', iteration, error: err.message });
        await sleep(3000);
        continue;
      }

      // Check if orchestrator says we're done
      if (instruction.includes('GOAL_COMPLETE')) {
        onStop({ reason: 'goal_complete', iteration });
        break;
      }

      // ── Step 2: Send instruction to Claude Code ────────────────────────────
      let claudeOutput = '';
      try {
        claudeOutput = await runPrompt(instruction, projectPath, {
          skipPermissions: true,
          onData: (chunk) => { claudeOutput += chunk; },
        });
      } catch (err) {
        onError({ phase: 'claude_code', iteration, error: err.message });
        lastOutput = `Error from Claude Code: ${err.message}`;
        await sleep(3000);
        continue;
      }

      lastOutput = claudeOutput;

      // ── Step 3: Log and emit ───────────────────────────────────────────────
      log({ type: 'collab', iteration, problem, instruction, output: claudeOutput.slice(0, 500) });
      onIteration({ iteration, instruction, output: claudeOutput });

      if (stopped) break;
    }

    if (!stopped) onStop({ reason: 'stopped', iteration });
  })();

  return {
    stop() { stopped = true; },
    promise,
  };
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

module.exports = { startCollabLoop };
