'use strict';

/*
 * Repository wide hygiene includes documentation, markup, styles, source,
 * tests, support files, and media metadata. Prohibited terms and typography
 * probes are decoded from code points so the scanner can scan itself.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const {
  vocabularyTerms, vocabularyPattern, containsPrivateText,
  dashCharacters, dashEntities, dashPattern, dashEntityPattern, listRepositoryFiles,
  mediaToolAvailability
} = require('./support/repository-hygiene.js');

const ROOT = path.join(__dirname, '..');
const FILES = listRepositoryFiles(ROOT);
const MEDIA_FILES = FILES.filter((file) => /\.(mp4|mov|m4v|webm|mkv|mp3|aac|m4a|wav|ogg|flac)$/i.test(file));
const BINARY_PATTERN = /\.(mp4|mov|m4v|webm|mkv|mp3|aac|m4a|wav|ogg|flac|png|jpe?g|webp|gif|ico|pdf|docx|xlsx|pptx|woff2?|ttf|otf)$/i;
const TEXT_FILES = FILES.filter((file) => !BINARY_PATTERN.test(file));
const TEST_FILES = TEXT_FILES.filter((file) => /\.test\.js$/.test(file));
const MEDIA_TOOLS = mediaToolAvailability();
function probeMediaFile(file) {
  if (!MEDIA_TOOLS.ffprobe) return { file, probe: null, tags: [], probeError: null };
  try {
    const probe = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration:format_tags:stream_tags:chapter_tags',
      '-of', 'json', path.join(ROOT, file)
    ], { encoding: 'utf8', timeout: 10000 }));
    const tags = [probe.format?.tags || {}]
      .concat((probe.streams || []).map((stream) => stream.tags || {}))
      .concat((probe.chapters || []).map((chapter) => chapter.tags || {}));
    return { file, probe, tags, probeError: null };
  } catch (error) {
    return { file, probe: null, tags: [], probeError: error };
  }
}
const MEDIA = MEDIA_FILES.map(probeMediaFile);
const ENTRIES = TEXT_FILES.map((file) => ({
  file, text: fs.readFileSync(path.join(ROOT, file), 'utf8')
})).concat(MEDIA.map((media) => ({
  file: media.file + ' metadata',
  text: media.probe ? JSON.stringify(media.tags) : 'media metadata not decoded in this environment'
})));

function assertCleanVocabulary(text, label) {
  assert.equal(vocabularyPattern.test(text), false, label + ' contains prohibited vocabulary');
  assert.equal(containsPrivateText(text), false, label + ' contains private identity text');
}

function assertCleanCopy(text, label) {
  assert.equal(dashPattern.test(text), false, label + ' has a prohibited dash');
  assert.equal(dashEntityPattern.test(text), false, label + ' has a prohibited dash entity');
  assertCleanVocabulary(text, label);
}

test('hygiene: the scan recursively covers all source, test, documentation, and support files', () => {
  assert.equal(ENTRIES.length, TEXT_FILES.length + MEDIA_FILES.length);
  assert.ok(TEST_FILES.length >= 11);
  for (const file of TEST_FILES.concat(['tests/support/fake-dom.js', 'tests/support/repository-hygiene.js'])) {
    assert.ok(ENTRIES.some((entry) => entry.file === file), file + ' must be scanned');
  }
  for (const entry of ENTRIES) assert.ok(entry.text.length > 0, entry.file + ' must not be empty');
});

test('hygiene: zero prohibited dashes or dash entities in source, tests, docs, and metadata', () => {
  for (const entry of ENTRIES) {
    assert.equal(dashPattern.test(entry.text), false, entry.file + ' has a prohibited dash');
    assert.equal(dashEntityPattern.test(entry.text), false, entry.file + ' has a prohibited dash entity');
  }
});

test('hygiene: zero small caps and zero uppercase transforms in shipped styles', () => {
  for (const entry of ENTRIES) {
    assert.equal(/font-variant:\s*small-caps|text-transform:\s*uppercase/i.test(entry.text), false,
      entry.file + ' uses small caps or an uppercase transform');
  }
});

test('hygiene: zero prohibited vocabulary in source, tests, docs, and metadata', () => {
  for (const entry of ENTRIES) {
    assert.equal(vocabularyPattern.test(entry.text), false, entry.file + ' contains prohibited vocabulary');
  }
});

test('hygiene: no private names, emails, or credential shaped strings in any scanned content', () => {
  for (const entry of ENTRIES) {
    assert.equal(containsPrivateText(entry.text), false, entry.file + ' contains private identity text');
    assert.equal(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(entry.text), false,
      entry.file + ' contains an email shaped string');
    assert.equal(/api[_-]?key\s*[:=]\s*['"][A-Za-z0-9]{12,}/i.test(entry.text), false,
      entry.file + ' contains a credential shaped string');
  }
});

test('hygiene: code point probes prove each prohibited term and typography scanner can fail', () => {
  for (const term of vocabularyTerms) {
    assert.equal(vocabularyPattern.test('Before ' + term + ' after'), true);
    assert.equal(vocabularyPattern.test(term.toUpperCase()), true);
  }
  for (const dash of dashCharacters) assert.equal(dashPattern.test('Before' + dash + 'after'), true);
  for (const entity of dashEntities) assert.equal(dashEntityPattern.test(entity), true);
  assert.doesNotThrow(() => assertCleanCopy('A deterministic weather forecast.', 'clean probe'));
});


test('hygiene: generic privacy probes use synthetic contact details and labeled personal fields', () => {
  for (const value of [
    ['fixture.user', 'example.invalid'].join('@'),
    [42, 'Example', 'Road'].join(' '),
    [42, 'EXAMPLE', 'ROAD'].join(' '),
    ['Patient', 'name'].join(' ') + ': Sample Person',
    '/' + ['Users', 'fixture-account', 'notes.txt'].join('/')
  ]) {
    assert.equal(containsPrivateText(value), true);
    assert.throws(() => assertCleanCopy(value, 'synthetic probe'));
  }
  for (const text of [
    'Ordinary patient instructions.',
    'One adult assigned to call 911 and read the exact street address.',
    'Oct 10 4 PM - Oct 11 4 PM CT',
    '390 px very long place, no sideways scroll at 390 px'
  ]) {
    assert.equal(containsPrivateText(text), false);
  }
});

test('hygiene: encoded contacts and optional external synthetic-name denylists are detected', () => {
  const email = ['fixture.user', 'example.invalid'].join('@');
  const name = 'Example Fixture Person';
  for (const value of [email, name]) {
    const terms = value === name ? [name] : [];
    const codes = Array.from(value, (character) => character.codePointAt(0));
    for (const encoded of [
      value,
      '[' + codes.join(',') + ']',
      '[' + codes.map((code) => '0x' + code.toString(16)).join(',') + ']',
      'String.fromCharCode(' + codes.join(',') + ')',
      Buffer.from(value).toString('hex'),
      Buffer.from(value).toString('base64'),
      codes.map((code) => '\\u' + code.toString(16).padStart(4, '0')).join(''),
      codes.map((code) => '%' + code.toString(16).padStart(2, '0')).join(''),
      codes.map((code) => '&#' + code + ';').join('')
    ]) {
      assert.equal(containsPrivateText(encoded, terms), true);
    }
  }
  assert.equal(containsPrivateText(name), false, 'no synthetic name is hardcoded into the scanner');
});

test('hygiene: every media file has scanned container, stream, and chapter metadata without custom author tags', (t) => {
  if (!MEDIA_TOOLS.ffprobe) {
    t.skip('ffprobe is not installed');
    return;
  }
  assert.ok(MEDIA.some((media) => media.file === 'video/demo.mp4'));
  const standardTags = new Set(['major_brand', 'minor_version', 'compatible_brands', 'encoder', 'language', 'handler_name', 'vendor_id']);
  for (const media of MEDIA) {
    assert.equal(media.probeError, null, media.file + ' could not be probed');
    assert.ok(media.probe.format);
    assert.ok(Array.isArray(media.probe.streams));
    for (const tags of media.tags) {
      assertCleanCopy(JSON.stringify(tags), media.file + ' metadata');
      for (const key of Object.keys(tags)) assert.ok(standardTags.has(key), media.file + ' retains custom metadata');
    }
  }
});

test('hygiene: missing media tools never block hygiene module loading', () => {
  const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), 'stemergent-empty-path-'));
  try {
    const script = [
      "const h=require('./tests/support/repository-hygiene.js');",
      "const a=h.mediaToolAvailability();",
      "if (a.ffprobe || a.ffmpeg || a.tesseract) throw new Error('unexpected media tool');",
      "if (!h.listRepositoryFiles(process.cwd()).includes('tests/hygiene.test.js')) throw new Error('scan incomplete');",
      "console.log('media tool fallback ok');"
    ].join(' ');
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: ROOT,
      env: Object.assign({}, process.env, { PATH: emptyPath }),
      encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /media tool fallback ok/);
  } finally {
    fs.rmSync(emptyPath, { recursive: true, force: true });
  }
});

test('hygiene: rendered demo sample and end frames contain no private identity or prohibited vocabulary', (t) => {
  const media = MEDIA.find((item) => item.file === 'video/demo.mp4');
  if (!(MEDIA_TOOLS.ffprobe && MEDIA_TOOLS.ffmpeg && MEDIA_TOOLS.tesseract)) {
    t.skip('FFmpeg, ffprobe, and Tesseract are required for rendered media inspection');
    return;
  }
  assert.equal(media.probeError, null, media.file + ' could not be probed');
  const duration = Number(media.probe.format.duration);
  assert.ok(Number.isFinite(duration) && duration > 60);
  for (const seconds of [0, 30, 60, Math.max(0, duration - 0.04)]) {
    const png = execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-threads', '2', '-ss', String(seconds),
      '-i', path.join(ROOT, media.file), '-frames:v', '1', '-vf', 'scale=1600:-1',
      '-threads', '2', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'
    ]);
    assert.ok(png.length > 0);
    const recognized = execFileSync('tesseract', ['stdin', 'stdout', '--psm', '11'], {
      input: png, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, { OMP_THREAD_LIMIT: '1' })
    });
    /* Table borders can be recognized as punctuation; this guard checks text. */
    assertCleanVocabulary(recognized, media.file + ' frame at ' + seconds);
  }
});

test('hygiene: the Devpost writeup has all six required sections', () => {
  const text = fs.readFileSync(path.join(ROOT, 'DEVPOST_UPGRADE.md'), 'utf8');
  for (const heading of [
    '## Inspiration', '## What it does', '## How we built it',
    '## Challenges', '## Verification', "## What's next"
  ]) assert.ok(text.includes(heading), 'DEVPOST_UPGRADE.md must contain ' + heading);
  assert.equal(dashPattern.test(text), false);
});

test('hygiene: README, Devpost writeup, and NOTES report the exact declared test totals', () => {
  const counts = TEST_FILES.map((file) => {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    return { file, count: [...source.matchAll(/^test\s*\(/gm)].length };
  });
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  const jsFileCount = FILES.filter((file) => file.endsWith('.js')).length;
  for (const file of ['README.md', 'DEVPOST_UPGRADE.md', 'NOTES.md']) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(text, new RegExp(total + ' tests, ' + total + ' pass, 0 fail'), file + ' must report the reproduced total');
    assert.match(text, /13 of 13/, file + ' must report forecast diagnostics');
    assert.match(text, /6 of 6|6 check/, file + ' must report tracker verification');
    assert.match(text, new RegExp('all ' + jsFileCount + '\\s+JavaScript files'), file + ' has an outdated JavaScript file count');
    for (const mention of text.matchAll(/(\d+) tests, \1 pass/g)) {
      assert.equal(Number(mention[1]), total, file + ' has a contradictory reproduced total');
    }
    const suiteMention = /test suite of (\d+) passing tests/.exec(text);
    if (suiteMention) assert.equal(Number(suiteMention[1]), total, file + ' has a stale summary test count');
    if (file === 'README.md') {
      assert.match(text, new RegExp(TEST_FILES.length + ' test files'), 'README.md has an outdated test file count');
    }
    const rows = text.split('\n').filter((line) => line.startsWith('|'))
      .map((line) => line.split('|').map((cell) => cell.trim().replaceAll(String.fromCharCode(96), '')));
    for (const item of counts) {
      const row = rows.find((cells) => cells[1] === item.file);
      assert.ok(row, file + ' must report ' + item.file);
      assert.equal(row[2], String(item.count), file + ' has an outdated per file count');
    }
  }
});

test('hygiene: README and Devpost writeup describe honest limits and synthetic data', () => {
  for (const file of ['README.md', 'DEVPOST_UPGRADE.md']) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(text, /[Ss]ynthetic/);
    assert.match(text, /[Nn]o live weather data|offline/i);
    assert.match(text, /not official|not affiliated|not numerical weather prediction/i);
  }
});

test('hygiene: every DOM id referenced by app.js exists in index.html', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  const refs = [...app.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]);
  assert.ok(refs.length > 50);
  for (const id of refs) assert.ok(ids.has(id), 'app.js references missing element id ' + id);
});

test('hygiene: every local asset and footer link resolves to a real file', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((match) => match[1]);
  const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => match[1]);
  const links = [...html.matchAll(/<a href="([^"]+)"/g)].map((match) => match[1])
    .filter((url) => !url.startsWith('#') && !url.startsWith('http'));
  for (const asset of scripts.concat(styles, links)) assert.ok(fs.existsSync(path.join(ROOT, asset)), asset + ' must exist');
  assert.ok(scripts.length >= 5);
});

test('hygiene: every JavaScript file including support code parses with node --check', () => {
  const jsFiles = FILES.filter((file) => file.endsWith('.js'));
  for (const file of jsFiles) execFileSync(process.execPath, ['--check', path.join(ROOT, file)], { stdio: 'pipe' });
  assert.ok(jsFiles.length >= 18);
});
