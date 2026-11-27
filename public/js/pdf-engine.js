import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  '../vendor/pdfjs/pdf.worker.min.mjs',
  import.meta.url
).href;

/**
 * Extrae y agrupa los elementos de texto de una página PDF en chunks (oraciones/frases)
 * con sus rectángulos exactos en coordenadas PDF (escala 1).
 */
function buildPageChunks(textItems, pageNumber, startChunkIndex) {
  const rawItems = [];
  for (const item of textItems) {
    const str = item.str;
    if (!str || !str.trim()) continue;
    const tx = item.transform[4];
    const ty = item.transform[5];
    const fontH = Math.hypot(item.transform[2], item.transform[3]) || item.height || 12;
    const width = Math.max(item.width || 0, 2);
    rawItems.push({
      str,
      x: tx,
      y: ty,
      w: width,
      h: fontH,
      hasEOL: Boolean(item.hasEOL),
    });
  }

  if (rawItems.length === 0) return [];

  // Ordenar de arriba hacia abajo (y descendente) y luego izquierda a derecha (x ascendente)
  rawItems.sort((a, b) => {
    const yDiff = b.y - a.y;
    const tol = Math.min(a.h, b.h) * 0.45;
    if (Math.abs(yDiff) > tol) return yDiff;
    return a.x - b.x;
  });

  // Agrupar en líneas visuales
  const lines = [];
  let currentLine = [rawItems[0]];
  for (let i = 1; i < rawItems.length; i++) {
    const prev = currentLine[currentLine.length - 1];
    const curr = rawItems[i];
    const tol = Math.max(prev.h, curr.h) * 0.5;
    if (Math.abs(prev.y - curr.y) <= tol) {
      currentLine.push(curr);
    } else {
      lines.push(currentLine);
      currentLine = [curr];
    }
  }
  lines.push(currentLine);

  // Construir tokens por línea con su bounding box
  const lineEntries = lines.map((items) => {
    items.sort((a, b) => a.x - b.x);
    let text = '';
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let avgH = 0;

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (i > 0) {
        const prev = items[i - 1];
        const gap = it.x - (prev.x + prev.w);
        if (gap > it.h * 0.18 && !text.endsWith(' ') && !it.str.startsWith(' ')) {
          text += ' ';
        }
      }
      text += it.str;
      minX = Math.min(minX, it.x);
      maxX = Math.max(maxX, it.x + it.w);
      minY = Math.min(minY, it.y - it.h * 0.2);
      maxY = Math.max(maxY, it.y + it.h * 0.95);
      avgH += it.h;
    }

    avgH /= items.length;
    return {
      text: text.replace(/\s+/g, ' ').trim(),
      rect: { x1: minX, y1: minY, x2: maxX, y2: maxY },
      h: avgH,
      y: items[0].y,
    };
  }).filter((l) => l.text.length > 0);

  // Agrupar líneas en oraciones / chunks manejables para TTS (máx ~210 caracteres)
  const chunks = [];
  let bufText = '';
  let bufRects = [];
  let prevLine = null;

  const flushChunk = () => {
    const clean = bufText.replace(/\s+/g, ' ').trim();
    if (clean.length > 0) {
      chunks.push({
        index: startChunkIndex + chunks.length,
        pageNumber,
        text: clean,
        rects: bufRects,
      });
    }
    bufText = '';
    bufRects = [];
  };

  for (const line of lineEntries) {
    // Si hay un salto vertical grande respecto a la línea anterior, cerrar párrafo/título
    if (prevLine) {
      const verticalGap = prevLine.y - line.y;
      if (verticalGap > Math.max(prevLine.h, line.h) * 1.85 && bufText.length > 0) {
        flushChunk();
      }
    }

    // Dividir la línea por oraciones si contiene puntuación fuerte interna
    const parts = splitLineIntoSentences(line.text);
    for (let p = 0; p < parts.length; p++) {
      const part = parts[p];
      if (!part) continue;

      // Manejo de palabra cortada con guion al final de la línea anterior
      if (bufText.endsWith('-') && /^[a-záéíóúñü]/i.test(part)) {
        bufText = bufText.slice(0, -1) + part;
      } else {
        bufText = bufText ? `${bufText} ${part}` : part;
      }

      // Asociar el rectángulo de esta línea al chunk actual
      if (bufRects.length === 0 || bufRects[bufRects.length - 1] !== line.rect) {
        bufRects.push(line.rect);
      }

      const endsWithSentence = /[.!?…]["»”)]*$/.test(part);
      const isLongClause = bufText.length >= 190 && /[,;:]["»”)]*$/.test(part);
      const isTooLong = bufText.length >= 240;

      if (endsWithSentence || isLongClause || isTooLong) {
        flushChunk();
      }
    }

    prevLine = line;
  }

  flushChunk();
  return chunks;
}

function splitLineIntoSentences(text) {
  // Divide tras . ! ? … seguido de espacio, preservando el signo
  const result = [];
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    current += ch;
    if ((ch === '.' || ch === '!' || ch === '?' || ch === '…') && text[i + 1] === ' ') {
      // Evitar cortar en abreviaturas cortas comunes o números tipo "1."
      const trimmed = current.trim();
      const isAbbrev = /\b(Sr|Sra|Dr|Dra|Ing|Lic|Prof|Art|Cap|No|Nro|etc|pág|págs|ej|vs)\.$/.test(trimmed);
      if (!isAbbrev && trimmed.length > 3) {
        result.push(trimmed);
        current = '';
      }
    }
  }
  if (current.trim()) result.push(current.trim());
  return result;
}

export class PdfDocumentEngine {
  constructor({ pagesContainer, onPageVisible, onSelectChunk }) {
    this.pagesContainer = pagesContainer;
    this.onPageVisible = onPageVisible;
    this.onSelectChunk = onSelectChunk;

    this.pdfDoc = null;
    this.scale = 1.0;
    this.autoFit = true;
    this.pages = []; // { pageNumber, pageProxy, baseViewport, wrapper, canvas, overlay, renderedScale }
    this.chunks = []; // Lista plana de todos los chunks del documento
    this.observer = null;
    this.activeChunkIndex = -1;
  }

  async loadFromFile(file, onProgress) {
    const buffer = await file.arrayBuffer();
    return this.loadFromBuffer(buffer, onProgress);
  }

  async loadFromBuffer(buffer, onProgress) {
    this.destroy();

    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
    this.pdfDoc = await loadingTask.promise;
    const total = this.pdfDoc.numPages;

    this.pages = [];
    this.chunks = [];
    this.pagesContainer.innerHTML = '';

    for (let pageNum = 1; pageNum <= total; pageNum++) {
      if (onProgress) onProgress(pageNum, total);
      const pageProxy = await this.pdfDoc.getPage(pageNum);
      const baseViewport = pageProxy.getViewport({ scale: 1 });
      const textContent = await pageProxy.getTextContent();

      const pageChunks = buildPageChunks(textContent.items, pageNum, this.chunks.length);
      this.chunks.push(...pageChunks);

      const wrapper = document.createElement('div');
      wrapper.className = 'pdf-page-wrapper';
      wrapper.dataset.pageNumber = String(pageNum);

      const canvas = document.createElement('canvas');
      canvas.className = 'pdf-canvas';

      const overlay = document.createElement('div');
      overlay.className = 'pdf-text-overlay';

      const badge = document.createElement('div');
      badge.className = 'page-number-badge';
      badge.textContent = `Página ${pageNum}`;

      wrapper.appendChild(canvas);
      wrapper.appendChild(overlay);
      wrapper.appendChild(badge);
      this.pagesContainer.appendChild(wrapper);

      this.pages.push({
        pageNumber: pageNum,
        pageProxy,
        baseViewport,
        wrapper,
        canvas,
        overlay,
        chunks: pageChunks,
        renderedScale: null,
        rendering: false,
      });
    }

    if (this.autoFit && this.pages.length > 0) {
      this.scale = this.getFitWidthScale();
    }
    this.applyScaleDimensions();
    this.setupObserver();

    return {
      numPages: total,
      numChunks: this.chunks.length,
    };
  }

  applyScaleDimensions() {
    for (const p of this.pages) {
      const vp = p.pageProxy.getViewport({ scale: this.scale });
      p.wrapper.style.width = `${vp.width}px`;
      p.wrapper.style.height = `${vp.height}px`;
      p.renderedScale = null;
    }
  }

  setupObserver() {
    if (this.observer) this.observer.disconnect();

    this.observer = new IntersectionObserver(
      (entries) => {
        let mostVisible = null;
        let maxRatio = 0;

        for (const entry of entries) {
          const pageNum = Number(entry.target.dataset.pageNumber);
          const pageObj = this.pages[pageNum - 1];
          if (!pageObj) continue;

          if (entry.isIntersecting) {
            this.renderPage(pageObj);
            if (entry.intersectionRatio > maxRatio) {
              maxRatio = entry.intersectionRatio;
              mostVisible = pageNum;
            }
          }
        }

        if (mostVisible && this.onPageVisible) {
          this.onPageVisible(mostVisible);
        }
      },
      {
        root: this.pagesContainer.parentElement,
        rootMargin: '400px 0px',
        threshold: [0.05, 0.25, 0.5, 0.75],
      }
    );

    for (const p of this.pages) {
      this.observer.observe(p.wrapper);
    }
  }

  async renderPage(pageObj) {
    if (pageObj.rendering || pageObj.renderedScale === this.scale) return;
    pageObj.rendering = true;

    try {
      const targetScale = this.scale;
      const viewport = pageObj.pageProxy.getViewport({ scale: targetScale });
      const dpr = window.devicePixelRatio || 1;

      const canvas = pageObj.canvas;
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;

      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      await pageObj.pageProxy.render({
        canvasContext: ctx,
        viewport,
      }).promise;

      this.renderOverlayForPage(pageObj, viewport);
      pageObj.renderedScale = targetScale;
    } finally {
      pageObj.rendering = false;
    }
  }

  renderOverlayForPage(pageObj, viewport) {
    const overlay = pageObj.overlay;
    overlay.innerHTML = '';

    for (const chunk of pageObj.chunks) {
      for (const rect of chunk.rects) {
        const [vx1, vy1, vx2, vy2] = viewport.convertToViewportRectangle([
          rect.x1,
          rect.y1,
          rect.x2,
          rect.y2,
        ]);

        const left = Math.min(vx1, vx2);
        const top = Math.min(vy1, vy2);
        const width = Math.max(Math.abs(vx2 - vx1), 6);
        const height = Math.max(Math.abs(vy2 - vy1), 10);

        const box = document.createElement('div');
        box.className = 'chunk-hitbox';
        if (chunk.index === this.activeChunkIndex) {
          box.classList.add('active-reading');
        }
        box.dataset.chunkIndex = String(chunk.index);
        box.style.left = `${left}px`;
        box.style.top = `${top}px`;
        box.style.width = `${width}px`;
        box.style.height = `${height}px`;
        box.title = 'Clic para leer desde aquí';

        box.addEventListener('mouseenter', () => {
          this.setHoverChunk(chunk.index, true);
        });
        box.addEventListener('mouseleave', () => {
          this.setHoverChunk(chunk.index, false);
        });
        box.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.onSelectChunk) {
            this.onSelectChunk(chunk.index);
          }
        });

        overlay.appendChild(box);
      }
    }
  }

  setHoverChunk(chunkIndex, isHover) {
    const boxes = this.pagesContainer.querySelectorAll(
      `.chunk-hitbox[data-chunk-index="${chunkIndex}"]`
    );
    boxes.forEach((b) => b.classList.toggle('hover-reading', isHover));
  }

  highlightChunk(chunkIndex, autoScroll = true) {
    // Limpiar anterior
    const prevBoxes = this.pagesContainer.querySelectorAll('.chunk-hitbox.active-reading');
    prevBoxes.forEach((b) => b.classList.remove('active-reading'));

    this.activeChunkIndex = chunkIndex;
    if (chunkIndex < 0 || chunkIndex >= this.chunks.length) return;

    const chunk = this.chunks[chunkIndex];
    const pageObj = this.pages[chunk.pageNumber - 1];
    if (!pageObj) return;

    // Asegurar que la página esté renderizada si estaba fuera de vista
    if (pageObj.renderedScale !== this.scale) {
      this.renderPage(pageObj).then(() => {
        this.applyActiveHighlight(chunkIndex, autoScroll, pageObj);
      });
    } else {
      this.applyActiveHighlight(chunkIndex, autoScroll, pageObj);
    }
  }

  applyActiveHighlight(chunkIndex, autoScroll, pageObj) {
    const boxes = this.pagesContainer.querySelectorAll(
      `.chunk-hitbox[data-chunk-index="${chunkIndex}"]`
    );
    boxes.forEach((b) => b.classList.add('active-reading'));

    if (autoScroll) {
      if (boxes.length > 0) {
        boxes[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (pageObj) {
        pageObj.wrapper.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }

  async setZoom(newScale) {
    const clamped = Math.min(2.75, Math.max(0.5, Number(newScale.toFixed(2))));
    if (clamped === this.scale) return this.scale;
    this.scale = clamped;
    this.applyScaleDimensions();

    // Re-renderizar páginas visibles inmediatamente
    const container = this.pagesContainer.parentElement;
    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;

    for (const p of this.pages) {
      const top = p.wrapper.offsetTop;
      const bottom = top + p.wrapper.offsetHeight;
      if (bottom >= viewTop - 300 && top <= viewBottom + 300) {
        this.renderPage(p);
      }
    }
    return this.scale;
  }

  getFitWidthScale() {
    if (!this.pages.length) return 1.0;
    const container = this.pagesContainer.parentElement;
    const isMobile = window.innerWidth <= 860;
    const margin = isMobile ? 16 : 48;
    const containerWidth = Math.max(200, container.clientWidth - margin);
    const maxPageWidth = Math.max(...this.pages.map((p) => p.baseViewport.width));
    return Math.min(2.5, Math.max(0.25, Number((containerWidth / maxPageWidth).toFixed(3))));
  }

  async fitToWidth() {
    if (!this.pages.length) return this.scale;
    this.autoFit = true;
    const fit = this.getFitWidthScale();
    return this.setZoom(fit);
  }

  scrollToPage(pageNumber) {
    const p = this.pages[pageNumber - 1];
    if (!p) return;
    p.wrapper.scrollIntoView({ behavior: 'smooth', block: 'start' });
    this.renderPage(p);
  }

  getFirstChunkOfPage(pageNumber) {
    return this.chunks.findIndex((c) => c.pageNumber === pageNumber);
  }

  destroy() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.pdfDoc) {
      this.pdfDoc.destroy();
      this.pdfDoc = null;
    }
    this.pages = [];
    this.chunks = [];
    this.activeChunkIndex = -1;
  }
}
