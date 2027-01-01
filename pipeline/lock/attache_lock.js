#!/usr/bin/env node
/* Attaché lock: keeps the site and the pipeline state encrypted at rest (AES-256-GCM).
   usage: node pipeline/lock/attache_lock.js lock|unlock|check|lock-staged [paths...]
   Passcode: env ATTACHE_LOCK_PASSCODE, or the file named by ATTACHE_LOCK_FILE. Never printed.
   v1 envelope: key from PBKDF2-SHA256(passcode). Used for pipeline/ files always, and for site files when no gate secret is set.
   v2 envelope (site files, when the gate secret is set): key = HMAC(gate secret, PT date). The day key is not wrapped under the
   passcode, so the passcode cannot open a site page. Members get the day key from the access gate. unlock derives the day key
   from the gate secret. Legacy v2 files that still carry the passcode-wrapped day key can still be opened with the passcode.
   Blocks marked <!--attache-live-->...<!--/attache-live--> inside a page are sealed again under HMAC(gate secret, "live|" + PT date).
   Gate secret: env ATTACHE_GATE_SECRET (hex), or the file named by ATTACHE_GATE_FILE, or .attache_gate_secret beside the passcode file.
   Encryption is deterministic per (path, content, date); unlock records each file's date so an unlock/lock cycle leaves
   unchanged files byte-identical. */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');
const HERE = __dirname, ROOT = path.resolve(HERE, '..', '..');
const SALT = fs.readFileSync(path.join(HERE, 'salt.txt'), 'utf8').trim();
const ITER = 310000;
const SHELL = fs.readFileSync(path.join(HERE, 'shell.html'), 'utf8');
let GATE = {};
try { GATE = JSON.parse(fs.readFileSync(path.join(HERE, 'gate.json'), 'utf8')); } catch (e) {}
const MARK = '<meta name="attache-lock" content="1">';
const PREFIX = '{"attache":';
const PLAIN_NAMES = new Set(['.gitignore', '.nojekyll', 'requirements.txt', '.gitkeep', 'CNAME', 'LICENSE']);
// code that must stay private (carries the private source and vendor lists); encrypted like content
const PRIVATE_CODE = new Set(['pipeline/desk/site_sanitize.py', 'pipeline/desk/xnews/build_xlevels.py', 'pipeline/desk/xnews/newswire_fetch.py']);
const PRIVATE_DIRS = ['pipeline/private/', 'pipeline/desk/tests/'];
const CODE_EXT = new Set(['.py', '.sh', '.js', '.mjs', '.cjs', '.css', '.yml', '.yaml']);
const LIVE_RE = /<!--attache-live-->([\s\S]*?)<!--\/attache-live-->/g;
const LIVE_SEALED_RE = /<template data-attache-live='([^']*)'><\/template>/g;

function passcode() {
  let pw = process.env.ATTACHE_LOCK_PASSCODE || '';
  const f = process.env.ATTACHE_LOCK_FILE;
  if (!pw && f) { try { pw = fs.readFileSync(f, 'utf8'); } catch (e) {} }
  pw = pw.replace(/\r?\n$/, '');
  if (!pw) { console.error('attache_lock: passcode missing (ATTACHE_LOCK_PASSCODE or ATTACHE_LOCK_FILE)'); process.exit(2); }
  return pw;
}
let GK;
function gateSecret() {
  if (GK !== undefined) return GK;
  let h = (process.env.ATTACHE_GATE_SECRET || '').trim();
  const cands = [process.env.ATTACHE_GATE_FILE,
    path.join(path.dirname(process.env.ATTACHE_LOCK_FILE || '/workspace/desk-research-internal/.attache_passcode'), '.attache_gate_secret')];
  for (const f of cands) { if (h || !f) continue; try { h = fs.readFileSync(f, 'utf8').trim(); } catch (e) {} }
  GK = /^[0-9a-f]{64}$/i.test(h) ? Buffer.from(h, 'hex') : null;
  return GK;
}
let KEY = null, IVK = null;
function keys() {
  if (!KEY) {
    KEY = crypto.pbkdf2Sync(Buffer.from(passcode(), 'utf8'), Buffer.from(SALT, 'hex'), ITER, 32, 'sha256');
    IVK = crypto.createHmac('sha256', KEY).update('attache-iv').digest();
  }
  return [KEY, IVK];
}
const hmac = (k, m) => crypto.createHmac('sha256', k).update(m).digest();
function ptDate() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date()); }
function dayKey(kind, d) { return hmac(gateSecret(), kind === 'l' ? 'live|' + d : d); }
function gcm(k, iv, buf) { const c = crypto.createCipheriv('aes-256-gcm', k, iv); return Buffer.concat([c.update(buf), c.final(), c.getAuthTag()]); }
function ungcm(k, iv, all) {
  const d = crypto.createDecipheriv('aes-256-gcm', k, iv);
  d.setAuthTag(all.subarray(all.length - 16));
  return Buffer.concat([d.update(all.subarray(0, all.length - 16)), d.final()]);
}
function lockable(rel) {
  rel = rel.split(path.sep).join('/');
  if (rel.startsWith('.git/') || rel.startsWith('.github/') || rel.startsWith('pipeline/lock/')) return false;
  if (PRIVATE_CODE.has(rel) || PRIVATE_DIRS.some(d => rel.startsWith(d))) return !rel.endsWith('.gitkeep');
  if (rel === 'README.md' || rel === 'pipeline/requirements.txt' || rel === 'join/index.html') return false; // public landing page, stays plaintext
  if (rel === 'control-room/index.html') return false; // data-free owner shell; APIs stay gated on the Worker
  const base = path.posix.basename(rel), ext = path.posix.extname(rel).toLowerCase();
  if ((PLAIN_NAMES.has(base) && base !== 'requirements.txt') || base.endsWith('.placeholder')) return false;
  if (CODE_EXT.has(ext)) return false;
  return true;
}
const isPage = rel => rel.endsWith('.html') && !rel.startsWith('pipeline/') && !rel.startsWith('scripts/');
// site files are what members may open; pipeline state and scripts stay on the passcode key only
const isSite = rel => !rel.startsWith('pipeline/') && !rel.startsWith('scripts/');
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
  return '{"attache":1,"iv":"' + iv.toString('base64') + '","ct":"' + gcm(k, iv, buf).toString('base64') + '"}';
}
function envelope2(rel, buf, d, kind) {
  const dk = dayKey(kind, d);
  const digest = crypto.createHash('sha256').update(buf).digest();
  const iv = crypto.createHmac('sha256', hmac(dk, 'attache-iv')).update(rel + '\0').update(digest).digest().subarray(0, 12);
  return '{"attache":2,"k":"' + kind + '","d":"' + d + '","iv":"' + iv.toString('base64') + '","ct":"' + gcm(dk, iv, buf).toString('base64') + '"}';
}
function openEnvelope(txt) {
  const e = JSON.parse(txt);
  if (e.attache === 2) {
    let k = null;
    if (gateSecret() && e.d) k = dayKey(e.k || 'p', e.d);
    else if (e.wi && e.w) {
      const [kp] = keys();
      k = ungcm(kp, Buffer.from(e.wi, 'base64'), Buffer.from(e.w, 'base64'));
    } else {
      throw new Error('gate secret missing');
    }
    return ungcm(k, Buffer.from(e.iv, 'base64'), Buffer.from(e.ct, 'base64'));
  }
  const [kp] = keys();
  return ungcm(kp, Buffer.from(e.iv, 'base64'), Buffer.from(e.ct, 'base64'));
}
const envDate = txt => { const m = txt.match(/^\{"attache":2,"k":"\w","d":"(\d{4}-\d\d-\d\d)"/); return m ? m[1] : null; };
function lockBuf(rel, buf, d) {
  if (isSite(rel) && !gateSecret()) throw new Error('gate secret missing; refusing to lock a site file with the passcode');
  if (!isSite(rel)) {
    const env = envelope(rel, buf);
    return Buffer.from(env);
  }
  d = d || ptDate();
  if (!isPage(rel)) return Buffer.from(envelope2(rel, buf, d, 'p'));
  let n = 0;
  const html = buf.toString('utf8').replace(LIVE_RE, (_, inner) => "<template data-attache-live='" + envelope2(rel + '#live' + (n++), Buffer.from(inner, 'utf8'), d, 'l') + "'></template>");
  const env = envelope2(rel, Buffer.from(html, 'utf8'), d, 'p');
  const gw = String(GATE.worker || '').replace(/[^\w:/.\-]/g, ''), lu = String(GATE.live_url || '').replace(/[^\w:/.\-?=&%]/g, '');
  return Buffer.from(SHELL.replace('{{SALT}}', SALT).replace('{{ITER}}', String(ITER)).replace('{{GATE}}', gw).replace('{{LIVEURL}}', lu).replace('{{PAYLOAD}}', () => env));
}
function unlockBuf(buf) {
  const t = buf.toString('utf8');
  if (t.startsWith(PREFIX)) return { out: openEnvelope(t), d: envDate(t) };
  const m = t.match(/<script id="al-p" type="application\/json">([^<]*)<\/script>/);
  if (!m) throw new Error('no payload');
  let out = openEnvelope(m[1]);
  const d = envDate(m[1]);
  if (d) out = Buffer.from(out.toString('utf8').replace(LIVE_SEALED_RE, (_, env) => '<!--attache-live-->' + openEnvelope(env).toString('utf8') + '<!--/attache-live-->'), 'utf8');
  return { out, d };
}
// dates of v2 files seen at unlock, keyed by path and content hash (lives in the git dir, never committed)
function cacheFile() { try { return path.resolve(ROOT, cp.execFileSync('git', ['rev-parse', '--git-dir'], { cwd: ROOT }).toString().trim(), 'attache-lock-dates.json'); } catch (e) { return null; } }
function loadCache() { const f = cacheFile(); try { return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}; } catch (e) { return {}; } }
function saveCache(c) { const f = cacheFile(); if (f) fs.writeFileSync(f, JSON.stringify(c)); }
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
function dateFor(cache, rel, buf) { const c = cache[rel]; return c && c.h === sha(buf) ? c.d : null; }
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
    const todo = [], cache = loadCache();
    for (const rel of st) {
      const p = path.join(ROOT, rel);
      if (!lockable(rel) || !fs.existsSync(p)) continue;
      const buf = fs.readFileSync(p);
      if (isLocked(buf)) continue;
      fs.writeFileSync(p, lockBuf(rel, buf, dateFor(cache, rel, buf))); todo.push(rel);
    }
    if (todo.length) cp.execFileSync('git', ['add', '--', ...todo], { cwd: ROOT });
    console.log('attache_lock: locked ' + todo.length + ' staged file(s)');
    return;
  }
  if (!['lock', 'unlock', 'check'].includes(cmd)) { console.error('usage: attache_lock.js lock|unlock|check|lock-staged [paths...]'); process.exit(2); }
  const cache = cmd === 'check' ? null : loadCache();
  for (const rel of files(args)) {
    const p = path.join(ROOT, rel);
    if (!lockable(rel) || !fs.existsSync(p) || !fs.statSync(p).isFile()) continue;
    const buf = fs.readFileSync(p), locked = isLocked(buf);
    if (cmd === 'lock' && !locked) { fs.writeFileSync(p, lockBuf(rel, buf, dateFor(cache, rel, buf))); n++; }
    else if (cmd === 'unlock' && locked) {
      try { const r = unlockBuf(buf); fs.writeFileSync(p, r.out); if (r.d) cache[rel] = { h: sha(r.out), d: r.d }; n++; } catch (e) { bad.push(rel + ' (' + e.message + ')'); }
    } else if (cmd === 'check' && !locked) bad.push(rel);
  }
  if (cmd === 'unlock') saveCache(cache);
  if (cmd === 'check') {
    if (bad.length) { console.error('attache_lock: ' + bad.length + ' readable file(s):\n  ' + bad.slice(0, 40).join('\n  ')); process.exit(1); }
    console.log('attache_lock: check ok'); return;
  }
  if (bad.length) { console.error('attache_lock: could not open ' + bad.length + ' file(s):\n  ' + bad.slice(0, 20).join('\n  ')); process.exit(1); }
  console.log('attache_lock: ' + cmd + 'ed ' + n + ' file(s)');
}
main();
