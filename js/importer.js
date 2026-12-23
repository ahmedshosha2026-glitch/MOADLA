// Word Challenge — PDF.js Text Extractor + Scanned PDF & Image OCR (Tesseract.js)

const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
const TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';

function loadScriptOnce(src, globalCheck) {
  if (globalCheck()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (globalCheck()) return resolve();
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('Failed to load ' + src)));
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    const timer = setTimeout(() => reject(new Error('Timeout loading ' + src)), 20000);
    script.onload = () => {
      clearTimeout(timer);
      resolve();
    };
    script.onerror = () => {
      clearTimeout(timer);
      reject(new Error('Failed to load library: ' + src));
    };
    document.head.appendChild(script);
  });
}

async function ensurePdfJs() {
  try {
    await loadScriptOnce(PDFJS_CDN, () => Boolean(window.pdfjsLib));
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  } catch {
    // Fallback to jsDelivr if cdnjs is blocked
    const alt = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
    const altWorker = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
    await loadScriptOnce(alt, () => Boolean(window.pdfjsLib));
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = altWorker;
  }
  return window.pdfjsLib;
}

async function ensureTesseract() {
  await loadScriptOnce(TESSERACT_CDN, () => Boolean(window.Tesseract));
  return window.Tesseract;
}

/**
 * Groups PDF.js text items into visual lines sorted top-to-bottom, left-to-right.
 */
function itemsToLines(items) {
  const rows = [];
  for (const item of items) {
    const text = (item.str || '').trim();
    if (!text) continue;
    const x = item.transform[4];
    const y = item.transform[5];
    // Find existing row with similar Y coordinate
    let row = rows.find((r) => Math.abs(r.y - y) < 6);
    if (!row) {
      row = { y, cells: [] };
      rows.push(row);
    }
    row.cells.push({ x, text });
  }
  // Sort top-to-bottom (higher Y first in PDF coordinates)
  rows.sort((a, b) => b.y - a.y);
  return rows
    .map((row) => {
      row.cells.sort((a, b) => a.x - b.x);
      return row.cells.map((c) => c.text).join('  ');
    })
    .join('\n');
}

/**
 * Preprocesses a canvas or image for clearer OCR (upscale + grayscale + contrast).
 */
function preprocessToCanvas(source, enhance = true) {
  const srcW = source.naturalWidth || source.videoWidth || source.width;
  const srcH = source.naturalHeight || source.videoHeight || source.height;
  // Upscale small photos so Tesseract reads Arabic/English text cleanly
  let scale = 1;
  if (enhance && srcW < 1400) {
    scale = Math.min(2.2, 1600 / Math.max(srcW, 1));
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(srcW * scale));
  canvas.height = Math.max(1, Math.round(srcH * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);

  if (enhance) {
    try {
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      const contrast = 1.32; // boost legibility without crushing thin Arabic dots
      for (let i = 0; i < d.length; i += 4) {
        const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        let v = (gray - 128) * contrast + 132;
        if (v < 0) v = 0;
        if (v > 255) v = 255;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
      ctx.putImageData(imgData, 0, 0);
    } catch {
      // Fallback to unenhanced canvas if getImageData fails
    }
  }
  return canvas;
}

function fileToImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image: ' + file.name));
    };
    img.src = url;
  });
}

async function runOcrOnCanvas(canvas, ocrLang, onProgress) {
  const Tesseract = await ensureTesseract();
  const result = await Tesseract.recognize(canvas, ocrLang, {
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        onProgress(Math.round(m.progress * 100));
      } else if (m.status && m.status.includes('loading')) {
        onProgress(Math.round((m.progress || 0) * 100), m.status);
      }
    }
  });
  return result?.data?.text || '';
}

/**
 * Extracts text from a list of PDF and/or image File objects.
 */
export async function processImportFiles(files, options, onStatus) {
  const { forceOcr = false, enhanceImg = true, ocrArabic = true } = options || {};
  const ocrLang = ocrArabic ? 'eng+ara' : 'eng';
  const collectedTexts = [];

  for (let fi = 0; fi < files.length; fi++) {
    const file = files[fi];
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name);

    const basePct = (fi / files.length) * 100;
    const fileSpan = 100 / files.length;

    if (isPdf) {
      onStatus(`PDF: ${file.name}...`, Math.round(basePct));
      const pdfjsLib = await ensurePdfJs();
      const buffer = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
      const totalPages = pdf.numPages;

      for (let p = 1; p <= totalPages; p++) {
        const page = await pdf.getPage(p);
        const pageBase = basePct + ((p - 1) / totalPages) * fileSpan;
        const pageSpan = fileSpan / totalPages;
        let pageText = '';

        if (!forceOcr) {
          const content = await page.getTextContent();
          pageText = itemsToLines(content.items || []);
        }

        // If page is empty or looks scanned (very little text), automatically run OCR
        if (forceOcr || pageText.replace(/\s+/g, '').length < 25) {
          onStatus(`OCR ${file.name} (${p}/${totalPages})...`, Math.round(pageBase));
          const viewport = page.getViewport({ scale: 2.0 });
          const rawCanvas = document.createElement('canvas');
          rawCanvas.width = viewport.width;
          rawCanvas.height = viewport.height;
          await page.render({ canvasContext: rawCanvas.getContext('2d'), viewport }).promise;
          const readyCanvas = enhanceImg ? preprocessToCanvas(rawCanvas, true) : rawCanvas;
          const ocrText = await runOcrOnCanvas(readyCanvas, ocrLang, (pct) => {
            onStatus(`OCR ${file.name} (${p}/${totalPages}) — ${pct}%`, Math.round(pageBase + (pct / 100) * pageSpan));
          });
          pageText = ocrText;
        } else {
          onStatus(`${file.name} (${p}/${totalPages})`, Math.round(pageBase + pageSpan));
        }

        if (pageText.trim()) collectedTexts.push(pageText);
      }
    } else if (isImage) {
      onStatus(`OCR ${file.name}...`, Math.round(basePct));
      const img = await fileToImage(file);
      const canvas = preprocessToCanvas(img, enhanceImg);
      const text = await runOcrOnCanvas(canvas, ocrLang, (pct) => {
        onStatus(`OCR ${file.name} — ${pct}%`, Math.round(basePct + (pct / 100) * fileSpan));
      });
      if (text.trim()) collectedTexts.push(text);
    }
  }

  onStatus('Done!', 100);
  return collectedTexts.join('\n');
}
