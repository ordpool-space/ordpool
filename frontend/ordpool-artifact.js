/**
 * Two steps on the built site before it is deployed to Cloudflare Pages.
 *
 *   node ordpool-artifact.js keep-previous <new build> <previous artifact>
 *   node ordpool-artifact.js check <new build>
 */
const fs = require('fs');
const path = require('path');

/** The names of the hashed files a build made itself, one per line. */
const OWN_FILES = 'build-files.txt';

/** A script or stylesheet with its content hash in the name, at the top level or in assets/. */
const HASHED = /^(?:assets\/)?[^/]+\.[0-9a-f]{16}\.(?:js|css)$/;

function filesIn(dir, base = '') {
  return fs.readdirSync(path.join(dir, base), { withFileTypes: true }).flatMap((entry) => {
    const name = base ? `${base}/${entry.name}` : entry.name;
    if (entry.name === '.git') { return []; }
    return entry.isDirectory() ? filesIn(dir, name) : [name];
  });
}

/**
 * Copy the hashed files the previous build made itself into the new one.
 * What that artifact carried over from the build before it stays behind, so
 * exactly one generation is kept. Returns the names copied.
 */
function keepPrevious(build, previous) {
  const own = filesIn(build).filter((f) => HASHED.test(f)).sort();
  if (own.length === 0) { throw new Error(`no hashed file in ${build}`); }
  const list = path.join(previous, OWN_FILES);
  const there = filesIn(previous).filter((f) => HASHED.test(f));
  const made = fs.existsSync(list) ? new Set(fs.readFileSync(list, 'utf8').split('\n')) : null;
  const kept = there.filter((f) => (made === null || made.has(f)) && !own.includes(f)).sort();
  for (const f of kept) {
    fs.mkdirSync(path.dirname(path.join(build, f)), { recursive: true });
    fs.copyFileSync(path.join(previous, f), path.join(build, f));
  }
  fs.writeFileSync(path.join(build, OWN_FILES), own.join('\n') + '\n');
  return kept;
}

/** The rules of a _redirects file, in order. */
function readRules(text) {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const [from, to, status] = l.split(/\s+/);
    return { from, to, status: Number(status) };
  });
}

/** The first rule for a path, as Cloudflare Pages picks it: a trailing `*` takes everything after the slash. */
function ruleFor(rules, url) {
  return rules.find(({ from }) => (from.endsWith('*') ? url.startsWith(from.slice(0, -1)) : url === from));
}

/** What would make a missing file answer with a page, or a page hide a file. Empty when all is well. */
function problemsOf(build) {
  const problems = [];
  const notFound = path.join(build, '404.html');
  if (!fs.existsSync(notFound)) {
    problems.push('404.html is missing: Cloudflare Pages then answers every unknown path with the start page');
  } else if (/<script|<app-root/i.test(fs.readFileSync(notFound, 'utf8'))) {
    problems.push('404.html carries a script or the app');
  }
  const rules = readRules(fs.readFileSync(path.join(build, '_redirects'), 'utf8'));
  // Pages follows a rule also where a file exists.
  for (const file of filesIn(build)) {
    const rule = ruleFor(rules, `/${file}`);
    if (rule) { problems.push(`the rule "${rule.from}" hides the file ${file}`); }
  }
  return problems;
}

module.exports = { HASHED, OWN_FILES, keepPrevious, problemsOf, readRules, ruleFor };

if (require.main === module) {
  const [command, build, previous] = process.argv.slice(2);
  if (command === 'keep-previous' && build && previous) {
    const kept = keepPrevious(build, previous);
    console.log(`${kept.length} hashed files of the previous build kept`);
  } else if (command === 'check' && build) {
    const problems = problemsOf(build);
    problems.forEach((p) => console.error(p));
    process.exitCode = problems.length ? 1 : 0;
    if (!problems.length) { console.log('a missing file is a 404, and no rule hides a file'); }
  } else {
    console.error('usage: ordpool-artifact.js keep-previous <build> <previous> | check <build>');
    process.exitCode = 2;
  }
}
