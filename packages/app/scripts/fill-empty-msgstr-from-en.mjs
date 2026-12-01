import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localesDir = path.resolve(__dirname, '../src/locales');

function parseEntries(text) {
  const entries = new Map();
  const lines = text.split(/\n/);
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith('msgid ')) {
      i++;
      continue;
    }
    let msgid = '';
    let m = lines[i].match(/^msgid "(.*)"$/);
    if (!m) {
      i++;
      continue;
    }
    msgid = m[1];
    i++;
    while (i < lines.length && lines[i].startsWith('"')) {
      msgid += lines[i].slice(1, -1);
      i++;
    }
    if (i >= lines.length || !lines[i].startsWith('msgstr ')) continue;
    let msgstr = '';
    m = lines[i].match(/^msgstr "(.*)"$/);
    if (!m) {
      i++;
      continue;
    }
    msgstr = m[1];
    i++;
    while (i < lines.length && lines[i].startsWith('"')) {
      msgstr += lines[i].slice(1, -1);
      i++;
    }
    entries.set(msgid, msgstr);
  }
  return entries;
}

function fillLocale(locale, enEntries) {
  const file = path.join(localesDir, locale, 'messages.po');
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\n/);
  const out = [];
  let filled = 0;
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith('msgid ')) {
      out.push(lines[i]);
      i++;
      continue;
    }
    const msgidLines = [lines[i]];
    let msgid = '';
    let m = lines[i].match(/^msgid "(.*)"$/);
    if (!m) {
      out.push(lines[i]);
      i++;
      continue;
    }
    msgid = m[1];
    i++;
    while (i < lines.length && lines[i].startsWith('"')) {
      msgidLines.push(lines[i]);
      msgid += lines[i].slice(1, -1);
      i++;
    }
    out.push(...msgidLines);
    if (i >= lines.length || !lines[i].startsWith('msgstr ')) continue;

    const msgstrLines = [lines[i]];
    let msgstr = '';
    m = lines[i].match(/^msgstr "(.*)"$/);
    if (!m) {
      out.push(lines[i]);
      i++;
      continue;
    }
    msgstr = m[1];
    i++;
    while (i < lines.length && lines[i].startsWith('"')) {
      msgstrLines.push(lines[i]);
      msgstr += lines[i].slice(1, -1);
      i++;
    }
    if (msgstr === '' && msgid !== '' && enEntries.has(msgid)) {
      out.push(`msgstr "${enEntries.get(msgid)}"`);
      filled++;
    } else {
      out.push(...msgstrLines);
    }
  }
  fs.writeFileSync(file, out.join('\n'));
  console.log(`${locale}: filled ${filled} empty msgstr from en`);
}

const enEntries = parseEntries(
  fs.readFileSync(path.join(localesDir, 'en/messages.po'), 'utf8')
);
for (const locale of ['de', 'fr', 'es', 'nl']) {
  fillLocale(locale, enEntries);
}
