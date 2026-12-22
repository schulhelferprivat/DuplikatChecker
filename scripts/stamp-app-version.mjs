#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVICE_WORKER_PATH = 'sw.js';
const VERSION_LINE = /^const APP_VERSION = '(\d+)';\n/;

export function stampAppVersion({ git, readFile, writeFile }) {
  if (git('diff', '--name-only', '--', SERVICE_WORKER_PATH).trim()) {
    throw new Error(`${SERVICE_WORKER_PATH} hat ungestagte Änderungen. Bitte erst stagen oder verwerfen.`);
  }
  const source = readFile(SERVICE_WORKER_PATH);
  const match = source.match(VERSION_LINE);
  if (!match) {
    throw new Error(`${SERVICE_WORKER_PATH} muss mit const APP_VERSION = '<Zahl>'; beginnen.`);
  }
  const appVersion = String(Number(match[1]) + 1);
  writeFile(SERVICE_WORKER_PATH, source.replace(VERSION_LINE, `const APP_VERSION = '${appVersion}';\n`));
  git('add', '--', SERVICE_WORKER_PATH);
  return appVersion;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  try {
    const appVersion = stampAppVersion({
      git: (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }),
      readFile: (path) => readFileSync(resolve(root, path), 'utf8'),
      writeFile: (path, source) => writeFileSync(resolve(root, path), source),
    });
    console.log(`App-Version ${appVersion} gestempelt.`);
  } catch (error) {
    console.error(`App-Version-Stempel fehlgeschlagen: ${error.message}`);
    process.exitCode = 1;
  }
}
