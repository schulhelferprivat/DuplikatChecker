export async function installAppActions(evaluate) {
  await evaluate(async () => {
    await import('/src/vendor/jszip/3.10.2/jszip.min.js');
    const waitFor = async (condition, label) => {
      const deadline = performance.now() + 10_000;
      while (!condition()) {
        if (performance.now() > deadline) throw new Error(`Timeout: ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const panel = document.getElementById('resultPanel');
    const drawImage = async (direction, type) => {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 300;
      const context = canvas.getContext('2d');
      const gradient = context.createLinearGradient(...direction);
      gradient.addColorStop(0, '#081018');
      gradient.addColorStop(1, '#f8f0e8');
      context.fillStyle = gradient;
      context.fillRect(0, 0, 400, 300);
      return new Promise((resolve) => canvas.toBlob(resolve, type, 0.95));
    };
    const drawApplet = async (state, { crop = [0, 0, 1, 1], type = 'image/png' } = {}) => {
      const canvas = document.createElement('canvas');
      canvas.width = 800;
      canvas.height = 600;
      const context = canvas.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, 800, 600);
      context.fillStyle = '#26415c';
      context.font = '18px sans-serif';
      ['Datei', 'Ansicht', 'Werkzeuge', 'Hilfe'].forEach((label, index) => context.fillText(label, 20 + index * 130, 28));
      context.strokeStyle = '#c4ccd4';
      for (let offset = 50; offset < 800; offset += 50) {
        context.strokeRect(offset, 50, 50, 500);
        context.strokeRect(0, offset, 800, 50);
        context.fillText(String(offset / 50), offset + 4, 318);
      }
      context.fillStyle = '#b3261e';
      for (let index = 0; index < 8; index += 1) {
        const height = 40 + ((state * 37 + index * 61 + state * index * 13) % 300);
        context.fillRect(70 + index * 90, 540 - height, 40, height);
        context.fillText(String(height), 70 + index * 90, 530 - height);
      }
      const [x, y, width, height] = crop;
      const section = document.createElement('canvas');
      section.width = Math.round(800 * width);
      section.height = Math.round(600 * height);
      section.getContext('2d').drawImage(canvas, -Math.round(800 * x), -Math.round(600 * y));
      return new Promise((resolve) => section.toBlob(resolve, type, 0.8));
    };
    const createZip = async (files, options = {}) => {
      const archive = new window.JSZip();
      Object.entries(files).forEach(([path, content]) => archive.file(path, content));
      return archive.generateAsync({ type: 'blob', compression: 'DEFLATE', ...options });
    };
    const dropFiles = async (...files) => {
      const transfer = new DataTransfer();
      files.forEach((file) => transfer.items.add(file));
      document.getElementById('zipDropZone')
        .dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
      await waitFor(() => !panel.hidden, 'Ergebnis');
    };
    const readGroups = () => [...panel.querySelectorAll('.duplicate-group')].map((group) => ({
      reasons: [...group.querySelectorAll('.reason-badge')].map((badge) => badge.textContent),
      files: [...group.querySelectorAll('.file-path')].map((path) => path.textContent),
      comparable: Boolean(group.querySelector('.compare-button')),
      ...(group.querySelector('.group-explanation') ? { explanation: group.querySelector('.group-explanation').textContent } : {}),
    }));
    window.testActions = { waitFor, drawImage, drawApplet, createZip, dropFiles, readGroups, panel };
  });
}
