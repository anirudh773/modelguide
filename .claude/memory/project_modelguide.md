---
name: ModelGuide CLI project
description: Node.js CLI tool built for Anirudh — connects AI models, captures screenshots, provides step-by-step guidance via terminal
type: project
---

ModelGuide is a Node.js CLI (npm-publishable, `modelguide` binary) located at ~/Desktop/cliTool.

**Why:** User wants a local tool to use multiple AI providers + screenshot capture to guide task automation.

**Stack:** Commander.js, screenshot-desktop, sharp, axios, dotenv, chalk, ora, inquirer.

**Key files:**
- `bin/modelguide.js` — CLI entry, all commands (init, add-model, list-models, set-default, remove-model, guide, history)
- `lib/config.js` — encrypted model/API key storage at ~/.config/modelguide/config.json (AES-256-CBC, machine-derived key)
- `lib/models.js` — provider classes (OpenAIModel, AnthropicModel, OllamaModel) + createModel() factory
- `lib/agent.js` — startGuidanceLoop() and analyzeOnce()
- `lib/screenshot.js` — captureScreen() using screenshot-desktop + sharp resize
- `lib/logger.js` — JSONL history at ~/.config/modelguide/history.jsonl
- `test/test.js` — 11 tests, all pass (mocks screenshots + model, patches config paths via module.exports)

**How to apply:** When extending, add new providers by subclassing BaseModel in lib/models.js and registering in PROVIDERS map.
