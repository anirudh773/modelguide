/**
 * Screenshot capture abstraction.
 * Uses screenshot-desktop for cross-platform capture (macOS, Windows, Linux)
 * and sharp to resize/encode images for API submission.
 */

const path = require('path');
const os = require('os');
const fs = require('fs');

// Lazy-require so the tool still loads even if native deps aren't installed
let screenshotDesktop;
let sharp;

function loadDeps() {
  if (!screenshotDesktop) {
    try {
      screenshotDesktop = require('screenshot-desktop');
    } catch {
      throw new Error(
        'screenshot-desktop is not installed. Run: npm install screenshot-desktop'
      );
    }
  }
  if (!sharp) {
    try {
      sharp = require('sharp');
    } catch {
      throw new Error('sharp is not installed. Run: npm install sharp');
    }
  }
}

/**
 * Capture the current screen and return a Buffer containing a JPEG image.
 * The image is resized to max 1280×960 to keep token counts reasonable.
 *
 * @param {object} options
 * @param {number} options.timeoutMs   - Max ms to wait for capture (default 10 000)
 * @param {number} options.maxWidth    - Resize to this width at most (default 1280)
 * @param {number} options.quality     - JPEG quality 1-100 (default 80)
 * @returns {Promise<Buffer>}          - JPEG image buffer
 */
async function captureScreen({ timeoutMs = 10_000, maxWidth = 1280, quality = 80 } = {}) {
  loadDeps();

  // Wrap capture in a timeout so a hanging screenshot never blocks the loop
  const capturePromise = screenshotDesktop({ format: 'png' });
  const timeoutPromise = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Screenshot capture timed out')), timeoutMs)
  );

  const rawBuffer = await Promise.race([capturePromise, timeoutPromise]);

  // Resize and convert to JPEG for smaller payloads
  const jpegBuffer = await sharp(rawBuffer)
    .resize({ width: maxWidth, withoutEnlargement: true })
    .jpeg({ quality })
    .toBuffer();

  return jpegBuffer;
}

/**
 * Capture and save a screenshot to a temp file; return the file path.
 * Useful for debugging or when you need a file path instead of a buffer.
 *
 * @param {string} [dir] - Directory to write to (defaults to OS temp dir)
 * @returns {Promise<string>} - Absolute path to saved JPEG
 */
async function captureToFile(dir = os.tmpdir()) {
  const buf = await captureScreen();
  const filename = `modelguide-${Date.now()}.jpg`;
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, buf);
  return filePath;
}

/**
 * Convert a screenshot buffer to a base64 string (for APIs that expect base64).
 * @param {Buffer} buf
 * @returns {string}
 */
function bufferToBase64(buf) {
  return buf.toString('base64');
}

module.exports = { captureScreen, captureToFile, bufferToBase64 };
