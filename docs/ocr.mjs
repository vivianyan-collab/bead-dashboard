import Tesseract from './vendor/tesseract/tesseract.esm.min.js';

const directory = new URL('./vendor/tesseract/', import.meta.url);

async function croppedImage(file, top, bottom) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const y = Math.floor(image.naturalHeight * top / 100);
    const height = Math.max(1, Math.ceil(image.naturalHeight * bottom / 100) - y);
    const width = image.naturalWidth;
    const scale = Math.min(2, 1600 / width, 2000 / height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, y, width, height, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function recognizeLegend(file, top, bottom, progress) {
  const canvas = await croppedImage(file, top, bottom);
  let worker;
  let timedOut = false;
  let timer;
  const work = (async () => {
    const engine = await Tesseract.createWorker('eng', 1, {
      workerPath: new URL('worker.min.js', directory).href,
      corePath: directory.href,
      langPath: directory.href,
      workerBlobURL: false,
      logger: entry => {
        if (!timedOut && entry.status === 'recognizing text') {
          progress('读取色号和颗数… ' + Math.round(entry.progress * 100) + '%');
        }
      }
    });
    if (timedOut) {
      await engine.terminate();
      return null;
    }
    worker = engine;
    await worker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT, preserve_interword_spaces: '1' });
    const result = await worker.recognize(canvas, {}, { text: true, tsv: true });
    return result.data;
  })();
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error('OCR timeout'));
    }, 45000);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
    if (worker) await worker.terminate();
  }
}
