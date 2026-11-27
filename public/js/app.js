import { PdfDocumentEngine } from './pdf-engine.js';
import { TtsEngine, isNaturalEdgeVoice, isLatamSpanish } from './tts-engine.js';

const STORAGE_KEY = 'vozpdf_prefs_v1';

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function savePrefs(patch) {
  const current = loadPrefs();
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...current, ...patch }));
}

const els = {
  toggleSidebarBtn: document.getElementById('toggleSidebarBtn'),
  sidebar: document.getElementById('sidebar'),
  pdfFileInput: document.getElementById('pdfFileInput'),
  docTitle: document.getElementById('docTitle'),
  pageControls: document.getElementById('pageControls'),
  prevPageBtn: document.getElementById('prevPageBtn'),
  nextPageBtn: document.getElementById('nextPageBtn'),
  pageInput: document.getElementById('pageInput'),
  totalPages: document.getElementById('totalPages'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomLabel: document.getElementById('zoomLabel'),
  fitWidthBtn: document.getElementById('fitWidthBtn'),
  readFromPageBtn: document.getElementById('readFromPageBtn'),
  darkPageToggleBtn: document.getElementById('darkPageToggleBtn'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  closeSidebarBtn: document.getElementById('closeSidebarBtn'),
  openVoicePanelBtn: document.getElementById('openVoicePanelBtn'),

  edgeBanner: document.getElementById('edgeBanner'),
  closeEdgeBannerBtn: document.getElementById('closeEdgeBannerBtn'),

  voiceFilter: document.getElementById('voiceFilter'),
  voiceSelect: document.getElementById('voiceSelect'),
  voiceCount: document.getElementById('voiceCount'),
  testVoiceBtn: document.getElementById('testVoiceBtn'),
  refreshVoicesBtn: document.getElementById('refreshVoicesBtn'),
  voiceBadge: document.getElementById('voiceBadge'),

  rateRange: document.getElementById('rateRange'),
  rateValue: document.getElementById('rateValue'),
  presetBtns: document.querySelectorAll('.preset-btn'),
  pitchRange: document.getElementById('pitchRange'),
  pitchValue: document.getElementById('pitchValue'),
  autoScrollCheck: document.getElementById('autoScrollCheck'),

  pagesNavSection: document.getElementById('pagesNavSection'),
  pageList: document.getElementById('pageList'),

  viewerContainer: document.getElementById('viewerContainer'),
  emptyState: document.getElementById('emptyState'),
  dropZone: document.getElementById('dropZone'),
  loadingOverlay: document.getElementById('loadingOverlay'),
  loadingText: document.getElementById('loadingText'),
  pagesContainer: document.getElementById('pagesContainer'),

  playerBar: document.getElementById('playerBar'),
  statusDot: document.getElementById('statusDot'),
  playerStatusText: document.getElementById('playerStatusText'),
  playerProgressText: document.getElementById('playerProgressText'),
  currentSnippet: document.getElementById('currentSnippet'),
  prevChunkBtn: document.getElementById('prevChunkBtn'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  playIcon: document.getElementById('playIcon'),
  pauseIcon: document.getElementById('pauseIcon'),
  stopBtn: document.getElementById('stopBtn'),
  nextChunkBtn: document.getElementById('nextChunkBtn'),
};

let currentPage = 1;
let totalPagesCount = 0;

const prefs = loadPrefs();

// Detectar app nativa Android (Capacitor) para márgenes de barra de estado
if (window.Capacitor?.isNativePlatform?.()) {
  document.body.classList.add('is-native-android');
}

// En pantallas móviles, iniciar con la barra lateral colapsada
if (window.innerWidth <= 860) {
  els.sidebar.classList.add('collapsed');
}

// Tema oscuro por defecto para cuidar la vista
const initialTheme = prefs.theme || 'dark';
if (initialTheme === 'dark') {
  document.documentElement.setAttribute('data-theme', 'dark');
  els.themeToggleBtn.textContent = '☀️';
} else {
  document.documentElement.removeAttribute('data-theme');
  els.themeToggleBtn.textContent = '🌙';
}

// Modo hoja oscura nocturna (por defecto activo si está en tema oscuro)
let darkPdfPages = typeof prefs.darkPdfPages === 'boolean' ? prefs.darkPdfPages : initialTheme === 'dark';
function applyDarkPdfPages() {
  els.pagesContainer.classList.toggle('dark-pdf-pages', darkPdfPages);
  els.darkPageToggleBtn.classList.toggle('active-toggle', darkPdfPages);
}
applyDarkPdfPages();

const pdfEngine = new PdfDocumentEngine({
  pagesContainer: els.pagesContainer,
  onPageVisible: (pageNum) => {
    currentPage = pageNum;
    els.pageInput.value = String(pageNum);
    updateActivePageNav(pageNum);
  },
  onSelectChunk: (chunkIndex) => {
    ttsEngine.playFrom(chunkIndex);
  },
});

const ttsEngine = new TtsEngine({
  onVoicesLoaded: () => {
    populateVoiceSelect();
    checkEdgeBanner();
  },
  onChunkStart: (chunk, index) => {
    const autoScroll = els.autoScrollCheck.checked;
    pdfEngine.highlightChunk(index, autoScroll);
    els.currentSnippet.textContent = chunk.text;
    els.playerProgressText.textContent = `Página ${chunk.pageNumber} · Frase ${index + 1} de ${pdfEngine.chunks.length}`;
  },
  onStateChange: (state) => {
    updatePlayerUI(state);
  },
  onFinished: () => {
    els.playerStatusText.textContent = 'Lectura finalizada';
  },
});

function checkEdgeBanner() {
  if (sessionStorage.getItem('hide_edge_banner') === '1') return;
  const hasEdge = ttsEngine.hasNaturalEdgeVoices();
  els.edgeBanner.hidden = hasEdge;
}

function populateVoiceSelect() {
  const mode = els.voiceFilter.value;
  const filtered = ttsEngine.getFilteredVoices(mode);
  els.voiceSelect.innerHTML = '';
  els.voiceCount.textContent = String(filtered.length);

  if (filtered.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No se encontraron voces en este filtro';
    els.voiceSelect.appendChild(opt);
    els.voiceBadge.hidden = true;
    return;
  }

  for (const voice of filtered) {
    const opt = document.createElement('option');
    opt.value = voice.voiceURI;
    const isNat = isNaturalEdgeVoice(voice);
    const isLatam = isLatamSpanish(voice);
    const cleanName = voice.name
      .replace('Microsoft ', '')
      .replace(' Online (Natural)', ' ★');
    opt.textContent = `${cleanName} (${voice.lang})${isNat ? '' : ''}`;
    if (isLatam && isNat) {
      opt.dataset.recommended = 'true';
    }
    els.voiceSelect.appendChild(opt);
  }

  // Restaurar voz guardada si existe en la lista
  const savedURI = prefs.voiceURI;
  if (savedURI && filtered.some((v) => v.voiceURI === savedURI)) {
    els.voiceSelect.value = savedURI;
  } else {
    els.voiceSelect.selectedIndex = 0;
  }

  applySelectedVoice();
}

function applySelectedVoice() {
  const uri = els.voiceSelect.value;
  if (!uri) {
    els.voiceBadge.hidden = true;
    return;
  }
  ttsEngine.setVoice(uri);
  savePrefs({ voiceURI: uri });
  const voice = ttsEngine.getSelectedVoice();
  els.voiceBadge.hidden = !(voice && isNaturalEdgeVoice(voice));
}

function updatePlayerUI(state) {
  els.statusDot.className = `status-dot ${state}`;
  if (state === 'playing') {
    els.playerStatusText.textContent = 'Leyendo en voz alta';
    els.playIcon.hidden = true;
    els.pauseIcon.hidden = false;
  } else if (state === 'paused') {
    els.playerStatusText.textContent = 'En pausa';
    els.playIcon.hidden = false;
    els.pauseIcon.hidden = true;
  } else {
    els.playerStatusText.textContent = 'Listo para leer';
    els.playIcon.hidden = false;
    els.pauseIcon.hidden = true;
  }
}

function updateRateUI(rate) {
  const r = Number(rate);
  els.rateRange.value = String(r);
  els.rateValue.textContent = `${r.toFixed(2)}x`;
  els.presetBtns.forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.rate) === r);
  });
  ttsEngine.setRate(r);
  savePrefs({ rate: r });
}

function updatePitchUI(pitch) {
  const p = Number(pitch);
  els.pitchRange.value = String(p);
  let label = 'Natural';
  if (p < 0.9) label = 'Grave';
  else if (p > 1.1) label = 'Agudo';
  els.pitchValue.textContent = `${label} (${p.toFixed(2)})`;
  ttsEngine.setPitch(p);
  savePrefs({ pitch: p });
}

function buildPageList(total) {
  els.pageList.innerHTML = '';
  for (let i = 1; i <= total; i++) {
    const btn = document.createElement('button');
    btn.className = 'page-nav-item';
    btn.dataset.page = String(i);
    btn.textContent = `Página ${i}`;
    btn.addEventListener('click', () => {
      pdfEngine.scrollToPage(i);
    });
    els.pageList.appendChild(btn);
  }
  updateActivePageNav(1);
}

function updateActivePageNav(pageNum) {
  const items = els.pageList.querySelectorAll('.page-nav-item');
  items.forEach((item) => {
    item.classList.toggle('active', Number(item.dataset.page) === pageNum);
  });
}

async function openPdfFile(file) {
  if (!file || (!file.type.includes('pdf') && !file.name.toLowerCase().endsWith('.pdf'))) {
    alert('Por favor selecciona un archivo PDF válido.');
    return;
  }

  ttsEngine.stop();
  els.emptyState.hidden = true;
  els.pagesContainer.hidden = true;
  els.loadingOverlay.hidden = false;
  els.loadingText.textContent = 'Abriendo documento PDF...';

  try {
    const info = await pdfEngine.loadFromFile(file, (curr, total) => {
      els.loadingText.textContent = `Analizando texto del documento: página ${curr} de ${total}...`;
    });

    totalPagesCount = info.numPages;
    currentPage = 1;

    els.docTitle.textContent = file.name;
    els.docTitle.title = file.name;
    els.totalPages.textContent = String(info.numPages);
    els.pageInput.max = String(info.numPages);
    els.pageInput.value = '1';
    els.zoomLabel.textContent = `${Math.round(pdfEngine.scale * 100)}%`;

    els.pageControls.hidden = false;
    els.readFromPageBtn.hidden = false;
    els.pagesNavSection.hidden = false;
    els.playerBar.hidden = false;

    buildPageList(info.numPages);
    ttsEngine.setChunks(pdfEngine.chunks);

    els.loadingOverlay.hidden = true;
    els.pagesContainer.hidden = false;

    // Reajustar al ancho exacto ya con el contenedor visible
    if (pdfEngine.autoFit) {
      const s = await pdfEngine.fitToWidth();
      els.zoomLabel.textContent = `${Math.round(s * 100)}%`;
    }

    if (info.numChunks === 0) {
      els.currentSnippet.textContent =
        'Este PDF parece ser una imagen escaneada sin capa de texto seleccionable.';
    } else {
      els.currentSnippet.textContent =
        'Haz clic en cualquier párrafo o frase del documento para empezar a leer desde ese punto.';
      els.playerProgressText.textContent = `${info.numChunks} frases detectadas`;
    }
  } catch (err) {
    console.error('Error al cargar PDF:', err);
    els.loadingOverlay.hidden = true;
    els.emptyState.hidden = false;
    alert(`No se pudo abrir el PDF.\n\nDetalle: ${err?.message || err}`);
  }
}

// Restaurar preferencias iniciales
if (prefs.voiceFilter) els.voiceFilter.value = prefs.voiceFilter;
updateRateUI(prefs.rate || 1.0);
updatePitchUI(prefs.pitch || 1.0);
if (typeof prefs.autoScroll === 'boolean') {
  els.autoScrollCheck.checked = prefs.autoScroll;
}

// Eventos de UI
els.toggleSidebarBtn.addEventListener('click', () => {
  els.sidebar.classList.toggle('collapsed');
});

els.closeSidebarBtn?.addEventListener('click', () => {
  els.sidebar.classList.add('collapsed');
});

els.openVoicePanelBtn?.addEventListener('click', () => {
  els.sidebar.classList.toggle('collapsed');
});

els.darkPageToggleBtn?.addEventListener('click', () => {
  darkPdfPages = !darkPdfPages;
  applyDarkPdfPages();
  savePrefs({ darkPdfPages });
});

els.themeToggleBtn.addEventListener('click', () => {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  if (isDark) {
    document.documentElement.removeAttribute('data-theme');
    els.themeToggleBtn.textContent = '🌙';
    savePrefs({ theme: 'light' });
  } else {
    document.documentElement.setAttribute('data-theme', 'dark');
    els.themeToggleBtn.textContent = '☀️';
    savePrefs({ theme: 'dark' });
  }
});

els.closeEdgeBannerBtn.addEventListener('click', () => {
  els.edgeBanner.hidden = true;
  sessionStorage.setItem('hide_edge_banner', '1');
});

els.pdfFileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) openPdfFile(file);
  e.target.value = '';
});

// Drag & drop en toda la ventana
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropZone?.classList.add('drag-over');
});

window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) {
    els.dropZone?.classList.remove('drag-over');
  }
});

window.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropZone?.classList.remove('drag-over');
  const file = e.dataTransfer?.files?.[0];
  if (file) openPdfFile(file);
});

// Navegación y Zoom
els.prevPageBtn.addEventListener('click', () => {
  if (currentPage > 1) pdfEngine.scrollToPage(currentPage - 1);
});

els.nextPageBtn.addEventListener('click', () => {
  if (currentPage < totalPagesCount) pdfEngine.scrollToPage(currentPage + 1);
});

els.pageInput.addEventListener('change', () => {
  const target = Math.max(1, Math.min(totalPagesCount, Number(els.pageInput.value) || 1));
  pdfEngine.scrollToPage(target);
});

els.zoomInBtn.addEventListener('click', async () => {
  pdfEngine.autoFit = false;
  const s = await pdfEngine.setZoom(pdfEngine.scale + 0.15);
  els.zoomLabel.textContent = `${Math.round(s * 100)}%`;
});

els.zoomOutBtn.addEventListener('click', async () => {
  pdfEngine.autoFit = false;
  const s = await pdfEngine.setZoom(pdfEngine.scale - 0.15);
  els.zoomLabel.textContent = `${Math.round(s * 100)}%`;
});

els.fitWidthBtn.addEventListener('click', async () => {
  const s = await pdfEngine.fitToWidth();
  els.zoomLabel.textContent = `${Math.round(s * 100)}%`;
});

// Reajustar automáticamente al rotar la pantalla o redimensionar (celular/tablet)
let resizeTimer = null;
const handleScreenResize = () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(async () => {
    if (totalPagesCount > 0 && pdfEngine.autoFit) {
      const s = await pdfEngine.fitToWidth();
      els.zoomLabel.textContent = `${Math.round(s * 100)}%`;
    }
  }, 180);
};
window.addEventListener('resize', handleScreenResize);
window.addEventListener('orientationchange', handleScreenResize);

els.readFromPageBtn.addEventListener('click', () => {
  const idx = pdfEngine.getFirstChunkOfPage(currentPage);
  if (idx >= 0) {
    ttsEngine.playFrom(idx);
  }
});

// Voz, velocidad y tono
els.voiceFilter.addEventListener('change', () => {
  savePrefs({ voiceFilter: els.voiceFilter.value });
  populateVoiceSelect();
});

els.voiceSelect.addEventListener('change', applySelectedVoice);

els.testVoiceBtn.addEventListener('click', () => {
  ttsEngine.testVoice();
});

els.refreshVoicesBtn?.addEventListener('click', async () => {
  els.refreshVoicesBtn.disabled = true;
  await ttsEngine.refreshVoices();
  els.refreshVoicesBtn.disabled = false;
});

els.rateRange.addEventListener('input', (e) => updateRateUI(e.target.value));
els.presetBtns.forEach((btn) => {
  btn.addEventListener('click', () => updateRateUI(btn.dataset.rate));
});

els.pitchRange.addEventListener('input', (e) => updatePitchUI(e.target.value));

els.autoScrollCheck.addEventListener('change', (e) => {
  savePrefs({ autoScroll: e.target.checked });
});

// Controles del reproductor
els.playPauseBtn.addEventListener('click', () => ttsEngine.togglePlayPause());
els.stopBtn.addEventListener('click', () => {
  ttsEngine.stop();
  pdfEngine.highlightChunk(-1, false);
});
els.prevChunkBtn.addEventListener('click', () => ttsEngine.prev());
els.nextChunkBtn.addEventListener('click', () => ttsEngine.next());

// Atajos de teclado
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (!totalPagesCount) return;

  if (e.code === 'Space') {
    e.preventDefault();
    ttsEngine.togglePlayPause();
  } else if (e.code === 'ArrowLeft') {
    e.preventDefault();
    ttsEngine.prev();
  } else if (e.code === 'ArrowRight') {
    e.preventDefault();
    ttsEngine.next();
  }
});
