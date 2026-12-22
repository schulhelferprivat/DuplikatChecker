import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

test('der Service Worker cacht genau die Laufzeitdateien der App', async () => {
  const source = await read('sw.js');
  const [, list] = source.match(/const APP_FILES = \[(.*?)\];/s);
  const cached = [...list.matchAll(/'\.\/([^']*)'/g)].map(([, path]) => path).sort();
  const sources = (await readdir(new URL('src/', root), { recursive: true }))
    .map((path) => `src/${path.replaceAll('\\', '/')}`)
    .filter((path) => /\.(?:js|css)$/.test(path));
  const icons = (await readdir(root)).filter((path) => /^icon.*\.(?:png|svg)$/.test(path));
  assert.deepEqual(cached, ['', 'index.html', 'manifest.webmanifest', ...icons, ...sources].sort());
});

test('Seite und Manifest verweisen nur auf vorhandene lokale Dateien', async () => {
  const html = await read('index.html');
  const manifest = JSON.parse(await read('manifest.webmanifest'));
  const references = [
    ...[...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map(([, path]) => path),
    ...manifest.icons.map(({ src }) => src),
  ];
  assert.ok(references.length > 0);
  for (const path of references) {
    assert.match(path, /^\.\//);
    await readFile(new URL(path, root));
  }
});

test('die Content-Security-Policy erlaubt weder Inline-Code noch externe Quellen', async () => {
  const html = await read('index.html');
  const [, policy] = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  const directives = new Map(policy.split(';').map((directive) => {
    const [name, ...values] = directive.trim().split(/\s+/);
    return [name, values.join(' ')];
  }));
  for (const name of ['default-src', 'script-src', 'style-src', 'connect-src']) {
    assert.equal(directives.get(name), "'self'", name);
  }
  for (const name of ['object-src', 'base-uri', 'script-src-attr', 'style-src-attr']) {
    assert.equal(directives.get(name), "'none'", name);
  }
  assert.doesNotMatch(policy, /unsafe|https?:/);
});

test('die Vendor-Dateien entsprechen den hinterlegten Prüfsummen', async () => {
  const { packages } = JSON.parse(await read('vendor-manifest.json'));
  const listed = packages.flatMap(({ files }) => files);
  const present = (await readdir(new URL('src/vendor/', root), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile());
  assert.equal(listed.length, present.length);
  for (const { path, sha256 } of listed) {
    const digest = createHash('sha256').update(await readFile(new URL(path, root))).digest('hex');
    assert.equal(digest, sha256, path);
  }
});
