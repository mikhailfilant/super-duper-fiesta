'use strict';

/**
 * Minimal dependency-free logger with timestamped output, level filtering
 * and automatic redaction of known secrets so tokens never reach stdout.
 */

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

const activeLevel = LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

// Collect secret values to scrub from any logged string.
const SECRETS = [
  process.env.DISCORD_TOKEN,
  process.env.SELLAUTH_API_KEY,
  process.env.ROBLOX_COOKIE,
].filter((v) => typeof v === 'string' && v.length >= 6);

/**
 * Replace any occurrence of a known secret with a fixed mask.
 * @param {string} text
 * @returns {string}
 */
function redact(text) {
  let out = text;
  for (const secret of SECRETS) {
    if (out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  // Generic patterns that look like cookies/tokens.
  out = out.replace(/\.ROBLOSECURITY=[^;\s"]+/gi, '.ROBLOSECURITY=[REDACTED]');
  return out;
}

/**
 * Convert any argument into a safe, single-line-ish string.
 * @param {unknown} arg
 * @returns {string}
 */
function stringify(arg) {
  if (arg instanceof Error) {
    return redact(`${arg.message}\n${arg.stack || ''}`);
  }
  if (typeof arg === 'object' && arg !== null) {
    try {
      return redact(JSON.stringify(arg));
    } catch {
      return '[unserializable object]';
    }
  }
  return redact(String(arg));
}

/**
 * @param {keyof typeof LEVELS} level
 * @param {unknown[]} args
 */
function write(level, args) {
  if (LEVELS[level] > activeLevel) return;
  const timestamp = new Date().toISOString();
  const message = args.map(stringify).join(' ');
  const line = `[${timestamp}] [${level.toUpperCase()}] ${message}`;
  if (level === 'error') {
    process.stderr.write(line + '\n');
  } else {
    process.stdout.write(line + '\n');
  }
}

module.exports = {
  error: (...args) => write('error', args),
  warn: (...args) => write('warn', args),
  info: (...args) => write('info', args),
  debug: (...args) => write('debug', args),
  redact,
};
