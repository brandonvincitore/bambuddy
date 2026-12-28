// Dump every (locale, dottedKey, enValue) tuple that the parity check would
// flag as "identical to en, not in allow-list, not auto-allowed". Output is
// JSON, structured so apply-translations.mjs can consume the same shape after
// translations are filled in.
//
// Usage:  node scripts/dump-untranslated.mjs > /tmp/untranslated.json
//
// Logic is imported from check-i18n-parity.mjs (compareLocales) so this stays
// in lockstep with the gate.

import path from 'node:path';
import process from 'node:process';
import url from 'node:url';
import { compareLocales, loadLocale } from './check-i18n-parity.mjs';

const scriptDir = path.dirname(url.fileURLToPath(import.meta.url));
const localesDir = path.resolve(scriptDir, '../src/i18n/locales');

const codes = ['en', 'de', 'fr', 'it', 'ja', 'pt-BR', 'zh-CN', 'zh-TW'];
const locales = Object.fromEntries(codes.map((c) => [c, loadLocale(path.join(localesDir, `${c}.ts`))]));
const { reports } = compareLocales(locales);

const en = locales.en;
const out = {};
for (const code of codes) {
  if (code === 'en') continue;
  const map = locales[code];
  const flagged = {};
  for (const r of reports) {
    if (r.label !== `${code}: leaves identical to en (untranslated?)`) continue;
    for (const item of r.items) {
      // Item format:  "<dottedKey>: "<value>""
      const m = item.match(/^(\S+):\s+"(.*)"$/);
      if (!m) continue;
      const key = m[1];
      const enValue = en.get(key);
      if (enValue !== undefined && map.get(key) === enValue) {
        flagged[key] = enValue;
      }
    }
  }
  out[code] = flagged;
}
process.stdout.write(JSON.stringify(out, null, 2));
