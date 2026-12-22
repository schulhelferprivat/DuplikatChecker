import assert from 'node:assert/strict';
import test from 'node:test';

import { stampAppVersion } from '../scripts/stamp-app-version.mjs';

test('erhöht die Version im Service Worker und staged die Datei', () => {
  let source = "const APP_VERSION = '9';\nconst rest = true;\n";
  const gitCalls = [];
  const version = stampAppVersion({
    git: (...args) => { gitCalls.push(args); return ''; },
    readFile: () => source,
    writeFile: (_path, next) => { source = next; },
  });
  assert.equal(version, '10');
  assert.equal(source, "const APP_VERSION = '10';\nconst rest = true;\n");
  assert.deepEqual(gitCalls.at(-1), ['add', '--', 'sw.js']);
});

test('überschreibt keine ungestagten Änderungen', () => {
  assert.throws(() => stampAppVersion({
    git: () => 'sw.js\n',
    readFile: () => "const APP_VERSION = '9';\n",
    writeFile: () => assert.fail('darf nicht schreiben'),
  }), /ungestagte Änderungen/);
});

test('verlangt eine Versionszeile am Dateianfang', () => {
  assert.throws(() => stampAppVersion({
    git: () => '',
    readFile: () => 'const rest = true;\n',
    writeFile: () => assert.fail('darf nicht schreiben'),
  }), /muss mit const APP_VERSION/);
});
