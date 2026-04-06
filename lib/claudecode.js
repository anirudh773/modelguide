/**
 * Claude Code integration for ModelGuide.
 * Spawns the `claude` CLI to run prompts inside a project directory.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const CLAUDE_BIN = 'claude';

/**
 * Run a single prompt in a project directory using Claude Code.
 * Streams output live to the terminal.
 *
 * @param {string} prompt      - The prompt to send to Claude Code
 * @param {string} projectPath - Absolute path to the project directory
 * @param {object} options
 * @param {boolean} options.skipPermissions - Pass --dangerously-skip-permissions (auto-approve all actions)
 * @param {function} options.onData         - Called with each chunk of stdout
 * @param {function} options.onError        - Called with each chunk of stderr
 * @returns {Promise<string>}  - Full output from Claude Code
 */
function runPrompt(prompt, projectPath, options = {}) {
  const { skipPermissions = false, onData, onError } = options;

  return new Promise((resolve, reject) => {
    if (!fs.existsSync(projectPath)) {
      return reject(new Error(`Project path does not exist: ${projectPath}`));
    }

    const args = ['--print', prompt];
    if (skipPermissions) args.push('--dangerously-skip-permissions');

    const proc = spawn(CLAUDE_BIN, args, {
      cwd: projectPath,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';

    proc.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      output += text;
      if (onData) onData(text);
    });

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      if (onError) onError(text);
    });

    proc.on('close', (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`Claude Code exited with code ${code}`));
    });

    proc.on('error', (err) => {
      reject(new Error(`Failed to start Claude Code: ${err.message}`));
    });
  });
}

/**
 * Run a sequence of prompts one after another in the same project.
 * Each prompt sees the output of the previous one (passed as context).
 *
 * @param {string[]} prompts     - Array of prompt strings
 * @param {string}   projectPath
 * @param {object}   options     - Same as runPrompt options
 * @param {function} onStep      - Called after each step: ({ index, prompt, output })
 * @returns {Promise<string[]>}  - Array of outputs per prompt
 */
async function runSequence(prompts, projectPath, options = {}, onStep = () => {}) {
  const results = [];
  for (let i = 0; i < prompts.length; i++) {
    const output = await runPrompt(prompts[i], projectPath, options);
    results.push(output);
    onStep({ index: i + 1, total: prompts.length, prompt: prompts[i], output });
  }
  return results;
}

/**
 * Open the project in the system's default editor (VS Code if available, else Finder).
 * @param {string} projectPath
 */
function openProject(projectPath) {
  const { execSync } = require('child_process');
  try {
    execSync(`code "${projectPath}"`, { stdio: 'ignore' });
  } catch {
    try {
      execSync(`open "${projectPath}"`, { stdio: 'ignore' }); // macOS Finder
    } catch {
      // silently ignore if neither is available
    }
  }
}

module.exports = { runPrompt, runSequence, openProject };
