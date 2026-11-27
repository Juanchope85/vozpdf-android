const LATAM_LANG_PREFIXES = [
  'es-mx', 'es-ar', 'es-co', 'es-cl', 'es-pe', 'es-ve',
  'es-ec', 'es-gt', 'es-uy', 'es-py', 'es-bo', 'es-cr',
  'es-cu', 'es-do', 'es-hn', 'es-ni', 'es-pa', 'es-pr',
  'es-sv', 'es-419', 'es-us',
  'spa-mex', 'spa-arg', 'spa-col', 'spa-chl', 'spa-per', 'spa-ven', 'spa-usa',
];

function normalizeLang(lang) {
  return (lang || '').toLowerCase().replace(/_/g, '-');
}

export function isLatamSpanish(voice) {
  const lang = normalizeLang(voice.lang);
  if (LATAM_LANG_PREFIXES.some((p) => lang.startsWith(p))) return true;
  const name = (voice.name || '').toLowerCase();
  return /es-mx|es-us|es-ar|es-co|es-cl|es-pe|mexico|argentina|colombia|chile|peru|venezuela|ecuador|guatemala|uruguay|paraguay|bolivia|costa rica|cuba|dominican|honduras|nicaragua|panama|puerto rico|el salvador|latino|us spanish/.test(
    name
  );
}

export function isSpanish(voice) {
  const lang = normalizeLang(voice.lang);
  const name = (voice.name || '').toLowerCase();
  return lang.startsWith('es') || lang.startsWith('spa') || /\b(spanish|español|espanol)\b/.test(name);
}

export function isNaturalEdgeVoice(voice) {
  const name = (voice.name || '').toLowerCase();
  return name.includes('natural') || name.includes('online');
}

export class TtsEngine {
  constructor({ onChunkStart, onStateChange, onVoicesLoaded, onFinished }) {
    this.nativeTts = window.Capacitor?.Plugins?.TextToSpeech || null;
    this.isNative = Boolean(this.nativeTts);
    this.synth = window.speechSynthesis || null;

    this.onChunkStart = onChunkStart;
    this.onStateChange = onStateChange;
    this.onVoicesLoaded = onVoicesLoaded;
    this.onFinished = onFinished;

    this.voices = [];
    this.selectedVoiceURI = null;
    this.rate = 1.0;
    this.pitch = 1.0;

    this.chunks = [];
    this.currentIndex = 0;
    this.state = 'idle'; // 'idle' | 'playing' | 'paused'
    this.playbackToken = 0;

    this.initVoices();
  }

  sortVoices(list) {
    return [...list].sort((a, b) => {
      const score = (v) => {
        let s = 0;
        if (isLatamSpanish(v)) s += 100;
        else if (isSpanish(v)) s += 50;
        if (isNaturalEdgeVoice(v)) s += 30;
        return s;
      };
      return score(b) - score(a) || (a.name || '').localeCompare(b.name || '');
    });
  }

  async initVoices() {
    if (this.isNative) {
      await this.loadNativeVoicesWithRetry();
      return;
    }

    if (!this.synth) return;

    const load = () => {
      const list = this.synth.getVoices() || [];
      if (list.length > 0) {
        this.voices = this.sortVoices(list);
        if (this.onVoicesLoaded) {
          this.onVoicesLoaded(this.voices);
        }
      }
    };

    load();
    if ('onvoiceschanged' in this.synth) {
      this.synth.onvoiceschanged = load;
    }
    setTimeout(load, 350);
  }

  async loadNativeVoicesWithRetry() {
    const delays = [0, 600, 1400, 2500];
    for (const delay of delays) {
      if (delay > 0) {
        await new Promise((r) => setTimeout(r, delay));
      }
      try {
        const res = await this.nativeTts.getSupportedVoices();
        const raw = (res?.voices || []).map((v, idx) => ({
          ...v,
          lang: normalizeLang(v.lang) || 'es-MX',
          voiceURI: v.voiceURI || `${v.name || 'Voz'}::${v.lang || 'es'}::${idx}`,
          _nativeIndex: idx,
        }));
        if (raw.length > 0) {
          this.voices = this.sortVoices(raw);
          if (this.onVoicesLoaded) this.onVoicesLoaded(this.voices);
          return;
        }
      } catch (err) {
        console.warn('Reintento de voces Android:', err);
      }
    }

    // Respaldo: si Android no listó voces individuales, ofrecer perfiles de idioma del sistema
    if (this.voices.length === 0) {
      this.voices = [
        { name: 'Voz del sistema — México', lang: 'es-MX', voiceURI: 'sys::es-MX' },
        { name: 'Voz del sistema — EE.UU. Latino', lang: 'es-US', voiceURI: 'sys::es-US' },
        { name: 'Voz del sistema — Argentina', lang: 'es-AR', voiceURI: 'sys::es-AR' },
        { name: 'Voz del sistema — Colombia', lang: 'es-CO', voiceURI: 'sys::es-CO' },
        { name: 'Voz del sistema — España', lang: 'es-ES', voiceURI: 'sys::es-ES' },
      ];
      if (this.onVoicesLoaded) this.onVoicesLoaded(this.voices);
    }
  }

  async refreshVoices() {
    if (this.isNative) {
      this.voices = [];
      await this.loadNativeVoicesWithRetry();
    } else if (this.synth) {
      const list = this.synth.getVoices() || [];
      this.voices = this.sortVoices(list);
      if (this.onVoicesLoaded) this.onVoicesLoaded(this.voices);
    }
  }

  hasNaturalEdgeVoices() {
    if (this.isNative) return true;
    return this.voices.some((v) => isNaturalEdgeVoice(v) && isSpanish(v));
  }

  getFilteredVoices(filterMode) {
    if (!this.voices.length) return [];
    if (filterMode === 'latam') {
      const latam = this.voices.filter(isLatamSpanish);
      if (latam.length > 0) return latam;
      const es = this.voices.filter(isSpanish);
      return es.length > 0 ? es : this.voices;
    }
    if (filterMode === 'es') {
      const es = this.voices.filter(isSpanish);
      return es.length > 0 ? es : this.voices;
    }
    return this.voices;
  }

  getSelectedVoice() {
    if (!this.voices.length) return null;
    if (this.selectedVoiceURI) {
      const found = this.voices.find((v) => v.voiceURI === this.selectedVoiceURI);
      if (found) return found;
    }
    return this.voices[0];
  }

  setVoice(voiceURI) {
    this.selectedVoiceURI = voiceURI;
    if (this.state === 'playing') {
      this.speakCurrent();
    }
  }

  setRate(rate) {
    this.rate = Number(rate);
    if (this.state === 'playing') {
      this.speakCurrent();
    }
  }

  setPitch(pitch) {
    this.pitch = Number(pitch);
    if (this.state === 'playing') {
      this.speakCurrent();
    }
  }

  setChunks(chunks) {
    this.stop();
    this.chunks = chunks || [];
    this.currentIndex = 0;
  }

  playFrom(index) {
    if (!this.chunks.length) return;
    const clamped = Math.max(0, Math.min(index, this.chunks.length - 1));
    this.currentIndex = clamped;
    this.setState('playing');
    this.speakCurrent();
  }

  togglePlayPause() {
    if (!this.chunks.length) return;
    if (this.state === 'playing') {
      this.pause();
    } else if (this.state === 'paused') {
      this.resume();
    } else {
      this.playFrom(this.currentIndex);
    }
  }

  cancelAudio() {
    if (this.isNative) {
      this.nativeTts.stop().catch(() => {});
    } else if (this.synth) {
      this.synth.cancel();
    }
  }

  pause() {
    if (this.state !== 'playing') return;
    this.playbackToken++;
    this.cancelAudio();
    this.setState('paused');
  }

  resume() {
    if (this.state !== 'paused') return;
    this.setState('playing');
    this.speakCurrent();
  }

  stop() {
    this.playbackToken++;
    this.cancelAudio();
    this.setState('idle');
  }

  next() {
    if (!this.chunks.length) return;
    if (this.currentIndex < this.chunks.length - 1) {
      this.playFrom(this.currentIndex + 1);
    }
  }

  prev() {
    if (!this.chunks.length) return;
    if (this.currentIndex > 0) {
      this.playFrom(this.currentIndex - 1);
    }
  }

  async testVoice(sampleText = 'Hola, esta es una prueba de lectura en voz alta para tus documentos PDF.') {
    this.playbackToken++;
    this.cancelAudio();
    if (this.state === 'playing') {
      this.setState('paused');
    }

    const voice = this.getSelectedVoice();
    if (this.isNative) {
      try {
        await this.nativeTts.speak({
          text: sampleText,
          lang: voice?.lang || 'es-MX',
          rate: this.rate,
          pitch: this.pitch,
          volume: 1.0,
          ...(typeof voice?._nativeIndex === 'number' ? { voice: voice._nativeIndex } : {}),
        });
      } catch {
        // Ignorar cancelación
      }
      return;
    }

    if (!this.synth) return;
    const utter = new SpeechSynthesisUtterance(sampleText);
    if (voice) {
      utter.voice = voice;
      utter.lang = voice.lang;
    }
    utter.rate = this.rate;
    utter.pitch = this.pitch;
    this.synth.speak(utter);
  }

  async speakCurrent() {
    if (this.currentIndex < 0 || this.currentIndex >= this.chunks.length) {
      this.setState('idle');
      if (this.onFinished) this.onFinished();
      return;
    }

    const token = ++this.playbackToken;
    this.cancelAudio();

    const chunk = this.chunks[this.currentIndex];
    if (this.onChunkStart) {
      this.onChunkStart(chunk, this.currentIndex);
    }

    const voice = this.getSelectedVoice();

    if (this.isNative) {
      try {
        await this.nativeTts.speak({
          text: chunk.text,
          lang: voice?.lang || 'es-MX',
          rate: this.rate,
          pitch: this.pitch,
          volume: 1.0,
          ...(typeof voice?._nativeIndex === 'number' ? { voice: voice._nativeIndex } : {}),
        });
        if (token !== this.playbackToken || this.state !== 'playing') return;
        if (this.currentIndex + 1 < this.chunks.length) {
          this.currentIndex++;
          this.speakCurrent();
        } else {
          this.setState('idle');
          if (this.onFinished) this.onFinished();
        }
      } catch {
        if (token !== this.playbackToken) return;
        if (this.state === 'playing' && this.currentIndex + 1 < this.chunks.length) {
          this.currentIndex++;
          this.speakCurrent();
        } else {
          this.setState('idle');
        }
      }
      return;
    }

    if (!this.synth) {
      this.setState('idle');
      return;
    }

    const utter = new SpeechSynthesisUtterance(chunk.text);
    if (voice) {
      utter.voice = voice;
      utter.lang = voice.lang;
    }
    utter.rate = this.rate;
    utter.pitch = this.pitch;

    utter.onend = () => {
      if (token !== this.playbackToken || this.state !== 'playing') return;
      if (this.currentIndex + 1 < this.chunks.length) {
        this.currentIndex++;
        this.speakCurrent();
      } else {
        this.setState('idle');
        if (this.onFinished) this.onFinished();
      }
    };

    utter.onerror = (err) => {
      if (token !== this.playbackToken) return;
      if (err.error === 'interrupted' || err.error === 'canceled') return;
      if (this.state === 'playing' && this.currentIndex + 1 < this.chunks.length) {
        this.currentIndex++;
        this.speakCurrent();
      } else {
        this.setState('idle');
      }
    };

    this.synth.speak(utter);
  }

  setState(newState) {
    this.state = newState;
    if (this.onStateChange) {
      this.onStateChange(newState);
    }
  }
}
