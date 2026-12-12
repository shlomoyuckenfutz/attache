#!/usr/bin/env node
/* Attaché lock: keeps the site and the pipeline state encrypted at rest (AES-256-GCM, key from PBKDF2-SHA256).
   usage: node pipeline/lock/attache_lock.js lock|unlock|check|lock-staged [paths...]
   Passcode: env ATTACHE_LOCK_PASSCODE, or the file named by ATTACHE_LOCK_FILE. Never printed.
   Encryption is deterministic per (path, content), so an unlock/lock cycle leaves unchanged files byte-identical. */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');
const HERE = __dirname, ROOT = path.resolve(HERE, '..', '..');
const SALT = fs.readFileSync(path.join(HERE, 'salt.txt'), 'utf8').trim();
const ITER = 310000;
const SHELL = fs.readFileSync(path.join(HERE, 'shell.html'), 'utf8');
const MARK = '<meta name="attache-lock" content="1">';
const PREFIX = '{"attache":1,';
const PLAIN_NAMES = new Set(['.gitignore', '.nojekyll', 'requirements.txt', '.gitkeep', 'CNAME', 'LICENSE']);
// code that must stay private (carries the private source and vendor lists); encrypted like content
const PRIVATE_CODE = new Set(['pipeline/desk/site_sanitize.py', 'pipeline/desk/xnews/build_xlevels.py', 'pipeline/desk/xnews/newswire_fetch.py']);
const PRIVATE_DIRS = ['pipeline/private/', 'pipeline/desk/tests/'];
const CODE_EXT = new Set(['.py', '.sh', '.js', '.mjs', '.cjs', '.css', '.yml', '.yaml']);

function passcode() {
  let pw = process.env.ATTACHE_LOCK_PASSCODE || '';
  const f = process.env.ATTACHE_LOCK_FILE;
  if (!pw && f) { try { pw = fs.readFileSync(f, 'utf8'); } catch (e) {} }
  pw = pw.replace(/\r?\n$/, '');
  if (!pw) { console.error('attache_lock: passcode missing (ATTACHE_LOCK_PASSCODE or ATTACHE_LOCK_FILE)'); process.exit(2); }
  return pw;
}
let KEY = null, IVK = null;
function keys() {
  if (!KEY) {
    KEY = crypto.pbkdf2Sync(Buffer.from(passcode(), 'utf8'), Buffer.from(SALT, 'hex'), ITER, 32, 'sha256');
    IVK = crypto.createHmac('sha256', KEY).update('attache-iv').digest();
  }
  return [KEY, IVK];
}
function lockable(rel) {
  rel = rel.split(path.sep).join('/');
  if (rel.startsWith('.git/') || rel.startsWith('.github/') || rel.startsWith('pipeline/lock/')) return false;
  if (PRIVATE_CODE.has(rel) || PRIVATE_DIRS.some(d => rel.startsWith(d))) return !rel.endsWith('.gitkeep');
  if (rel === 'README.md' || rel === 'pipeline/requirements.txt') return false;
  const base = path.posix.basename(rel), ext = path.posix.extname(rel).toLowerCase();
  if ((PLAIN_NAMES.has(base) && base !== 'requirements.txt') || base.endsWith('.placeholder')) return false;
  if (CODE_EXT.has(ext)) return false;
  return true;
}
const isPage = rel => rel.endsWith('.html') && !rel.startsWith('pipeline/') && !rel.startsWith('scripts/');
function isLocked(buf) {
  const head = buf.subarray(0, 64).toString('latin1');
  if (head.startsWith(PREFIX)) return true;
  if (head.startsWith('<!doctype html><!--attache-lock-->')) return true;
  return false;
}
function envelope(rel, buf) {
  const [k, ivk] = keys();
  const digest = crypto.createHash('sha256').update(buf).digest();
  const iv = crypto.createHmac('sha256', ivk).update(rel + '\0').update(digest).digest().subarray(0, 12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(buf), c.final(), c.getAuthTag()]);
  return '{"attache":1,"iv":"' + iv.toString('base64') + '","ct":"' + ct.toString('base64') + '"}';
}
function openEnvelope(txt) {
  const e = JSON.parse(txt), [k] = keys();
  const iv = Buffer.from(e.iv, 'base64'), all = Buffer.from(e.ct, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', k, iv);
  d.setAuthTag(all.subarray(all.length - 16));
  return Buffer.concat([d.update(all.subarray(0, all.length - 16)), d.final()]);
}
function lockBuf(rel, buf) {
  const env = envelope(rel, buf);
  if (!isPage(rel)) return Buffer.from(env);
  return Buffer.from(SHELL.replace('{{SALT}}', SALT).replace('{{ITER}}', String(ITER)).replace('{{PAYLOAD}}', env));
}
function unlockBuf(buf) {
  const t = buf.toString('utf8');
  if (t.startsWith(PREFIX)) return openEnvelope(t);
  const m = t.match(/<script id="al-p" type="application\/json">([^<]*)<\/script>/);
  if (!m) throw new Error('no payload');
  return openEnvelope(m[1]);
}
function files(args) {
  if (args.length) return args.map(a => path.relative(ROOT, path.resolve(a)).split(path.sep).join('/'));
  const out = cp.execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, maxBuffer: 1 << 28 });
  return [...new Set(out.toString('utf8').split('\0').filter(Boolean))];
}
function main() {
  const [cmd, ...args] = process.argv.slice(2);
  let n = 0, bad = [];
  if (cmd === 'lock-staged') {
    const st = cp.execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], { cwd: ROOT }).toString().split('\0').filter(Boolean);
    const todo = [];
    for (const rel of st) {
      const p = path.join(ROOT, rel);
      if (!lockable(rel) || !fs.existsSync(p)) continue;
      const buf = fs.readFileSync(p);
      if (isLocked(buf)) continue;
      fs.writeFileSync(p, lockBuf(rel, buf)); todo.push(rel);
    }
    if (todo.length) cp.execFileSync('git', ['add', '--', ...todo], { cwd: ROOT });
    console.log('attache_lock: locked ' + todo.length + ' staged file(s)');
    return;
  }
  if (!['lock', 'unlock', 'check'].includes(cmd)) { console.error('usage: attache_lock.js lock|unlock|check|lock-staged [paths...]'); process.exit(2); }
  for (const rel of files(args)) {
    const p = path.join(ROOT, rel);
    if (!lockable(rel) || !fs.existsSync(p) || !fs.statSync(p).isFile()) continue;
    const buf = fs.readFileSync(p), locked = isLocked(buf);
    if (cmd === 'lock' && !locked) { fs.writeFileSync(p, lockBuf(rel, buf)); n++; }
    else if (cmd === 'unlock' && locked) {
      try { fs.writeFileSync(p, unlockBuf(buf)); n++; } catch (e) { bad.push(rel + ' (' + e.message + ')'); }
    } else if (cmd === 'check' && !locked) bad.push(rel);
  }
  if (cmd === 'check') {
    if (bad.length) { console.error('attache_lock: ' + bad.length + ' readable file(s):\n  ' + bad.slice(0, 40).join('\n  ')); process.exit(1); }
    console.log('attache_lock: check ok'); return;
  }
  if (bad.length) { console.error('attache_lock: could not open ' + bad.length + ' file(s):\n  ' + bad.slice(0, 20).join('\n  ')); process.exit(1); }
  console.log('attache_lock: ' + cmd + 'ed ' + n + ' file(s)');
}
main();
