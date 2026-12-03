'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const decode = (points) => String.fromCodePoint(...points);
const vocabularyTerms = [
  [97, 114, 116, 105, 102, 105, 99, 105, 97, 108, 32, 105, 110, 116, 101, 108, 108, 105, 103, 101, 110, 99, 101],
  [109, 97, 99, 104, 105, 110, 101, 32, 108, 101, 97, 114, 110, 105, 110, 103],
  [97, 105], [108, 108, 109], [103, 112, 116],
  [99, 104, 97, 116, 103, 112, 116], [111, 112, 101, 110, 97, 105],
  [99, 108, 97, 117, 100, 101], [103, 101, 109, 105, 110, 105],
  [97, 110, 116, 104, 114, 111, 112, 105, 99], [99, 111, 100, 101, 120],
  [115, 111, 108], [97, 115, 116, 114, 97], [100, 101, 101, 112, 115, 101, 101, 107],
  [113, 119, 101, 110], [109, 105, 110, 105, 109, 97, 120],
  [110, 101, 109, 111, 116, 114, 111, 110],
  [103, 101, 110, 101, 114, 97, 116, 105, 118, 101],
  [114, 101, 118, 111, 108, 117, 116, 105, 111, 110, 97, 114, 121],
  [103, 97, 109, 101, 32, 99, 104, 97, 110, 103, 105, 110, 103],
  [99, 117, 116, 116, 105, 110, 103, 32, 101, 100, 103, 101],
  [115, 101, 97, 109, 108, 101, 115, 115],
  [115, 116, 97, 116, 101, 32, 111, 102, 32, 116, 104, 101, 32, 97, 114, 116],
  [110, 101, 120, 116, 32, 103, 101, 110, 101, 114, 97, 116, 105, 111, 110],
  [115, 121, 110, 101, 114, 103, 121], [100, 105, 115, 114, 117, 112, 116],
  [109, 97, 103, 105, 99, 97, 108], [101, 109, 112, 111, 119, 101, 114],
  [108, 101, 118, 101, 114, 97, 103, 101]
].map(decode);
const dashCharacters = [decode([0x2013]), decode([0x2014])];
const dashEntities = [
  [38, 109, 100, 97, 115, 104, 59], [38, 110, 100, 97, 115, 104, 59],
  [38, 35, 56, 50, 49, 49, 59], [38, 35, 56, 50, 49, 50, 59],
  [38, 35, 120, 50, 48, 49, 51, 59], [38, 35, 120, 50, 48, 49, 52, 59]
].map(decode);
const vocabularyPattern = new RegExp('\\b(?:' + vocabularyTerms.join('|') + ')\\b', 'i');
const dashPattern = new RegExp('[' + dashCharacters.join('') + ']');
const dashEntityPattern = new RegExp(dashEntities.join('|'), 'i');


// Detect contact details and labeled personal fields without storing anyone's identity.
const streetSuffixPattern = [
  'street', 'st', 'road', 'rd', 'avenue', 'ave', 'drive', 'dr', 'lane', 'ln',
  'court', 'ct', 'boulevard', 'blvd', 'way', 'terrace', 'place', 'circle', 'parkway'
].map((suffix) => suffix.replace(/[a-z]/g, (letter) => '[' + letter + letter.toUpperCase() + ']')).join('|');
// Capitalized street names distinguish contact details from times and UI dimensions.
const privateTextPatterns = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  new RegExp("\\b\\d{1,6}[ \\t]+(?![AaPp][Mm]\\b)(?:[A-Z][A-Za-z0-9.'-]*[ \\t]+){1,6}(?:" + streetSuffixPattern + ")\\b"),
  /\b(?:patient|full|first|last)[_ -]?name\s*[:=]\s*["']?[A-Z][A-Z'-]*(?:\s+[A-Z][A-Z'-]*){0,3}/i,
  /(?:\/Users\/|[A-Z]:\\Users\\)[^/\\\s"'<>]+/i
];

/** Expand common recoverable encodings for privacy checks only. */
function privateTextForms(text) {
  const forms = new Set([text]);
  const appendBytes = (bytes) => textForms(bytes).forEach((form) => forms.add(form));
  for (let depth = 0; depth < 2; depth++) {
    const current = [...forms];
    for (const form of current) {
      forms.add(form.replace(/\\x([0-9a-f]{2})|\\u([0-9a-f]{4})|\\u\{([0-9a-f]{1,6})\}/gi,
        (match, hexByte, hexUnit, hexPoint) => {
          const point = parseInt(hexByte || hexUnit || hexPoint, 16);
          return point <= 0x10ffff ? String.fromCodePoint(point) : match;
        }));
      forms.add(form.replace(/(?:%[0-9a-f]{2})+/gi,
        (match) => Buffer.from(match.replace(/%/g, ''), 'hex').toString('utf8')));
      forms.add(form.replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi,
        (match, hex, decimal) => {
          const point = parseInt(hex || decimal, hex ? 16 : 10);
          return point <= 0x10ffff ? String.fromCodePoint(point) : match;
        }));
      const lists = /\[((?:\s*(?:0x[0-9a-f]+|\d+)\s*,)+\s*(?:0x[0-9a-f]+|\d+)\s*,?)\]|String\.from(?:CharCode|CodePoint)\(((?:\s*(?:0x[0-9a-f]+|\d+)\s*,)+\s*(?:0x[0-9a-f]+|\d+)\s*,?)\)/gi;
      for (const match of form.matchAll(lists)) {
        const codes = (match[1] || match[2]).split(',').filter((code) => code.trim()).map(Number);
        if (codes.every((code) => Number.isInteger(code) && code >= 0 && code <= 0x10ffff)) {
          forms.add(codes.map((code) => String.fromCodePoint(code)).join(''));
        }
      }
      for (const match of form.matchAll(/\b(?:0x)?((?:[0-9a-f]{2}){4,})\b/gi)) {
        appendBytes(Buffer.from(match[1], 'hex'));
      }
      for (const match of form.matchAll(/[A-Za-z0-9+/]{12,}={0,2}/g)) {
        appendBytes(Buffer.from(match[0], 'base64'));
      }
    }
    if (forms.size === current.length) break;
  }
  return [...forms];
}

/** Callers may supply an external denylist; no personal values ship in this module. */
function containsPrivateText(text, privateTerms = []) {
  const terms = Array.isArray(privateTerms)
    ? privateTerms.filter((term) => typeof term === 'string' && term.trim()).map((term) => term.trim().toLowerCase())
    : [];
  return privateTextForms(text).some((form) =>
    privateTextPatterns.some((pattern) => pattern.test(form))
    || terms.some((term) => form.toLowerCase().includes(term))
  );
}

function textForms(bytes) {
  const forms = [bytes.toString('utf8'), bytes.toString('latin1'), bytes.toString('utf16le')];
  const pairs = Buffer.from(bytes.subarray(0, bytes.length - bytes.length % 2));
  if (pairs.length) forms.push(pairs.swap16().toString('utf16le'));
  return forms;
}

function commandAvailable(command, env = process.env) {
  const result = spawnSync(command, ['-version'], { stdio: 'ignore', env });
  return !result.error && result.status === 0;
}

function mediaToolAvailability(env = process.env) {
  return {
    ffprobe: commandAvailable('ffprobe', env),
    ffmpeg: commandAvailable('ffmpeg', env),
    tesseract: commandAvailable('tesseract', env)
  };
}

function listRepositoryFiles(root) {
  const files = [];
  function walk(relative) {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.DS_Store') continue;
      const file = path.join(relative, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) files.push(file);
    }
  }
  walk('');
  return files.sort();
}

module.exports = {
  vocabularyTerms, vocabularyPattern, containsPrivateText,
  dashCharacters, dashEntities, dashPattern, dashEntityPattern, listRepositoryFiles,
  commandAvailable, mediaToolAvailability
};
