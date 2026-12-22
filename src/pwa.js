const isLocalDevelopmentHost = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

if ('serviceWorker' in navigator && !isLocalDevelopmentHost) {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
}

function requestWorkerVersion(worker) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => {
      port1.close();
      resolve(data);
    };
    worker.postMessage('app-version', [port2]);
  });
}

async function fetchPublishedVersion() {
  const response = await fetch('./sw.js', { cache: 'no-cache' });
  const source = response.ok ? await response.text() : '';
  return source.match(/^const APP_VERSION = '(\d+)';/)?.[1];
}

async function showAppVersion() {
  const worker = navigator.serviceWorker?.controller;
  const version = await (worker ? requestWorkerVersion(worker) : fetchPublishedVersion());
  if (!version) return;
  const label = document.getElementById('appVersion');
  label.textContent = `v${version}`;
  label.hidden = false;
}

showAppVersion().catch(() => {});
