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
const { runPrompt }  = require('./claudecode');
const { transcribe } = require('./transcribe');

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
        '*Projects*',
        '`projects` — list saved projects',
        '`project` — show active project',
        '`go <name>` — switch project',
        '`open <path>` — add a new project',
        '',
        '*Files*',
        '`ls` — list home directory folders',
        '`ls <path>` — list folders at path',
        '`find <name>` — search folders on your Mac',
        '',
        '*Claude Code*',
        '`ask <prompt>` — run Claude Code',
        '',
        '*Voice*',
        '🎙️ Send a voice note — auto-transcribed & executed',
        '',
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
      const name = config.getProjectName() || (p ? require('path').basename(p) : null);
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

    case 'ls': {
      const fs       = require('fs');
      const os       = require('os');
      const dirPath  = path.resolve(args || os.homedir());

      if (!fs.existsSync(dirPath)) return `❌ Path not found:\n${dirPath}`;

      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      const folders = entries.filter(e => e.isDirectory() && !e.name.startsWith('.'));
      const files   = entries.filter(e => e.isFile()      && !e.name.startsWith('.'));

      const lines = [
        `📂 *${dirPath}*`,
        '',
        ...folders.map(f => `  📁 ${f.name}`),
        ...files.map(f =>   `  📄 ${f.name}`),
      ];

      if (folders.length === 0 && files.length === 0) lines.push('  (empty)');
      return lines.join('\n');
    }

    case 'find': {
      if (!args) return '❌ Usage: `find <folder-name>`';
      const { execSync } = require('child_process');
      const os = require('os');

      try {
        // Search common locations — fast and bounded
        const raw = execSync(
          `find "${os.homedir()}" -maxdepth 5 -type d -iname "*${args}*" 2>/dev/null | head -20`,
          { timeout: 10_000 }
        ).toString().trim();

        if (!raw) return `🔍 No folders found matching "${args}"`;

        const results = raw.split('\n').map(p => `  📁 ${p}`);
        return `🔍 *Found ${results.length} folder(s) matching "${args}"*\n\n${results.join('\n')}\n\nUse \`open <path>\` to set one as active.`;
      } catch {
        return `❌ Search failed or timed out.`;
      }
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
  // Clean up all stale lock/socket files left by a crashed previous session
  const fs = require('fs');
  const sessionDir = path.join(config.CONFIG_DIR, 'whatsapp-session', 'session');
  ['SingletonLock', 'SingletonSocket', 'SingletonCookie'].forEach(f => {
    const fp = path.join(sessionDir, f);
    try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch { /* ignore */ }
  });

  const client = new Client({
    authStrategy: new LocalAuth({ dataPath: path.join(config.CONFIG_DIR, 'whatsapp-session') }),
    puppeteer: {
      headless:           true,
      executablePath:     '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    },
  });

  client.on('qr', (qr) => {
    qrcode.generate(qr, { small: true });
    if (onQR) onQR(qr);
  });

  let myNumber = null;

  client.on('ready', () => {
    myNumber = client.info.wid._serialized; // e.g. "917376623107@c.us"
    if (onReady) onReady();
  });

  // Track message IDs we've already handled to prevent double-processing
  const handled = new Set();

  async function processMsg(msg) {
    // Ignore group messages, status updates, and already-handled messages
    if (msg.isGroupMsg || msg.from === 'status@broadcast') return;
    if (handled.has(msg.id._serialized)) return;
    handled.add(msg.id._serialized);
    if (handled.size > 200) handled.clear();

    // ── Voice message handling ─────────────────────────────────────────────
    const isVoice = msg.type === 'ptt' || msg.type === 'audio';
    const isSelfChat = myNumber && msg.to === myNumber;
    if (isVoice && (msg.fromMe ? isSelfChat : true)) {
      try {
        const media      = await msg.downloadMedia();
        const audioBuffer = Buffer.from(media.data, 'base64');
        const transcribed = await transcribe(audioBuffer);

        // Echo what was heard, then process as a text command
        const chat = await msg.getChat();
        await chat.sendMessage(`🎙️ _Heard: "${transcribed}"_`);

        const reply = await handleCommand(transcribed);
        await chat.sendMessage(reply);
        if (onMessage) onMessage({ from: msg.from, text: `[voice] ${transcribed}`, reply });
      } catch (err) {
        const chat = await msg.getChat();
        await chat.sendMessage(`❌ Voice error: ${err.message}`);
      }
      return;
    }

    const text = msg.body.trim();
    if (!text) return;

    // Ignore messages that look like our own replies (start with emoji responses)
    const isOurReply = text.startsWith('🤖') || text.startsWith('✅') ||
                       text.startsWith('❌') || text.startsWith('❓') ||
                       text.startsWith('📂') || text.startsWith('🎙️') ||
                       text.startsWith('🔍');
    if (isOurReply) return;

    if (msg.fromMe) {
      // Only handle commands when messaging yourself (self-chat)
      const isSelfChat = myNumber && msg.to === myNumber;
      if (!isSelfChat) return;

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

    // Incoming from someone else — apply trust filter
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

  client.on('message', processMsg);
  client.on('message_create', async (msg) => {
    if (msg.fromMe) await processMsg(msg);
  });

  client.initialize();
  return client;
}

module.exports = { startWhatsApp, handleCommand };
