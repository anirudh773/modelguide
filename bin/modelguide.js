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

program.parseAsync(process.argv).catch(err => {
  console.error(err.message);
  process.exit(1);
});
