#!/usr/bin/env node
/**
 * ModelGuide CLI entry point.
 * Usage: modelguide <command> [options]
 */

'use strict';

// Load .env if present (for local development)
require('dotenv').config();

const { Command } = require('commander');
const inquirer = require('inquirer');

const config = require('../lib/config');
const { listProviders, createModel } = require('../lib/models');
const { startGuidanceLoop } = require('../lib/agent');
const { readHistory } = require('../lib/logger');
const speaker = require('../lib/speaker');
const { runPrompt, runSequence, openProject } = require('../lib/claudecode');
const { startWhatsApp }   = require('../lib/whatsapp');
const { startCollabLoop } = require('../lib/loop');

// Chalk and ora are ESM-only in v5/v8; dynamic import them.
let chalk, ora;
async function loadCLIDeps() {
  if (!chalk) chalk = (await import('chalk')).default;
  if (!ora)   ora   = (await import('ora')).default;
}

const program = new Command();

program
  .name('modelguide')
  .description('AI-powered task guidance via screenshot analysis')
  .version('1.0.0');

// ─────────────────────────────────────────────────────────────────────────────
// modelguide init
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('init')
  .description('Initialize ModelGuide config in ~/.config/modelguide/')
  .action(async () => {
    await loadCLIDeps();
    config.initConfig();
    console.log(chalk.green('✔ ModelGuide initialized.'));
    console.log(chalk.dim(`Config stored at: ${config.CONFIG_FILE}`));
    console.log('');
    console.log('Next step: add a model with  ' + chalk.cyan('modelguide add-model'));
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide add-model
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('add-model')
  .description('Connect a new AI model / API key')
  .option('-n, --name <name>',         'Unique name for this model entry')
  .option('-p, --provider <provider>', `Provider (${listProviders().join(', ')})`)
  .option('-m, --model <model>',       'Model identifier (e.g. gpt-4o, claude-opus-4-6)')
  .option('-k, --api-key <key>',       'API key (omit for Ollama)')
  .option('--base-url <url>',          'Custom base URL (for Ollama or proxies)')
  .action(async (opts) => {
    await loadCLIDeps();

    // Interactive prompts for any missing options
    const answers = await inquirer.prompt([
      {
        type: 'input',
        name: 'name',
        message: 'Name for this model entry:',
        when: !opts.name,
        validate: v => v.trim() ? true : 'Name cannot be empty',
      },
      {
        type: 'list',
        name: 'provider',
        message: 'Provider:',
        choices: listProviders(),
        when: !opts.provider,
      },
      {
        type: 'input',
        name: 'model',
        message: 'Model identifier:',
        when: !opts.model,
        default: (a) => {
          const p = opts.provider || a.provider;
          if (p === 'openai')     return 'gpt-4o';
          if (p === 'anthropic')  return 'claude-opus-4-6';
          if (p === 'ollama')     return 'llava';
          return '';
        },
      },
      {
        type: 'password',
        name: 'apiKey',
        message: 'API key (leave blank for Ollama):',
        when: (a) => {
          const p = opts.provider || a.provider;
          return !opts.apiKey && p !== 'ollama';
        },
      },
    ]);

    const name     = opts.name     || answers.name;
    const provider = opts.provider || answers.provider;
    const model    = opts.model    || answers.model;
    const apiKey   = opts.apiKey   || answers.apiKey || '';

    const options = {};
    if (opts.baseUrl) options.baseUrl = opts.baseUrl;

    const spinner = ora('Validating connection…').start();
    try {
      // Quick validation before saving
      const entry = { provider, model, apiKey, options };
      const instance = createModel(entry);
      await instance.validate();
      spinner.succeed('Connection validated');
    } catch (err) {
      spinner.warn(`Validation failed: ${err.message}`);
      const { proceed } = await inquirer.prompt([{
        type: 'confirm',
        name: 'proceed',
        message: 'Save anyway?',
        default: false,
      }]);
      if (!proceed) { console.log(chalk.yellow('Aborted.')); return; }
    }

    config.addModel(name, provider, model, apiKey, options);
    console.log(chalk.green(`✔ Model "${name}" saved.`));

    const cfg = config.readConfig();
    if (cfg.defaultModel === name) {
      console.log(chalk.dim('(Set as default model)'));
    }
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide list-models
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('list-models')
  .description('Show all connected models')
  .action(async () => {
    await loadCLIDeps();
    const models = config.listModels();

    if (models.length === 0) {
      console.log(chalk.yellow('No models configured. Run: modelguide add-model'));
      return;
    }

    console.log('');
    for (const m of models) {
      const badge = m.isDefault ? chalk.green(' [default]') : '';
      console.log(`${chalk.bold(m.name)}${badge}`);
      console.log(`  Provider : ${m.provider}`);
      console.log(`  Model    : ${m.model}`);
      console.log(`  API Key  : ${m.apiKey}`);
      console.log(`  Added    : ${m.addedAt}`);
      console.log('');
    }
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide set-default
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('set-default <name>')
  .description('Set the default model used for guidance')
  .action(async (name) => {
    await loadCLIDeps();
    try {
      config.setDefaultModel(name);
      console.log(chalk.green(`✔ Default model set to "${name}"`));
    } catch (err) {
      console.error(chalk.red(err.message));
      process.exit(1);
    }
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide remove-model
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('remove-model <name>')
  .description('Remove a model entry')
  .action(async (name) => {
    await loadCLIDeps();
    try {
      config.removeModel(name);
      console.log(chalk.green(`✔ Model "${name}" removed`));
    } catch (err) {
      console.error(chalk.red(err.message));
      process.exit(1);
    }
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide guide --goal <task>
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('guide')
  .description('Start the AI guidance loop for a goal')
  .requiredOption('-g, --goal <task>', 'Describe the task you want to accomplish')
  .option('-m, --model <name>',       'Model entry to use (defaults to configured default)')
  .option('-i, --interval <ms>',      'Screenshot interval in milliseconds', '5000')
  .option('--max-steps <n>',          'Maximum guidance steps before stopping', '100')
  .option('--no-speak',               'Disable text-to-speech output')
  .option('-l, --language <lang>',    `Speech language (${speaker.listLanguages().join(', ')})`, 'english')
  .action(async (opts) => {
    await loadCLIDeps();

    // ── Resolve model ─────────────────────────────────────────────────────────
    let modelConfig;
    if (opts.model) {
      modelConfig = config.getModel(opts.model);
      if (!modelConfig) {
        console.error(chalk.red(`Model "${opts.model}" not found. Run modelguide list-models.`));
        process.exit(1);
      }
    } else {
      modelConfig = config.getDefaultModel();
      if (!modelConfig) {
        console.error(chalk.red('No default model set. Run modelguide add-model first.'));
        process.exit(1);
      }
    }

    const intervalMs    = parseInt(opts.interval, 10);
    const maxIterations = parseInt(opts.maxSteps, 10);
    const speak         = opts.speak !== false;

    speaker.setLanguage(opts.language);

    console.log('');
    console.log(chalk.bold('ModelGuide'));
    console.log(chalk.dim('─'.repeat(50)));
    console.log(`${chalk.cyan('Goal')}     : ${opts.goal}`);
    console.log(`${chalk.cyan('Model')}    : ${modelConfig.model} (${modelConfig.provider})`);
    console.log(`${chalk.cyan('Interval')}: ${intervalMs}ms`);
    console.log(`${chalk.cyan('Speech')}  : ${speak ? `on (${opts.language})` : 'off'}`);
    console.log(chalk.dim('─'.repeat(50)));
    console.log(chalk.dim('Press Ctrl-C to stop at any time.'));
    console.log('');

    let stepSpinner = ora('Capturing screen…').start();

    const controller = startGuidanceLoop({
      modelConfig,
      goal: opts.goal,
      intervalMs,
      maxIterations,
      speak,

      onStep(result) {
        stepSpinner.stop();
        console.log('');
        console.log(chalk.bold.blue(`── Step ${result.iteration} ──────────────────────────────`));
        console.log(`${chalk.cyan('Observation')} : ${result.observation}`);
        console.log(`${chalk.cyan('Next action')} : ${chalk.white.bold(result.nextAction)}`);
        console.log(`${chalk.cyan('Confidence')}  : ${(result.confidence * 100).toFixed(0)}%`);

        if (result.goalComplete) {
          console.log('');
          console.log(chalk.green.bold('✔ Goal complete!'));
        } else {
          stepSpinner = ora(chalk.dim('Waiting for next screenshot…')).start();
        }
      },

      onError({ phase, error, iteration }) {
        stepSpinner.warn(chalk.yellow(`[Step ${iteration}] ${phase} error: ${error}`));
        stepSpinner = ora(chalk.dim('Retrying…')).start();
      },
    });

    // Handle Ctrl-C gracefully
    process.on('SIGINT', () => {
      stepSpinner.stop();
      console.log('');
      console.log(chalk.yellow('Guidance stopped by user.'));
      controller.stop();
    });

    await controller.promise;
    stepSpinner.stop();
    console.log('');
    console.log(chalk.dim('Session ended.'));
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide history
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('history')
  .description('Show recent guidance history')
  .option('-n, --lines <n>', 'Number of entries to show', '10')
  .action(async (opts) => {
    await loadCLIDeps();
    const entries = readHistory(parseInt(opts.lines, 10));

    if (entries.length === 0) {
      console.log(chalk.dim('No history yet.'));
      return;
    }

    console.log('');
    for (const e of entries) {
      if (e.type === 'guidance') {
        console.log(
          `${chalk.dim(e.ts)}  ${chalk.cyan('step ' + e.iteration)}  ${e.nextAction}`
        );
      } else if (e.type === 'error') {
        console.log(
          `${chalk.dim(e.ts)}  ${chalk.red('error')}  [${e.phase}] ${e.error}`
        );
      }
    }
    console.log('');
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide open [path] [--name <name>]  — save & activate a project
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('open [path]')
  .description('Save and set the active project (defaults to current directory)')
  .option('-n, --name <name>', 'Friendly name for this project (defaults to folder name)')
  .option('--launch',          'Also open in VS Code / Finder')
  .action(async (projectPath, opts) => {
    await loadCLIDeps();
    const fs   = require('fs');
    const path = require('path');
    const resolvedPath = path.resolve(projectPath || process.cwd());

    if (!fs.existsSync(resolvedPath)) {
      console.error(chalk.red(`Path does not exist: ${resolvedPath}`));
      process.exit(1);
    }

    const name = config.saveProject(resolvedPath, opts.name);
    console.log(chalk.green(`✔ Project "${name}" saved and set as active`));
    console.log(chalk.dim(`  Path: ${resolvedPath}`));

    if (opts.launch) {
      openProject(resolvedPath);
      console.log(chalk.dim('  Opening in editor…'));
    }
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide go <name>  — switch active project by name
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('go <name>')
  .description('Switch to a saved project by name')
  .action(async (name) => {
    await loadCLIDeps();

    // Fuzzy-ish match: try exact, then case-insensitive prefix
    let projectPath = config.goToProject(name);
    if (!projectPath) {
      const all = config.listProjects();
      const match = all.find(p => p.name.toLowerCase().startsWith(name.toLowerCase()));
      if (match) projectPath = config.goToProject(match.name);
    }

    if (!projectPath) {
      console.error(chalk.red(`Project "${name}" not found.`));
      console.log(chalk.dim('Run: modelguide projects  — to see all saved projects'));
      process.exit(1);
    }

    console.log(chalk.green(`✔ Switched to "${config.getProjectName()}"`));
    console.log(chalk.dim(`  Path: ${projectPath}`));
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide projects  — list all saved projects
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('projects')
  .description('List all saved projects')
  .action(async () => {
    await loadCLIDeps();
    const projects = config.listProjects();

    if (projects.length === 0) {
      console.log(chalk.yellow('No projects saved yet. Run: modelguide open <path>'));
      return;
    }

    console.log('');
    for (const p of projects) {
      const active = p.active ? chalk.green(' ● active') : chalk.dim(' ○');
      console.log(`  ${chalk.bold(p.name)}${active}`);
      console.log(chalk.dim(`    ${p.path}`));
    }
    console.log('');
    console.log(chalk.dim('Switch with: modelguide go <name>'));
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide project  — show current active project
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('project')
  .description('Show the currently active project')
  .action(async () => {
    await loadCLIDeps();
    const p    = config.getProject();
    const name = config.getProjectName();
    if (!p) {
      console.log(chalk.yellow('No active project. Run: modelguide open <path>'));
    } else {
      console.log(`${chalk.bold(name || 'Active project')}: ${chalk.cyan(p)}`);
    }
  });


// ─────────────────────────────────────────────────────────────────────────────
// modelguide ask "<prompt>"   — send a prompt to Claude Code in the project
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('ask <prompt>')
  .description('Send a prompt to Claude Code inside the active project')
  .option('-p, --project <path>', 'Project path (overrides saved active project)')
  .option('--yes',                'Auto-approve all Claude Code actions (--dangerously-skip-permissions)')
  .action(async (prompt, opts) => {
    await loadCLIDeps();

    const projectPath = opts.project
      ? require('path').resolve(opts.project)
      : config.getProject();

    if (!projectPath) {
      console.error(chalk.red('No project set. Run: modelguide open <path>'));
      process.exit(1);
    }

    const projectName = config.getProjectName() || require('path').basename(projectPath);
    console.log('');
    console.log(`${chalk.bold('Project')} : ${chalk.cyan(projectName)} ${chalk.dim(`(${projectPath})`)}`);
    console.log(`${chalk.bold('Prompt')}  : ${prompt}`);
    console.log(chalk.dim('─'.repeat(50)));

    const spinner = ora('Claude Code is thinking…').start();

    try {
      await runPrompt(prompt, projectPath, {
        skipPermissions: opts.yes || false,
        onData(text) {
          spinner.stop();
          process.stdout.write(text);
        },
        onError(text) {
          spinner.stop();
          process.stderr.write(chalk.dim(text));
        },
      });
      console.log('');
      console.log(chalk.green('✔ Done'));
    } catch (err) {
      spinner.fail(chalk.red(err.message));
      process.exit(1);
    }
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide run-tasks <file.json>  — run a sequence of prompts from a JSON file
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('run-tasks <file>')
  .description('Run a sequence of Claude Code prompts from a JSON file')
  .option('-p, --project <path>', 'Project path (overrides saved active project)')
  .option('--yes',                'Auto-approve all Claude Code actions')
  .action(async (file, opts) => {
    await loadCLIDeps();
    const fs   = require('fs');
    const path = require('path');

    const projectPath = opts.project
      ? path.resolve(opts.project)
      : config.getProject();

    if (!projectPath) {
      console.error(chalk.red('No project set. Run: modelguide open <path>'));
      process.exit(1);
    }

    const filePath = path.resolve(file);
    if (!fs.existsSync(filePath)) {
      console.error(chalk.red(`File not found: ${filePath}`));
      process.exit(1);
    }

    let prompts;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      prompts = Array.isArray(raw) ? raw : raw.prompts;
      if (!Array.isArray(prompts)) throw new Error('Expected an array of prompts');
    } catch (err) {
      console.error(chalk.red(`Invalid tasks file: ${err.message}`));
      process.exit(1);
    }

    console.log('');
    console.log(`${chalk.bold('Project')} : ${chalk.cyan(projectPath)}`);
    console.log(`${chalk.bold('Tasks')}   : ${prompts.length}`);
    console.log(chalk.dim('─'.repeat(50)));

    await runSequence(
      prompts,
      projectPath,
      {
        skipPermissions: opts.yes || false,
        onData: (text) => process.stdout.write(text),
        onError: (text) => process.stderr.write(chalk.dim(text)),
      },
      ({ index, total, prompt }) => {
        console.log('');
        console.log(chalk.bold.blue(`── Task ${index}/${total}: ${prompt.slice(0, 60)}${prompt.length > 60 ? '…' : ''}`));
      }
    );

    console.log('');
    console.log(chalk.green(`✔ All ${prompts.length} tasks complete`));
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide collab  — infinite AI ↔ Claude Code loop
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('collab')
  .description('Start infinite loop: ModelGuide AI orchestrates Claude Code toward a goal')
  .requiredOption('-p, --problem <statement>', 'The problem statement / goal to work toward')
  .option('-f, --folder <path>',   'Project folder (created if it does not exist). Defaults to active project.')
  .option('-m, --model <name>',    'Orchestrator model to use (defaults to configured default)')
  .action(async (opts) => {
    await loadCLIDeps();
    const fs   = require('fs');
    const path = require('path');

    // ── Resolve project folder ───────────────────────────────────────────────
    let projectPath;
    if (opts.folder) {
      projectPath = path.resolve(opts.folder);
      if (!fs.existsSync(projectPath)) {
        fs.mkdirSync(projectPath, { recursive: true });
        console.log(chalk.dim(`Created folder: ${projectPath}`));
      }
    } else {
      projectPath = config.getProject();
      if (!projectPath) {
        console.error(chalk.red('No folder set. Use --folder <path> or run: modelguide open <path>'));
        process.exit(1);
      }
    }

    // ── Resolve orchestrator model ───────────────────────────────────────────
    let modelConfig;
    if (opts.model) {
      modelConfig = config.getModel(opts.model);
      if (!modelConfig) {
        console.error(chalk.red(`Model "${opts.model}" not found.`));
        process.exit(1);
      }
    } else {
      modelConfig = config.getDefaultModel();
      if (!modelConfig) {
        console.error(chalk.red('No default model. Run: modelguide add-model'));
        process.exit(1);
      }
    }

    // Save folder as active project
    config.saveProject(projectPath);

    console.log('');
    console.log(chalk.bold.magenta('⚡ ModelGuide Collab Mode'));
    console.log(chalk.dim('─'.repeat(60)));
    console.log(`${chalk.cyan('Orchestrator')} : ${modelConfig.model} (${modelConfig.provider})`);
    console.log(`${chalk.cyan('Executor')}     : Claude Code`);
    console.log(`${chalk.cyan('Folder')}       : ${projectPath}`);
    console.log(`${chalk.cyan('Problem')}      : ${opts.problem}`);
    console.log(chalk.dim('─'.repeat(60)));
    console.log(chalk.dim('Press Ctrl-C to stop the loop at any time.'));
    console.log('');

    const controller = startCollabLoop({
      modelConfig,
      problem:     opts.problem,
      projectPath,

      onIteration({ iteration, instruction, output }) {
        console.log('');
        console.log(chalk.bold.magenta(`── Iteration ${iteration} ${'─'.repeat(45)}`));
        console.log('');
        console.log(chalk.bold.cyan('🧠 Orchestrator → Claude Code:'));
        console.log(chalk.white(instruction));
        console.log('');
        console.log(chalk.bold.green('⚡ Claude Code → Orchestrator:'));
        // Show last 40 lines of output to keep terminal clean
        const lines = output.trim().split('\n');
        const preview = lines.slice(-40).join('\n');
        console.log(chalk.dim(preview));
        console.log('');
        console.log(chalk.dim(`Completed iteration ${iteration}. Starting next…`));
      },

      onStop({ reason, iteration }) {
        console.log('');
        if (reason === 'goal_complete') {
          console.log(chalk.green.bold('🎉 Goal complete! Orchestrator decided the problem is solved.'));
        } else {
          console.log(chalk.yellow(`Loop stopped after ${iteration} iteration(s).`));
        }
      },

      onError({ phase, iteration, error }) {
        console.log(chalk.red(`\n[Iteration ${iteration}] Error in ${phase}: ${error}`));
        console.log(chalk.dim('Retrying in 3 seconds…'));
      },
    });

    // Ctrl-C stops cleanly
    process.on('SIGINT', () => {
      console.log('');
      console.log(chalk.yellow('Stopping loop…'));
      controller.stop();
    });

    await controller.promise;
  });

// ─────────────────────────────────────────────────────────────────────────────
// modelguide whatsapp  — start WhatsApp listener
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('whatsapp')
  .description('Connect WhatsApp and listen for commands')
  .option('-t, --trust <numbers>', 'Comma-separated trusted phone numbers with country code (e.g. 911234567890,1234567890). Leave empty to accept all.')
  .action(async (opts) => {
    await loadCLIDeps();

    const trustedNumbers = opts.trust
      ? opts.trust.split(',').map(n => n.trim())
      : [];

    console.log('');
    console.log(chalk.bold('ModelGuide — WhatsApp Mode'));
    console.log(chalk.dim('─'.repeat(50)));

    if (trustedNumbers.length > 0) {
      console.log(`Trusted numbers: ${chalk.cyan(trustedNumbers.join(', '))}`);
    } else {
      console.log(chalk.yellow('⚠ No trust filter set — responding to all messages.'));
      console.log(chalk.dim('  Use --trust <number> to restrict who can send commands.'));
    }

    console.log('');
    console.log('Scan the QR code below with WhatsApp on your phone:');
    console.log(chalk.dim('  WhatsApp → Linked Devices → Link a Device'));
    console.log('');

    startWhatsApp({
      trustedNumbers,

      onReady() {
        console.log('');
        console.log(chalk.green('✔ WhatsApp connected! Listening for commands…'));
        console.log('');
        console.log('Available commands (send from WhatsApp):');
        console.log(chalk.cyan('  projects') + '        — list saved projects');
        console.log(chalk.cyan('  project') + '         — show active project');
        console.log(chalk.cyan('  go <name>') + '       — switch project');
        console.log(chalk.cyan('  open <path>') + '     — add new project');
        console.log(chalk.cyan('  ask <prompt>') + '    — run Claude Code');
        console.log(chalk.cyan('  help') + '            — show commands in WhatsApp');
        console.log('');
        console.log(chalk.dim('Press Ctrl-C to stop.'));
      },

      onMessage({ from, text }) {
        const number = from.replace('@c.us', '');
        console.log(`${chalk.dim(new Date().toLocaleTimeString())} ${chalk.cyan(number)}: ${text.slice(0, 80)}`);
      },
    });

    // Keep process alive
    process.on('SIGINT', () => {
      console.log('');
      console.log(chalk.yellow('WhatsApp listener stopped.'));
      process.exit(0);
    });
  });

// ─────────────────────────────────────────────────────────────────────────────

program.parseAsync(process.argv).catch(err => {
  console.error(err.message);
  process.exit(1);
});
