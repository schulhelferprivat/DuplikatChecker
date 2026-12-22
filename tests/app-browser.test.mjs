import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { installAppActions } from './helpers/app-actions.mjs';
import { AVIF_GRADIENT_BASE64 } from './helpers/avif-image.mjs';
import { openDomBrowser } from './helpers/dom-browser.mjs';

test('Abgaben werden nach Name, Größe und Bildinhalt gruppiert und lassen sich vergleichen', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const result = await evaluate(async () => {
    const { createZip, drawImage, dropFiles, readGroups, panel } = window.testActions;
    const zip = await createZip({
      'Aufgabe/Person A/loesung.txt': 'kurzer Text',
      'Aufgabe/Person B/Loesung.md': 'ein deutlich längerer Text',
      'Aufgabe/Person C/notiz.txt': '1234567',
      'Aufgabe/Person D/anlage.txt': '7654321',
      'Aufgabe/Person A/foto.png': await drawImage([0, 0, 400, 60], 'image/png'),
      'Aufgabe/Person B/scan.jpg': await drawImage([0, 0, 400, 60], 'image/jpeg'),
      'Aufgabe/Person C/skizze.png': await drawImage([400, 0, 0, 60], 'image/png'),
    });
    await dropFiles(new File([zip], 'abgaben.zip', { type: 'application/zip' }));
    const allRules = readGroups();
    const total = panel.querySelector('.summary-value').textContent;
    const downloads = [...panel.querySelectorAll('.file-link')].map((link) => [link.download, link.href.startsWith('blob:')]);

    panel.querySelector('.compare-button').click();
    const images = [...document.querySelectorAll('.preview-image')];
    await Promise.all(images.map((image) => image.decode()));
    const compared = images.map((image) => [image.alt, image.naturalWidth]);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    const overlayClosed = !document.querySelector('.preview-overlay');

    document.querySelector('[data-duplicate-rule="name"]').click();
    document.querySelector('[data-duplicate-rule="visual"]').click();
    const sizeOnly = readGroups();
    document.querySelector('[data-duplicate-rule="size"]').click();
    const lastRuleStaysActive = document.querySelector('[data-duplicate-rule="size"]').getAttribute('aria-pressed');
    return { allRules, total, downloads, compared, overlayClosed, sizeOnly, lastRuleStaysActive };
  });

  const sizeGroup = {
    reasons: ['Gleiche Dateigröße'],
    files: ['Person C/notiz.txt', 'Person D/anlage.txt'],
    comparable: false,
  };
  assert.equal(result.total, '7');
  assert.deepEqual(result.allRules, [
    { reasons: ['Ähnlicher Bildinhalt'], files: ['Person A/foto.png', 'Person B/scan.jpg'], comparable: true },
    { reasons: ['Gleicher Dateiname'], files: ['Person A/loesung.txt', 'Person B/Loesung.md'], comparable: false },
    sizeGroup,
  ]);
  assert.deepEqual(result.downloads, [['foto.png', true], ['scan.jpg', true]]);
  assert.deepEqual(result.compared, [['Person A/foto.png', 400], ['Person B/scan.jpg', 400]]);
  assert.equal(result.overlayClosed, true);
  assert.deepEqual(result.sizeOnly, [sizeGroup]);
  assert.equal(result.lastRuleStaysActive, 'true');
});

test('Bildinhalte werden verglichen, wenn die Regel erst nach dem Laden eingeschaltet wird', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const result = await evaluate(async () => {
    const { waitFor, createZip, drawImage, dropFiles, readGroups, panel } = window.testActions;
    const visualRule = document.querySelector('[data-duplicate-rule="visual"]');
    const nameRule = document.querySelector('[data-duplicate-rule="name"]');
    visualRule.click();
    const zip = await createZip({
      'A/eins.png': await drawImage([0, 0, 400, 60], 'image/png'),
      'B/zwei.jpg': await drawImage([0, 0, 400, 60], 'image/jpeg'),
      'C/drei.png': await drawImage([400, 0, 0, 60], 'image/png'),
    });
    await dropFiles(new File([zip], 'abgaben.zip', { type: 'application/zip' }));
    const withoutVisual = readGroups();

    visualRule.click();
    const outdatedResultHidden = panel.hidden;
    nameRule.click();
    visualRule.click();
    const switchedOffAgain = { hidden: panel.hidden, groups: readGroups() };
    visualRule.click();
    await waitFor(() => !panel.hidden, 'Bildvergleich');
    return { withoutVisual, outdatedResultHidden, switchedOffAgain, withVisual: readGroups() };
  });
  assert.deepEqual(result.withoutVisual, []);
  assert.equal(result.outdatedResultHidden, true);
  assert.deepEqual(result.switchedOffAgain, { hidden: false, groups: [] });
  assert.deepEqual(result.withVisual, [
    { reasons: ['Ähnlicher Bildinhalt'], files: ['A/eins.png', 'B/zwei.jpg'], comparable: true },
  ]);
});

test('AVIF-Bilder werden nach Bildinhalt verglichen', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const groups = await evaluate(async (avifBase64) => {
    const { createZip, drawImage, dropFiles, readGroups } = window.testActions;
    const zip = await createZip({
      'A/eins.avif': Uint8Array.from(atob(avifBase64), (character) => character.charCodeAt(0)),
      'B/zwei.png': await drawImage([0, 0, 400, 60], 'image/png'),
      'C/drei.png': await drawImage([400, 0, 0, 60], 'image/png'),
    });
    await dropFiles(new File([zip], 'abgaben.zip', { type: 'application/zip' }));
    return readGroups();
  }, AVIF_GRADIENT_BASE64);
  assert.deepEqual(groups, [
    { reasons: ['Ähnlicher Bildinhalt'], files: ['A/eins.avif', 'B/zwei.png'], comparable: true },
  ]);
});

test('zugeschnittene Kopien werden gefunden, andere Zustände desselben Applets nicht', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const groups = await evaluate(async () => {
    const { createZip, drawApplet, dropFiles, readGroups } = window.testActions;
    const zip = await createZip({
      'A/eins.png': await drawApplet(1),
      'B/zwei.jpg': await drawApplet(1, { crop: [0.1, 0.15, 0.7, 0.8], type: 'image/jpeg' }),
      'C/drei.png': await drawApplet(2),
      'D/vier.jpg': await drawApplet(3, { type: 'image/jpeg' }),
      'E/fuenf.png': await drawApplet(4),
    });
    await dropFiles(new File([zip], 'abgaben.zip', { type: 'application/zip' }));
    return readGroups();
  });
  assert.deepEqual(groups, [
    { reasons: ['Ähnlicher Bildinhalt'], files: ['A/eins.png', 'B/zwei.jpg'], comparable: true },
  ]);
});

test('eine gemeinsame Lösung vieler Personen steht als schwacher Hinweis am Ende', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const groups = await evaluate(async () => {
    const { createZip, drawApplet, dropFiles, readGroups } = window.testActions;
    const files = { 'A/text.txt': 'eins', 'B/text.txt': 'zweiter' };
    for (const [index, person] of ['A', 'B', 'C', 'D', 'E'].entries()) {
      files[`${person}/bild-${index}.jpg`] = await drawApplet(1, { crop: [index / 100, 0, 0.9, 1], type: 'image/jpeg' });
    }
    files['F/bild-5.png'] = await drawApplet(2);
    files['G/bild-6.png'] = await drawApplet(3);
    await dropFiles(new File([await createZip(files)], 'abgaben.zip', { type: 'application/zip' }));
    return readGroups();
  });
  assert.deepEqual(groups.map(({ reasons }) => reasons), [
    ['Gleicher Dateiname'],
    ['Ähnlicher Bildinhalt (schwacher Hinweis)'],
  ]);
  assert.equal(groups[1].files.length, 5);
  assert.match(groups[1].explanation, /Bei 5 Personen gleich/);
});

test('Übereinstimmungen innerhalb eines Personenordners werden nicht gemeldet', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const groups = await evaluate(async () => {
    const { createZip, drawApplet, dropFiles, readGroups } = window.testActions;
    const image = await drawApplet(1);
    const zip = await createZip({
      'Aufgabe/A/eins.png': image,
      'Aufgabe/A/kopie/eins.png': image,
      'Aufgabe/B/zwei.png': await drawApplet(2),
    });
    await dropFiles(new File([zip], 'abgaben.zip', { type: 'application/zip' }));
    return readGroups();
  });
  assert.deepEqual(groups, []);
});

test('während des Bildvergleichs bleiben Fortschritt und Regeln bedienbar', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const result = await evaluate(async () => {
    const { waitFor, createZip, drawApplet, dropFiles, readGroups, panel } = window.testActions;
    const progress = document.getElementById('analysisProgress');
    const visualRule = document.querySelector('[data-duplicate-rule="visual"]');
    const files = {};
    for (let index = 0; index < 8; index += 1) files[`P${index}/bild-${index}.png`] = await drawApplet(index % 7);
    const file = new File([await createZip(files)], 'abgaben.zip', { type: 'application/zip' });
    const finished = dropFiles(file);
    await waitFor(() => !progress.hidden, 'Fortschritt');
    const label = progress.textContent.trim();
    visualRule.click();
    await finished;
    const withoutVisual = { hidden: progress.hidden, reasons: readGroups().map(({ reasons }) => reasons) };
    visualRule.click();
    await waitFor(() => !panel.hidden, 'Ergebnis');
    return { label, withoutVisual, progressHidden: progress.hidden, groups: readGroups() };
  });
  assert.match(result.label, /Bilder werden verglichen … \d+ %/);
  assert.deepEqual(result.withoutVisual, { hidden: true, reasons: [['Gleiche Dateigröße']] });
  assert.equal(result.progressHidden, true);
  assert.deepEqual(result.groups.map(({ files }) => files), [['P0/bild-0.png', 'P7/bild-7.png']]);
});

test('zu viele Bilder werden gemeldet, Name und Größe trotzdem ausgewertet', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const result = await evaluate(async () => {
    const { createZip, dropFiles, readGroups, panel } = window.testActions;
    const files = { 'A/text.txt': 'eins', 'B/text.txt': 'zweiter' };
    for (let index = 0; index < 261; index += 1) files[`P${index}/bild-${index}.png`] = 'x'.repeat(index + 20);
    await dropFiles(new File([await createZip(files)], 'abgaben.zip', { type: 'application/zip' }));
    return { notice: panel.querySelector('.analysis-notice').textContent, groups: readGroups() };
  });
  assert.match(result.notice, /261 Bilder, höchstens 260/);
  assert.deepEqual(result.groups.map(({ reasons }) => reasons), [['Gleicher Dateiname']]);
});

test('ein zu großes Bild verhindert nur den Bildvergleich', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const result = await evaluate(async () => {
    const { waitFor, createZip, dropFiles, readGroups, panel } = window.testActions;
    const visualRule = document.querySelector('[data-duplicate-rule="visual"]');
    const oversizedImage = new Uint8Array(24);
    oversizedImage.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(oversizedImage.buffer).setUint32(16, 60_000);
    new DataView(oversizedImage.buffer).setUint32(20, 60_000);
    visualRule.click();
    const zip = await createZip({ 'A/bild.png': oversizedImage, 'B/bild.txt': 'Text' });
    await dropFiles(new File([zip], 'abgaben.zip', { type: 'application/zip' }));

    visualRule.click();
    await waitFor(() => !panel.hidden, 'Fehlermeldung');
    const message = panel.textContent;
    visualRule.click();
    return { message, groups: readGroups() };
  });
  assert.match(result.message, /zu viele Bildpunkte/);
  assert.deepEqual(result.groups.map(({ reasons }) => reasons), [['Gleicher Dateiname']]);
});

test('das Ablegen mehrerer Dateien bricht eine laufende Analyse ab', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const result = await evaluate(async () => {
    const { createZip, drawImage, dropFiles, panel } = window.testActions;
    const zip = await createZip({
      'A/eins.png': await drawImage([0, 0, 400, 60], 'image/png'),
      'B/zwei.png': await drawImage([0, 0, 400, 60], 'image/png'),
    });
    const file = new File([zip], 'abgaben.zip', { type: 'application/zip' });
    const startedAt = performance.now();
    await dropFiles(file);
    const analysisDuration = performance.now() - startedAt;

    const interruptedAnalysis = dropFiles(file);
    const hiddenWhileRunning = panel.hidden;
    await dropFiles(file, file);
    await interruptedAnalysis;
    const immediately = panel.textContent;
    await new Promise((resolve) => setTimeout(resolve, 500 + analysisDuration * 3));
    return { hiddenWhileRunning, immediately, afterwards: panel.textContent };
  });
  assert.equal(result.hiddenWhileRunning, true);
  assert.match(result.immediately, /genau eine ZIP-Datei/);
  assert.equal(result.afterwards, result.immediately);
});

test('ungültige, verdächtige und unauffällige Eingaben werden verständlich gemeldet', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const result = await evaluate(async () => {
    const { createZip, dropFiles, panel } = window.testActions;
    const analyse = async (...files) => {
      await dropFiles(...files);
      return panel.querySelector('.empty-state-box')?.textContent || '';
    };
    const zipFile = async (files) => new File([await createZip(files)], 'abgaben.zip', { type: 'application/zip' });
    return {
      unique: await analyse(await zipFile({ 'a.txt': 'eins', 'b.txt': 'zweiter Text' })),
      invalid: await analyse(new File(['kein ZIP'], 'abgaben.zip', { type: 'application/zip' })),
      empty: await analyse(await zipFile({})),
      bomb: await analyse(await zipFile({ 'gross.txt': new Uint8Array(4 * 1024 * 1024) })),
      oversized: await analyse(await zipFile({ 'riesig.txt': new Uint8Array(26 * 1024 * 1024) })),
      several: await analyse(await zipFile({ 'a.txt': 'eins' }), await zipFile({ 'b.txt': 'zwei' })),
    };
  });
  assert.match(result.unique, /Keine Duplikate gefunden/);
  assert.match(result.invalid, /kein gültiger ZIP-Container/);
  assert.match(result.empty, /enthält keine Dateien/);
  assert.match(result.bomb, /verdächtig stark komprimiert/);
  assert.match(result.oversized, /entpackt zu groß/);
  assert.match(result.several, /genau eine ZIP-Datei/);
});

test('Dateinamen aus ZIP und Dateiauswahl bleiben reiner Text', async (t) => {
  const evaluate = await openDomBrowser(t);
  await installAppActions(evaluate);
  const payload = '<img src=x onerror=alert(1)>';
  const result = await evaluate(async (name) => {
    const { createZip, dropFiles, panel } = window.testActions;
    const zip = await createZip({ [`A/${name}.txt`]: 'eins', [`B/${name}.txt`]: 'zwei' });
    await dropFiles(new File([zip], `${name}.zip`, { type: 'application/zip' }));
    return {
      summary: document.querySelector('#fileSummary strong').textContent,
      paths: [...panel.querySelectorAll('.file-path')].map((path) => path.textContent),
      injected: document.querySelectorAll('.main img').length,
    };
  }, payload);
  assert.equal(result.summary, `${payload}.zip`);
  assert.deepEqual(result.paths, [`A/${payload}.txt`, `B/${payload}.txt`]);
  assert.equal(result.injected, 0);
});

async function readDisplayedVersion() {
  const label = document.getElementById('appVersion');
  const deadline = performance.now() + 10_000;
  while (label.hidden) {
    if (performance.now() > deadline) throw new Error('Die Version wird nicht angezeigt');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return label.textContent;
}

test('die App startet und prüft Abgaben ohne Server', async (t) => {
  const evaluate = await openDomBrowser(t);
  const source = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
  const expectedVersion = `v${source.match(/APP_VERSION = '(\d+)'/)[1]}`;
  assert.equal(await evaluate(readDisplayedVersion), expectedVersion);
  const caches = await evaluate(async () => {
    await window.caches.open('andere-app-v1');
    await window.caches.open('duplikatcheck-v0');
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const deadline = performance.now() + 10_000;
    while (!navigator.serviceWorker.controller) {
      if (performance.now() > deadline) throw new Error('Service Worker übernimmt die Seite nicht');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return window.caches.keys();
  });
  assert.ok(caches.includes('andere-app-v1'));
  assert.ok(!caches.includes('duplikatcheck-v0'));

  await evaluate.stopServer();
  await evaluate.openPage();
  assert.equal(await evaluate(readDisplayedVersion), expectedVersion);
  await installAppActions(evaluate);
  const groups = await evaluate(async () => {
    const { createZip, dropFiles, readGroups } = window.testActions;
    const zip = await createZip({ 'A/text.txt': 'eins', 'B/text.txt': 'zweiter' });
    await dropFiles(new File([zip], 'abgaben.zip', { type: 'application/zip' }));
    return readGroups();
  });
  assert.deepEqual(groups.map(({ reasons }) => reasons), [['Gleicher Dateiname']]);
});
