/**
 * WhatsApp integration for ModelGuide.
 * Uses whatsapp-web.js to connect to your WhatsApp account via QR scan.
 * Listens for incoming messages and runs ModelGuide commands.
 *
 * Supported commands (send from any chat to yourself or use a trusted number):
 *   projects               — list saved projects
 *   project                — show active project
 *   go <name>              — switch active project
 *   open <path>            — add a new project
 *   ask <prompt>           — run Claude Code in active project
 *   help                   — show available commands
 */

const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const path   = require('path');
const config = require('./config');
const { runPrompt } = require('./claudecode');

// ── Command router ────────────────────────────────────────────────────────────

/**
 * Parse and execute a ModelGuide command from a WhatsApp message.
 * @param {string} text - Raw message text
 * @returns {Promise<string>} - Reply to send back
 */
async function handleCommand(text) {
  const trimmed = text.trim();
  const [cmd, ...rest] = trimmed.split(/\s+/);
  const args = rest.join(' ');

  switch (cmd.toLowerCase()) {

    case 'help':
      return [
        '🤖 *ModelGuide Commands*',
        '',
        '`projects` — list all saved projects',
        '`project` — show active project',
        '`go <name>` — switch project',
        '`open <path>` — add a new project',
        '`ask <your prompt>` — run Claude Code',
        '`help` — show this message',
      ].join('\n');

    case 'projects': {
      const list = config.listProjects();
      if (list.length === 0) return '📂 No projects saved yet.\nUse: `open <path>`';
      const lines = list.map(p =>
        `${p.active ? '● ' : '○ '}*${p.name}*\n  ${p.path}`
      );
      return '📂 *Saved Projects*\n\n' + lines.join('\n\n');
    }

    case 'project': {
      const p    = config.getProject();
      const name = config.getProjectName();
      if (!p) return '❌ No active project. Use: `open <path>`';
      return `📂 *Active project:* ${name}\n${p}`;
    }

    case 'go': {
      if (!args) return '❌ Usage: `go <project-name>`';

      // Try exact match, then prefix match
      let projectPath = config.goToProject(args);
      if (!projectPath) {
        const all = config.listProjects();
        const match = all.find(p => p.name.toLowerCase().startsWith(args.toLowerCase()));
        if (match) projectPath = config.goToProject(match.name);
      }

      if (!projectPath) return `❌ Project "${args}" not found.\nUse \`projects\` to see the list.`;
      return `✅ Switched to *${config.getProjectName()}*\n${projectPath}`;
    }

    case 'open': {
      if (!args) return '❌ Usage: `open <absolute-path>`';
      const fs = require('fs');
      const resolvedPath = path.resolve(args);
      if (!fs.existsSync(resolvedPath)) return `❌ Path not found:\n${resolvedPath}`;
      const name = config.saveProject(resolvedPath);
      return `✅ Project *${name}* saved and set as active.`;
    }

    case 'ask': {
      if (!args) return '❌ Usage: `ask <your prompt>`';

      const projectPath = config.getProject();
      if (!projectPath) return '❌ No active project.\nUse `go <name>` or `open <path>` first.';

      const projectName = config.getProjectName();
      let output = '';

      try {
        output = await runPrompt(args, projectPath, {
          skipPermissions: true,
          onData: (chunk) => { output += chunk; },
        });
      } catch (err) {
        return `❌ Claude Code error:\n${err.message}`;
      }

      // Trim to WhatsApp message limit (~4000 chars)
      const reply = output.trim().slice(0, 3800);
      return `🤖 *Claude Code* (${projectName})\n\n${reply}${output.length > 3800 ? '\n\n_…truncated_' : ''}`;
    }

    default:
      return `❓ Unknown command: \`${cmd}\`\nSend \`help\` to see all commands.`;
  }
}

// ── Client setup ──────────────────────────────────────────────────────────────

/**
 * Start the WhatsApp listener.
 * @param {object} options
 * @param {string[]} [options.trustedNumbers] - Only respond to these numbers (e.g. ['911234567890']). Empty = respond to all.
 * @param {function} [options.onReady]        - Called when connected
 * @param {function} [options.onQR]           - Called with QR string (already printed to terminal by default)
 * @param {function} [options.onMessage]      - Called with { from, text, reply } on every command
 */
function startWhatsApp({ trustedNumbers = [], onReady, onQR, onMessage } = {}) {
  // Clean up any stale lock files left by a crashed previous session
  const sessionDir = path.join(config.CONFIG_DIR, 'whatsapp-session', 'session');
  const lockFile   = path.join(sessionDir, 'SingletonLock');
  const fs = require('fs');
  if (fs.existsSync(lockFile)) {
    try { fs.unlinkSync(lockFile); } catch { /* ignore */ }
  }

  const client = new Client({
    authStrategy: new LocalAuth({ dataPath: path.join(config.CONFIG_DIR, 'whatsapp-session') }),
    puppeteer: { headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] },
  });

  client.on('qr', (qr) => {
    qrcode.generate(qr, { small: true });
    if (onQR) onQR(qr);
  });

  client.on('ready', () => {
    if (onReady) onReady();
  });

  // processMsg handles both incoming and self-sent messages
  async function processMsg(msg) {
    // Ignore group messages and status updates
    if (msg.isGroupMsg || msg.from === 'status@broadcast') return;

    const text = msg.body.trim();
    if (!text) return;

    // If YOU sent the message from your phone (fromMe), handle it directly
    if (msg.fromMe) {
      try {
        const reply = await handleCommand(text);
        const chat = await msg.getChat();
        await chat.sendMessage(reply);
        if (onMessage) onMessage({ from: 'you', text, reply });
      } catch (err) {
        const chat = await msg.getChat();
        await chat.sendMessage(`❌ Error: ${err.message}`);
      }
      return;
    }

    // Incoming message — apply trust filter
    if (trustedNumbers.length > 0) {
      const senderNumber = msg.from.replace('@c.us', '');
      if (!trustedNumbers.includes(senderNumber)) return;
    }

    try {
      const reply = await handleCommand(text);
      await msg.reply(reply);
      if (onMessage) onMessage({ from: msg.from, text, reply });
    } catch (err) {
      await msg.reply(`❌ Error: ${err.message}`);
    }
  }

  // `message` = incoming, `message_create` = all messages including ones you send
  client.on('message', processMsg);
  client.on('message_create', async (msg) => {
    // Only handle your own sent messages here (incoming handled by `message` above)
    if (msg.fromMe) await processMsg(msg);
  });

  client.initialize();
  return client;
}

module.exports = { startWhatsApp, handleCommand };
