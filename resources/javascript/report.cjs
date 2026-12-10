// Writes one JSON object per line to the file Testelligent reads while tests run.
const fs = require('node:fs');
const path = require('node:path');

const LIMIT = 40000;
const real = p => { try { return fs.realpathSync(p); } catch { return p; } };
const root = real(process.env.TESTELLIGENT_ROOT || process.cwd());

/** The path within the project, with forward slashes, as Testelligent names files. */
const relative = p => path.relative(root, real(p)).split(path.sep).join('/');
const cut = s => { const t = s === undefined || s === null ? '' : String(s); return t.length > LIMIT ? t.slice(0, LIMIT) + '\n...' : t; };
// eslint-disable-next-line no-control-regex
const plain = s => cut(s).replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

function emit(event) {
  const target = process.env.TESTELLIGENT_REPORT;
  if (!target) return;
  // ASCII only, so a reader never sees half a character; one write, so workers do not mix lines.
  const line = JSON.stringify(event).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  fs.appendFileSync(target, line + '\n');
}

/** Splits an error's text into its message and the stack frames after it. */
function parts(error) {
  const message = plain(error && (error.message ?? error.value ?? error));
  const stack = plain(error && error.stack);
  const at = stack.search(/^\s+at /m);
  return { message, stack: at < 0 ? '' : stack.slice(at).replace(/\s+$/, '') };
}

module.exports = { relative, cut, plain, emit, parts };
