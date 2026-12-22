import {
  assertImageDimensionsAtMost,
  FILE_LIMITS,
  readFileArrayBufferWithTimeout,
  readImageDimensions,
  validateZipFile,
} from './file-guards.js';
import { findSimilarImages, readImagePixels } from './image-client.js';
import { MATCH_LEVEL, WEAK_REASON } from './image-groups.js';
import { analyzeZip } from './zip-client.js';

function createDuplicateCheckApp() {
  const COMMON_SOLUTION_PERSONS = 4;

  const ui = {
    zipInput: document.getElementById('zipInput'),
    zipDropZone: document.getElementById('zipDropZone'),
    dropHint: document.getElementById('dropHint'),
    fileSummary: document.getElementById('fileSummary'),
    resultPanel: document.getElementById('resultPanel'),
    analysisProgress: document.getElementById('analysisProgress'),
    analysisProgressLabel: document.getElementById('analysisProgressLabel'),
    analysisProgressBar: document.getElementById('analysisProgressBar'),
    ruleButtons: [...document.querySelectorAll('[data-duplicate-rule]')],
  };

  let analysisToken = 0;
  let enabledRules = { name: true, size: true, visual: true };
  let lastRecords = [];
  let activePreviewOverlay = null;
  let activeZipController = null;
  let visualAnalysis = null;

  function blockBrowserContextMenu(event) {
    event.preventDefault();
  }

  function blockSecondaryPointerDefault(event) {
    if (event.button === 2) {
      event.preventDefault();
    }
  }

  function bindBrowserContextMenuBlocker() {
    const options = { capture: true, passive: false };
    [window, document].forEach((target) => {
      target.addEventListener('contextmenu', blockBrowserContextMenu, options);
      target.addEventListener('mousedown', blockSecondaryPointerDefault, options);
      target.addEventListener('pointerdown', blockSecondaryPointerDefault, options);
      target.addEventListener('auxclick', blockSecondaryPointerDefault, options);
    });
  }

  function getEnabledRuleList(rules = enabledRules) {
    return ['name', 'size', 'visual'].filter((rule) => Boolean(rules[rule]));
  }

  function syncRuleButtons() {
    ui.ruleButtons.forEach((button) => {
      const rule = button.dataset.duplicateRule;
      const active = Boolean(enabledRules[rule]);
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function setFileSummary(file) {
    if (!ui.fileSummary || !ui.dropHint) return;
    if (!file) {
      ui.dropHint.classList.remove('hidden');
      ui.fileSummary.classList.add('hidden');
      ui.fileSummary.textContent = '';
      return;
    }
    ui.dropHint.classList.add('hidden');
    ui.fileSummary.classList.remove('hidden');
    ui.fileSummary.replaceChildren(createTextElement('strong', file.name));
  }

  function createTextElement(tagName, text, className = '') {
    const element = document.createElement(tagName);
    if (className) {
      element.className = className;
    }
    element.textContent = text;
    return element;
  }

  function hideProgress() {
    if (ui.analysisProgress) ui.analysisProgress.hidden = true;
  }

  function renderProgress(share) {
    if (!ui.analysisProgress) return;
    const percent = Math.min(100, Math.floor(share * 100));
    ui.analysisProgress.hidden = false;
    ui.analysisProgressLabel.textContent = `Bilder werden verglichen … ${percent} %`;
    ui.analysisProgressBar.value = percent;
  }

  function renderInitial() {
    hideProgress();
    if (!ui.resultPanel) return;
    ui.resultPanel.className = 'result-panel';
    ui.resultPanel.hidden = true;
    ui.resultPanel.replaceChildren();
  }

  function renderEmptyResult(summary) {
    if (!ui.resultPanel) return;
    ui.resultPanel.className = 'result-panel';
    ui.resultPanel.hidden = false;
    const empty = document.createElement('div');
    empty.className = 'empty-state-box';
    empty.append(
      createTextElement('div', '✓', 'empty-state-icon'),
      createTextElement('h2', 'Keine Duplikate gefunden', 'empty-state-title'),
      createTextElement('p', 'Die gewählten Regeln haben keine auffälligen Abgaben gefunden.', 'empty-state-copy')
    );
    ui.resultPanel.replaceChildren(...renderNotices(summary), renderSummaryGrid(summary), empty);
  }

  function renderError(message) {
    hideProgress();
    if (!ui.resultPanel) return;
    ui.resultPanel.className = 'result-panel error';
    ui.resultPanel.hidden = false;
    const empty = document.createElement('div');
    empty.className = 'empty-state-box';
    empty.append(
      createTextElement('div', '!', 'empty-state-icon'),
      createTextElement('h2', 'Analyse nicht möglich', 'empty-state-title'),
      createTextElement('p', message, 'empty-state-copy')
    );
    ui.resultPanel.replaceChildren(empty);
  }

  function renderResults(result) {
    hideProgress();
    if (!ui.resultPanel) return;
    const { summary, groups } = result;
    if (!groups.length) {
      renderEmptyResult(summary);
      return;
    }

    ui.resultPanel.className = 'result-panel';
    ui.resultPanel.hidden = false;
    const summaryGrid = renderSummaryGrid(summary);

    const list = document.createElement('section');
    list.className = 'groups-list';
    list.setAttribute('aria-label', 'Duplikatgruppen');
    groups.forEach((group, index) => {
      list.appendChild(renderGroup(group, index + 1));
    });

    ui.resultPanel.replaceChildren(...renderNotices(summary), summaryGrid, list);
  }

  function renderNotices(summary) {
    return summary.visualNotice ? [createTextElement('p', summary.visualNotice, 'analysis-notice')] : [];
  }

  function renderSummaryGrid(summary) {
    const summaryGrid = document.createElement('section');
    summaryGrid.className = 'summary-grid';
    summaryGrid.setAttribute('aria-label', 'Zusammenfassung');
    [
      ['Dateien geprüft', 'Geprüfte Dateien', summary.totalFiles],
      ...(summary.enabledRules.visual ? [['Ähnliche Bilder', 'Gruppen aus ähnlichen Bildern', summary.visualGroupCount]] : []),
      ...(summary.enabledRules.name ? [['Gleiche Namen', 'Gruppen aus gleichnamigen Dateien', summary.nameGroupCount]] : []),
      ...(summary.enabledRules.size ? [['Gleiche Größen', 'Gruppen aus gleichgroßen Dateien', summary.sizeGroupCount]] : []),
    ].forEach(([label, description, value]) => {
      const card = document.createElement('div');
      card.className = 'summary-card';
      card.setAttribute('role', 'group');
      card.setAttribute('aria-label', `${description}: ${value}`);
      card.title = description;
      card.append(
        createTextElement('div', label, 'summary-label'),
        createTextElement('div', String(value), 'summary-value')
      );
      summaryGrid.appendChild(card);
    });
    return summaryGrid;
  }

  function renderResultFromLastRecords() {
    if (!lastRecords.length) {
      renderInitial();
      return;
    }
    const result = buildDuplicateResult(lastRecords, enabledRules);
    renderResults(result);
  }

  function renderGroup(group, index) {
    const section = document.createElement('article');
    section.className = 'duplicate-group';

    const head = document.createElement('header');
    head.className = 'group-head';
    const title = document.createElement('div');
    const titleRow = document.createElement('div');
    titleRow.className = 'group-title-row';
    titleRow.append(createTextElement('div', `Gruppe ${index} (${group.records.length} Dateien)`, 'group-name'));
    const previewRecords = getPreviewRecordsForGroup(group);
    if (previewRecords.length) {
      const compareButton = document.createElement('button');
      compareButton.className = 'compare-button';
      compareButton.type = 'button';
      compareButton.textContent = 'Vergleichen';
      compareButton.addEventListener('click', () => {
        openCompareDialog(group);
      });
      titleRow.append(compareButton);
    }
    title.append(titleRow);

    const badges = document.createElement('div');
    badges.className = 'badge-row';
    if (group.reasons.name) {
      badges.appendChild(createTextElement('span', 'Gleicher Dateiname', 'reason-badge name'));
    }
    if (group.reasons.size) {
      badges.appendChild(createTextElement('span', 'Gleiche Dateigröße', 'reason-badge size'));
    }
    if (group.reasons.visual) {
      const isWeak = group.visualLevel === MATCH_LEVEL.WEAK;
      badges.appendChild(createTextElement(
        'span',
        isWeak ? 'Ähnlicher Bildinhalt (schwacher Hinweis)' : 'Ähnlicher Bildinhalt',
        isWeak ? 'reason-badge visual weak' : 'reason-badge visual'
      ));
    }
    head.append(title, badges);
    const explanation = getWeakMatchExplanation(group);
    if (explanation) head.append(createTextElement('p', explanation, 'group-explanation'));

    const fileList = document.createElement('div');
    group.records
      .slice()
      .sort((a, b) => a.path.localeCompare(b.path, 'de'))
      .forEach((record) => {
        const row = document.createElement('div');
        row.className = 'file-row';
        const objectUrl = getRecordDownloadObjectUrl(record);
        if (objectUrl) {
          const link = document.createElement('a');
          link.className = 'file-path file-link';
          link.href = objectUrl;
          link.download = getSafeDownloadName(record.name);
          link.title = 'Datei herunterladen';
          link.textContent = record.displayPath || record.path;
          row.append(link);
        } else {
          row.append(createTextElement('span', record.displayPath || record.path, 'file-path'));
        }
        fileList.appendChild(row);
      });

    section.append(head, fileList);
    return section;
  }

  function getWeakMatchExplanation(group) {
    if (group.visualLevel !== MATCH_LEVEL.WEAK) return '';
    if (group.visualReason === WEAK_REASON.PERSPECTIVE) {
      return 'Die Fotos zeigen einen ähnlichen Inhalt. Kleine Unterschiede lassen sich nicht sicher prüfen.';
    }
    if (group.visualReason === WEAK_REASON.LOW_CONTENT) {
      return 'Die Bilder enthalten zu wenig Inhalt für einen sicheren Vergleich.';
    }
    const personCount = countPersons(group.records);
    return personCount >= COMMON_SOLUTION_PERSONS
      ? `Bei ${personCount} Personen gleich. Das kann auch an derselben richtigen Lösung liegen.`
      : 'Nur Inhalte stimmen überein, die auch bei vielen anderen vorkommen.';
  }

  function getPreviewRecordsForGroup(group) {
    if (!group?.reasons?.visual && !group?.reasons?.name) return [];
    if (group.records.some((record) => record.isImage === undefined)) return [];
    const imageRecords = (group.records || [])
      .filter((record) => record.isImage)
      .sort((a, b) => a.path.localeCompare(b.path, 'de'));
    return imageRecords.length > 1 ? imageRecords : [];
  }

  function openCompareDialog(group) {
    const previewRecords = getPreviewRecordsForGroup(group);
    if (!previewRecords.length) return;

    const overlay = document.createElement('div');
    activePreviewOverlay?.remove();
    activePreviewOverlay = overlay;
    overlay.className = 'preview-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Bildvergleich');

    const dialog = document.createElement('section');
    dialog.className = 'preview-dialog';
    const header = document.createElement('header');
    header.className = 'preview-head';
    const title = createTextElement('h2', 'Bildvergleich', 'preview-title');
    const controls = document.createElement('div');
    const closeButton = createTextElement('button', 'Schließen', 'preview-close-button');
    closeButton.type = 'button';
    controls.append(closeButton);
    header.append(title, controls);

    const body = document.createElement('div');
    body.className = 'preview-body';
    dialog.append(header, body);
    overlay.append(dialog);
    document.body.append(overlay);

    const close = () => {
      window.removeEventListener('keydown', handleKeydown);
      overlay.remove();
      if (activePreviewOverlay === overlay) activePreviewOverlay = null;
    };
    const handleKeydown = (event) => {
      if (event.key === 'Escape') close();
    };
    body.append(...previewRecords.map((record, index) => (
      renderPreviewPane(`Datei ${index + 1}`, record, getRecordObjectUrl(record))
    )));
    closeButton.addEventListener('click', close);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close();
    });
    window.addEventListener('keydown', handleKeydown);
  }

  function renderPreviewPane(label, record, src) {
    const pane = document.createElement('article');
    pane.className = 'preview-pane';
    const image = document.createElement('img');
    image.className = 'preview-image';
    image.alt = record ? record.displayPath || record.path : '';
    if (src) image.src = src;
    const caption = document.createElement('div');
    caption.className = 'preview-caption';
    caption.append(
      createTextElement('strong', label),
      createTextElement('span', record ? record.displayPath || record.path : '')
    );
    pane.append(image, caption);
    return pane;
  }

  function getRecordObjectUrl(record) {
    if (!record) return '';
    if (!record.bytes?.length) return '';
    if (!record.objectUrl) {
      const mimeType = getImageMimeType(record.name);
      record.objectUrl = URL.createObjectURL(new Blob([record.bytes], { type: mimeType }));
    }
    return record.objectUrl;
  }

  function getSafeDownloadName(name) {
    const fallback = 'download';
    const value = String(name || '').replace(/[\\/\u0000-\u001f\u007f]+/g, '_').trim();
    return value || fallback;
  }

  function getRecordDownloadObjectUrl(record) {
    if (!record) return '';
    if (!record.bytes?.length) return '';
    if (!record.downloadObjectUrl) {
      record.downloadObjectUrl = URL.createObjectURL(new Blob([record.bytes], { type: 'application/octet-stream' }));
    }
    return record.downloadObjectUrl;
  }

  function revokeRecordObjectUrls(records) {
    records.forEach((record) => {
      if (record.objectUrl) {
        URL.revokeObjectURL(record.objectUrl);
        delete record.objectUrl;
      }
      if (record.downloadObjectUrl) {
        URL.revokeObjectURL(record.downloadObjectUrl);
        delete record.downloadObjectUrl;
      }
    });
  }

  function formatBytes(value) {
    const bytes = Number(value) || 0;
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB'];
    let size = bytes / 1024;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex += 1;
    }
    return `${size.toFixed(size >= 10 ? 1 : 2)} ${units[unitIndex]}`;
  }

  function getImageMimeType(name) {
    const lowerName = String(name || '').toLocaleLowerCase('de');
    if (/\.(?:jpe?g|jfif|pjpeg|pjp)$/i.test(lowerName)) return 'image/jpeg';
    if (/\.png$/i.test(lowerName)) return 'image/png';
    if (/\.webp$/i.test(lowerName)) return 'image/webp';
    if (/\.gif$/i.test(lowerName)) return 'image/gif';
    if (/\.bmp$/i.test(lowerName)) return 'image/bmp';
    if (/\.avif$/i.test(lowerName)) return 'image/avif';
    return '';
  }

  function getSourceDimensions(source) {
    return {
      width: source?.width || source?.naturalWidth || 0,
      height: source?.height || source?.naturalHeight || 0,
    };
  }

  function createImageElementFromBlob(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(url);
        resolve(image);
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Bild konnte nicht dekodiert werden.'));
      };
      image.src = url;
    });
  }

  async function decodeImageSource(blob) {
    if (typeof window.createImageBitmap === 'function') {
      try {
        return {
          source: await window.createImageBitmap(blob, { imageOrientation: 'from-image' }),
          close() {
            this.source?.close?.();
          },
        };
      } catch {}
    }
    const image = await createImageElementFromBlob(blob);
    return {
      source: image,
      close() {},
    };
  }

  async function readComparableImage(record) {
    const mimeType = getImageMimeType(record.name);
    const dimensions = readImageDimensions(record.bytes);
    if (dimensions) assertImageDimensionsAtMost(dimensions, `"${record.name}"`);

    let decoded = null;
    try {
      decoded = await decodeImageSource(new Blob([record.bytes], { type: mimeType }));
      const { width, height } = getSourceDimensions(decoded.source);
      return width && height ? readImagePixels(decoded.source, width, height) : null;
    } catch (error) {
      return null;
    } finally {
      decoded?.close?.();
    }
  }

  function getBasename(path) {
    return String(path || '').split(/[\\/]/).filter(Boolean).pop() || String(path || '');
  }

  function stripExtension(name) {
    const value = String(name || '');
    const dotIndex = value.lastIndexOf('.');
    if (dotIndex <= 0) return value;
    return value.slice(0, dotIndex);
  }

  function normalizeNameKey(name) {
    return stripExtension(name).toLocaleLowerCase('de');
  }

  function normalizeZipPath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
  }

  function getCommonRootPrefix(entries) {
    const roots = new Set();
    entries.forEach((entry) => {
      const path = normalizeZipPath(entry?.name);
      const slashIndex = path.indexOf('/');
      if (slashIndex <= 0) {
        roots.add('');
        return;
      }
      roots.add(path.slice(0, slashIndex));
    });
    return roots.size === 1 ? [...roots][0] : '';
  }

  function stripRootPrefix(path, rootPrefix) {
    const normalized = normalizeZipPath(path);
    if (!rootPrefix) return normalized || path;
    const prefix = `${rootPrefix}/`;
    return normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized;
  }

  function getPersonKey(displayPath, id) {
    const slashIndex = normalizeZipPath(displayPath).indexOf('/');
    return slashIndex > 0 ? `folder:${normalizeZipPath(displayPath).slice(0, slashIndex)}` : `file:${id}`;
  }

  function countPersons(records) {
    return new Set(records.map((record) => record.person)).size;
  }

  function addToMapList(map, key, value) {
    if (!map.has(key)) {
      map.set(key, []);
    }
    map.get(key).push(value);
  }

  function addDuplicateGroup(groupMap, records, reason, label, meta = {}) {
    const sortedRecords = records.slice().sort((a, b) => a.id - b.id);
    const key = sortedRecords.map((record) => record.id).join('|');
    const existing = groupMap.get(key);
    if (existing) {
      existing.reasons[reason] = true;
      existing.label = label;
      return;
    }
    groupMap.set(key, {
      label,
      records: sortedRecords,
      reasons: {
        name: reason === 'name',
        size: reason === 'size',
        visual: reason === 'visual',
      },
      visualLevel: meta.level || null,
      visualReason: meta.reason || null,
    });
  }

  function getGroupRank(group) {
    if (group.visualLevel === MATCH_LEVEL.STRONG) return 0;
    if (group.reasons.name) return 1;
    if (group.reasons.size) return 2;
    return 3;
  }

  function getVisualDuplicateGroups(records) {
    const recordsById = new Map(records.map((record) => [record.id, record]));
    return (visualAnalysis?.groups || []).map(({ ids, level, reason }) => ({
      records: ids.map((id) => recordsById.get(id)),
      level,
      reason,
    }));
  }

  function buildDuplicateResult(records, rules = enabledRules) {
    const nameGroups = new Map();
    const sizeGroups = new Map();
    records.forEach((record) => {
      if (rules.name) {
        addToMapList(nameGroups, record.nameKey, record);
      }
      if (rules.size) {
        addToMapList(sizeGroups, String(record.size), record);
      }
    });

    const duplicateNameGroups = rules.name
      ? [...nameGroups.entries()].filter(([, group]) => countPersons(group) > 1)
      : [];
    const duplicateSizeGroups = rules.size
      ? [...sizeGroups.entries()].filter(([, group]) => countPersons(group) > 1)
      : [];
    const duplicateVisualGroups = rules.visual
      ? getVisualDuplicateGroups(records)
      : [];
    const mergedGroups = new Map();

    duplicateVisualGroups.forEach((group) => {
      addDuplicateGroup(mergedGroups, group.records, 'visual', 'Ähnlicher Bildinhalt', {
        level: group.level,
        reason: group.reason,
      });
    });

    duplicateNameGroups.forEach(([, group]) => {
      const names = [...new Set(group.map((record) => stripExtension(record.name)))];
      const label = names.length === 1 ? names[0] : names.join(' / ');
      addDuplicateGroup(mergedGroups, group, 'name', label);
    });

    duplicateSizeGroups.forEach(([size, group]) => {
      addDuplicateGroup(mergedGroups, group, 'size', formatBytes(Number(size)));
    });

    const groups = [...mergedGroups.values()].sort((a, b) => {
      return getGroupRank(a) - getGroupRank(b) || a.label.localeCompare(b.label, 'de');
    });
    return {
      summary: {
        totalFiles: records.length,
        nameGroupCount: duplicateNameGroups.length,
        sizeGroupCount: duplicateSizeGroups.length,
        visualGroupCount: duplicateVisualGroups.length,
        visualNotice: rules.visual ? visualAnalysis?.notice || '' : '',
        enabledRules: { ...rules },
      },
      groups,
    };
  }

  async function collectZipRecords(file, token, signal) {
    const data = new Uint8Array(await readFileArrayBufferWithTimeout(file, { signal }));
    const entries = await analyzeZip(data, { signal });
    if (token !== analysisToken) return null;
    const rootPrefix = getCommonRootPrefix(entries);
    const records = [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const name = getBasename(entry.name);
      const bytes = entry.mime ? entry.data : null;
      const displayPath = stripRootPrefix(entry.name, rootPrefix);
      records.push({
        id: index,
        path: entry.name,
        displayPath,
        person: getPersonKey(displayPath, index),
        name,
        nameKey: normalizeNameKey(name),
        size: entry.size || 0,
        bytes,
        isImage: bytes && getImageMimeType(name) ? undefined : false,
      });
    }
    return records;
  }

  async function analyzeVisualContent(records, analysis) {
    const candidates = records.filter((record) => record.isImage !== false);
    if (candidates.length > FILE_LIMITS.IMAGE_MATCH_MAX_COUNT) {
      candidates.forEach((record) => { record.isImage = true; });
      analysis.notice = `Die Bildinhalte wurden nicht verglichen: Das ZIP enthält ${candidates.length} Bilder, höchstens ${FILE_LIMITS.IMAGE_MATCH_MAX_COUNT} sind möglich.`;
      return;
    }
    const { signal } = analysis.controller;
    const images = [];
    for (let index = 0; index < candidates.length; index += 1) {
      const record = candidates[index];
      const image = await readComparableImage(record);
      if (signal.aborted) return;
      record.isImage = Boolean(image);
      if (image) images.push({ id: record.id, person: record.person, image });
      analysis.reportProgress(0.1 * ((index + 1) / candidates.length));
    }
    try {
      analysis.groups = await findSimilarImages(images, {
        signal,
        onProgress: (share) => analysis.reportProgress(0.1 + 0.9 * share),
      });
    } catch (error) {
      if (signal.aborted) return;
      analysis.notice = `${error.message} Die Bildinhalte wurden nicht verglichen.`;
    }
  }

  function startVisualAnalysis(records) {
    const analysis = {
      controller: new AbortController(),
      groups: [],
      notice: '',
      progress: 0,
      isDone: false,
      reportProgress(share) {
        analysis.progress = share;
        if (visualAnalysis === analysis && enabledRules.visual && !analysis.isDone) renderProgress(share);
      },
    };
    analysis.promise = analyzeVisualContent(records, analysis).then(() => {
      analysis.isDone = true;
    }, (error) => {
      if (visualAnalysis === analysis) visualAnalysis = null;
      throw error;
    });
    analysis.promise.catch(() => {});
    return analysis;
  }

  function resetRecords() {
    activeZipController?.abort();
    visualAnalysis?.controller.abort();
    visualAnalysis = null;
    revokeRecordObjectUrls(lastRecords);
    lastRecords = [];
  }

  async function updateResult(token) {
    try {
      if (enabledRules.visual) {
        visualAnalysis ||= startVisualAnalysis(lastRecords);
        if (!visualAnalysis.isDone) {
          renderInitial();
          renderProgress(visualAnalysis.progress);
          await visualAnalysis.promise;
          if (token !== analysisToken) return;
        }
      }
      renderResultFromLastRecords();
    } catch (error) {
      if (token !== analysisToken) return;
      renderAnalysisError(error);
    }
  }

  function renderAnalysisError(error) {
    renderError(error instanceof Error && error.message
      ? error.message
      : 'Die ZIP-Analyse ist fehlgeschlagen.');
  }

  async function handleFile(file) {
    resetRecords();
    activeZipController = new AbortController();
    const token = analysisToken + 1;
    analysisToken = token;
    renderInitial();
    setFileSummary(file);

    try {
      await validateZipFile(file);
      if (token !== analysisToken) return;
      const records = await collectZipRecords(file, token, activeZipController.signal);
      if (!records || token !== analysisToken) return;
      lastRecords = records;
      await updateResult(token);
    } catch (error) {
      if (token !== analysisToken) return;
      renderAnalysisError(error);
    } finally {
      if (token === analysisToken) activeZipController = null;
    }
  }

  function getFilesFromEvent(event) {
    const files = event?.dataTransfer?.files || event?.target?.files;
    return files ? Array.from(files) : [];
  }

  function handleFiles(files) {
    if (!files.length) return;
    if (files.length > 1) {
      const message = 'Bitte genau eine ZIP-Datei auswählen.';
      resetRecords();
      analysisToken += 1;
      setFileSummary(null);
      renderError(message);
      return;
    }
    handleFile(files[0]);
  }

  function openZipPicker() {
    ui.zipInput?.click();
  }

  function toggleDuplicateRule(rule) {
    if (!Object.prototype.hasOwnProperty.call(enabledRules, rule)) return;
    const activeRules = getEnabledRuleList();
    if (enabledRules[rule] && activeRules.length === 1) {
      syncRuleButtons();
      return;
    }
    enabledRules = {
      ...enabledRules,
      [rule]: !enabledRules[rule],
    };
    syncRuleButtons();
    if (lastRecords.length) {
      analysisToken += 1;
      updateResult(analysisToken);
    }
  }

  function bindEvents() {
    ui.ruleButtons.forEach((button) => {
      button.addEventListener('click', () => {
        toggleDuplicateRule(button.dataset.duplicateRule);
      });
    });
    ui.zipDropZone?.addEventListener('click', () => {
      openZipPicker();
    });
    ui.zipDropZone?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openZipPicker();
    });
    ui.zipInput?.addEventListener('change', (event) => {
      handleFiles(getFilesFromEvent(event));
      if (ui.zipInput) {
        ui.zipInput.value = '';
      }
    });
    ['dragenter', 'dragover'].forEach((type) => {
      ui.zipDropZone?.addEventListener(type, (event) => {
        event.preventDefault();
        ui.zipDropZone?.classList.add('drag-over');
      });
    });
    ['dragleave', 'dragend', 'drop'].forEach((type) => {
      ui.zipDropZone?.addEventListener(type, () => {
        ui.zipDropZone?.classList.remove('drag-over');
      });
    });
    ui.zipDropZone?.addEventListener('drop', (event) => {
      event.preventDefault();
      handleFiles(getFilesFromEvent(event));
    });

    window.addEventListener('beforeunload', () => {
      revokeRecordObjectUrls(lastRecords);
    });
  }

  syncRuleButtons();
  renderInitial();
  bindBrowserContextMenuBlocker();
  bindEvents();
}

createDuplicateCheckApp();
