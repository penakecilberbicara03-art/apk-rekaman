import { StudioAudioEngine } from './audioEngine.js';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function formatTime(sec) {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, '0');
  return `${String(mins).padStart(2, '0')}:${rem}`;
}

function buildPianoKeys(baseOctave, octaveCount) {
  const totalSemitones = octaveCount === 2 ? 24 : 13; // 2 octaves (24) or 1 octave + top C (13)
  const whites = [];
  const blacks = [];
  let whiteIndex = 0;

  for (let i = 0; i < totalSemitones; i++) {
    const semitone = i % 12;
    const octave = baseOctave + Math.floor(i / 12);
    const noteName = NOTE_NAMES[semitone];
    const fullNote = `${noteName}${octave}`;
    const isBlack = noteName.includes('#');
    if (!isBlack) {
      whites.push({ note: fullNote, label: fullNote, whiteIndex });
      whiteIndex++;
    } else {
      blacks.push({ note: fullNote, label: noteName, afterWhiteIndex: whiteIndex - 1 });
    }
  }
  return { whites, blacks, whiteCount: whiteIndex };
}

function drawWaveform(canvas, peaks, color = '#f59e0b') {
  if (!canvas || !peaks || peaks.length === 0) return;
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 260;
  const height = canvas.clientHeight || 44;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  const barW = Math.max(2, width / peaks.length - 1.5);
  const gap = (width - barW * peaks.length) / Math.max(1, peaks.length - 1);
  const midY = height / 2;

  ctx.fillStyle = color;
  peaks.forEach((peak, idx) => {
    const barH = Math.max(3, peak * (height - 6));
    const x = idx * (barW + gap);
    const y = midY - barH / 2;
    ctx.beginPath();
    ctx.roundRect(x, y, barW, barH, 1.5);
    ctx.fill();
  });
}

export function initStudio(rootEl) {
  const engine = new StudioAudioEngine();

  const state = {
    activeTab: 'drum', // 'drum' | 'piano' | 'record_fx'
    pianoOctave: 4,
    pianoOctaves: 1, // 1 or 2
    errorMsg: '',
    micReady: false,
    recElapsedSec: 0,
    exportOpen: false,
    exportDurationSec: 8,
    exportElapsedSec: 0,
    exportResult: null,
  };

  let recTimerInterval = null;
  let micMeterRaf = null;
  let exportProgressInterval = null;
  const activePointers = new Map(); // pointerId -> { note, el }

  // ---- Build Static Studio Shell ----
  rootEl.innerHTML = `
    <div class="min-h-screen bg-[#0f131a] text-slate-100 flex flex-col">
      <!-- Compact Sticky Top Bar -->
      <header class="sticky top-0 z-30 h-12 bg-[#0f131a]/95 backdrop-blur-md border-b border-[#273142] px-4 flex items-center justify-between gap-4">
        <div class="flex items-center gap-2.5 min-w-0">
          <svg class="w-5 h-5 text-amber-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 18V5l12-2v13"></path>
            <circle cx="6" cy="18" r="3"></circle>
            <circle cx="18" cy="16" r="3"></circle>
          </svg>
          <span class="font-semibold text-sm sm:text-base tracking-tight text-slate-100 whitespace-nowrap truncate">Mini Sketchpad Studio</span>
        </div>

        <div class="flex items-center gap-3 shrink-0">
          <div class="hidden sm:flex items-center gap-1.5 text-xs text-slate-400 font-mono-tabular">
            <span>Bar</span>
            <span id="hdr-barbeat" class="text-slate-100 font-semibold">1.1</span>
            <span aria-hidden="true">·</span>
            <span id="hdr-bpm" class="text-amber-400 font-semibold">116 BPM</span>
          </div>
          <button id="btn-open-export" type="button" class="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 active:scale-[0.98] text-slate-950 font-semibold text-xs sm:text-sm transition-all whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer">
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
              <polyline points="7 10 12 15 17 10"></polyline>
              <line x1="12" y1="15" x2="12" y2="3"></line>
            </svg>
            <span>Export Demo</span>
          </button>
        </div>
      </header>

      <!-- Friendly Error Banner -->
      <div id="error-banner" class="hidden mx-4 mt-3 p-3.5 rounded-xl bg-red-950/80 border border-red-700/70 text-red-100 text-sm flex items-start justify-between gap-3" role="alert">
        <div class="flex items-start gap-2.5">
          <svg class="w-5 h-5 text-red-400 shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"></circle>
            <line x1="12" y1="8" x2="12" y2="12"></line>
            <line x1="12" y1="16" x2="12.01" y2="16"></line>
          </svg>
          <p id="error-text" class="leading-snug"></p>
        </div>
        <button id="btn-dismiss-error" type="button" class="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-red-300 hover:bg-red-900/60 shrink-0 cursor-pointer" aria-label="Tutup pesan">
          ✕
        </button>
      </div>

      <!-- Main Studio Workspace -->
      <main class="flex-1 w-full max-w-7xl mx-auto px-3 sm:px-6 pt-3 pb-24 lg:pb-8 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        
        <!-- Left Column: Transport + 4-Track Mixer -->
        <section class="lg:col-span-5 flex flex-col gap-4">
          
          <!-- Transport & Tempo Deck -->
          <div class="bg-[#161c26] border border-[#273142] rounded-2xl p-4 flex flex-col gap-3.5">
            <!-- Primary Transport Buttons -->
            <div class="grid grid-cols-3 gap-2.5">
              <button id="btn-play" type="button" class="min-h-[54px] rounded-xl bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-slate-100 font-semibold text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer whitespace-nowrap">
                <svg id="icon-play" class="w-5 h-5 text-amber-400" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
                <span id="label-play">Play</span>
              </button>

              <button id="btn-stop" type="button" class="min-h-[54px] rounded-xl bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-slate-200 font-semibold text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer whitespace-nowrap">
                <svg class="w-4 h-4 text-slate-300" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"></rect></svg>
                <span>Stop</span>
              </button>

              <button id="btn-rec" type="button" class="min-h-[54px] rounded-xl bg-red-600/20 hover:bg-red-600/30 border border-red-500/50 text-red-200 font-semibold text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer whitespace-nowrap">
                <span id="rec-dot" class="w-3 h-3 rounded-full bg-red-500 shrink-0"></span>
                <span id="label-rec">REC</span>
              </button>
            </div>

            <!-- Tempo & Beat Sync Row -->
            <div class="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-[#232c3b]">
              <div class="flex items-center gap-1.5">
                <button id="btn-bpm-down" type="button" class="min-w-[44px] min-h-[44px] rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-slate-200 font-bold text-lg flex items-center justify-center cursor-pointer" aria-label="Kurangi BPM">-</button>
                <div class="px-2 text-center min-w-[74px]">
                  <div id="bpm-value" class="font-mono-tabular text-lg font-bold text-slate-100 leading-none">116</div>
                  <div class="text-[11px] text-slate-400 mt-0.5">BPM</div>
                </div>
                <button id="btn-bpm-up" type="button" class="min-w-[44px] min-h-[44px] rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-slate-200 font-bold text-lg flex items-center justify-center cursor-pointer" aria-label="Tambah BPM">+</button>
              </div>

              <!-- Beat LEDs & Metronome Toggle -->
              <div class="flex items-center gap-2.5">
                <div class="flex items-center gap-1.5" aria-label="Indikator ketukan">
                  <span data-beat-led="1" class="w-3 h-3 rounded-full bg-[#273142] transition-colors"></span>
                  <span data-beat-led="2" class="w-3 h-3 rounded-full bg-[#273142] transition-colors"></span>
                  <span data-beat-led="3" class="w-3 h-3 rounded-full bg-[#273142] transition-colors"></span>
                  <span data-beat-led="4" class="w-3 h-3 rounded-full bg-[#273142] transition-colors"></span>
                </div>

                <button id="btn-metronome" type="button" aria-pressed="true" class="min-h-[44px] px-3 rounded-lg bg-amber-500/15 border border-amber-500/50 text-amber-300 font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap">
                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 2L6 20h12L12 2z"></path>
                    <path d="M12 14l4-6"></path>
                  </svg>
                  <span>Klik: On</span>
                </button>
              </div>
            </div>

            <!-- BPM Slider -->
            <div class="flex items-center gap-3">
              <span class="text-xs font-mono-tabular text-slate-400 w-7">60</span>
              <input id="slider-bpm" type="range" min="60" max="180" value="116" class="studio-slider flex-1" aria-label="Pengatur tempo BPM" />
              <span class="text-xs font-mono-tabular text-slate-400 w-7 text-right">180</span>
            </div>
          </div>

          <!-- 4-Track Mixer -->
          <div class="bg-[#161c26] border border-[#273142] rounded-2xl overflow-hidden">
            <div class="px-4 py-3 border-b border-[#273142] flex items-center justify-between">
              <h2 class="text-sm font-semibold text-slate-100">Mixer 4 Track</h2>
              <span id="armed-summary" class="text-xs text-slate-400">Siap Rekam: Vocal</span>
            </div>
            <div id="mixer-list" class="divide-y divide-[#232c3b]"></div>
          </div>
        </section>

        <!-- Right Column: Tabbed Workspace Panel -->
        <section class="lg:col-span-7 bg-[#161c26] border border-[#273142] rounded-2xl overflow-hidden">
          <!-- Desktop Tabs Header (Mobile uses fixed bottom tab bar) -->
          <div class="hidden lg:grid grid-cols-3 border-b border-[#273142] bg-[#131821]">
            <button data-tab-btn="drum" type="button" class="min-h-[48px] px-4 text-sm font-semibold transition-colors border-b-2 cursor-pointer whitespace-nowrap">Drum 16-Step</button>
            <button data-tab-btn="piano" type="button" class="min-h-[48px] px-4 text-sm font-semibold transition-colors border-b-2 cursor-pointer whitespace-nowrap">Piano Sentuh</button>
            <button data-tab-btn="record_fx" type="button" class="min-h-[48px] px-4 text-sm font-semibold transition-colors border-b-2 cursor-pointer whitespace-nowrap">Rekam &amp; Efek FX</button>
          </div>

          <!-- Panel 1: Drum Sequencer -->
          <div id="panel-drum" class="p-4 flex flex-col gap-3.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 class="text-base font-semibold text-slate-100">Drum Sequencer</h2>
                <p class="text-xs text-slate-400">Ketuk kotak langkah untuk menyusun ketukan 16-step</p>
              </div>
              <div class="flex items-center gap-1.5">
                <button data-drum-preset="basic" type="button" class="min-h-[38px] px-3 rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-xs font-medium text-slate-200 cursor-pointer">Basic</button>
                <button data-drum-preset="pop" type="button" class="min-h-[38px] px-3 rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-xs font-medium text-slate-200 cursor-pointer">Pop</button>
                <button data-drum-preset="funk" type="button" class="min-h-[38px] px-3 rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-xs font-medium text-slate-200 cursor-pointer">Funk</button>
                <button data-drum-preset="clear" type="button" class="min-h-[38px] px-3 rounded-lg bg-[#1d2532] hover:bg-red-950/60 border border-[#323f54] text-xs font-medium text-slate-300 cursor-pointer">Hapus</button>
              </div>
            </div>

            <div class="seq-scroll overflow-x-auto pb-2">
              <div id="drum-grid-container" class="min-w-[680px] md:min-w-0 flex flex-col gap-2"></div>
            </div>
          </div>

          <!-- Panel 2: Touch Piano -->
          <div id="panel-piano" class="hidden p-4 flex flex-col gap-3.5">
            <div class="flex flex-wrap items-center justify-between gap-2.5">
              <div>
                <h2 class="text-base font-semibold text-slate-100">Piano Layar Sentuh</h2>
                <p class="text-xs text-slate-400">Mendukung multi-sentuh untuk memainkan akor</p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <div class="flex items-center bg-[#1d2532] border border-[#323f54] rounded-lg overflow-hidden">
                  <button id="btn-oct-down" type="button" class="min-w-[40px] min-h-[40px] text-sm font-bold hover:bg-[#253042] cursor-pointer" aria-label="Turunkan oktaf">-</button>
                  <span id="label-octave" class="px-2.5 font-mono-tabular text-xs font-semibold text-amber-400">Oktaf 4</span>
                  <button id="btn-oct-up" type="button" class="min-w-[40px] min-h-[40px] text-sm font-bold hover:bg-[#253042] cursor-pointer" aria-label="Naikkan oktaf">+</button>
                </div>

                <div class="flex items-center p-1 bg-[#1d2532] border border-[#323f54] rounded-lg">
                  <button data-piano-octs="1" type="button" class="px-2.5 py-1.5 text-xs font-medium rounded-md cursor-pointer">1 Oktaf</button>
                  <button data-piano-octs="2" type="button" class="px-2.5 py-1.5 text-xs font-medium rounded-md cursor-pointer">2 Oktaf</button>
                </div>

                <select id="select-piano-tone" class="min-h-[40px] px-2.5 rounded-lg bg-[#1d2532] border border-[#323f54] text-xs font-medium text-slate-100 cursor-pointer" aria-label="Pilih karakter suara piano">
                  <option value="electric">Tone: Electric</option>
                  <option value="warm">Tone: Warm</option>
                  <option value="bright">Tone: Bright</option>
                </select>
              </div>
            </div>

            <div id="piano-keyboard-wrap" class="w-full overflow-x-auto pb-1">
              <div id="piano-keyboard" class="piano-container h-52 sm:h-60 min-w-[320px] select-none"></div>
            </div>
          </div>

          <!-- Panel 3: Record Audio, Timing Offset & FX -->
          <div id="panel-record_fx" class="hidden p-4 flex flex-col gap-5">
            <!-- Recording Studio Block -->
            <div class="flex flex-col gap-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 class="text-base font-semibold text-slate-100">Rekam Vokal &amp; Gitar</h2>
                  <p class="text-xs text-slate-400">Filter suara panggilan dinonaktifkan otomatis agar instrumen tetap jernih</p>
                </div>
                <button id="btn-test-mic" type="button" class="min-h-[40px] px-3 rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap">
                  Aktifkan Mikrofon
                </button>
              </div>

              <!-- Arm Track Selector + Big Record Trigger -->
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div class="flex items-center p-1 bg-[#11161f] border border-[#273142] rounded-xl gap-1">
                  <button data-arm-track="vocal" type="button" class="flex-1 min-h-[44px] rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer">Track 1 · Vocal</button>
                  <button data-arm-track="guitar" type="button" class="flex-1 min-h-[44px] rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer">Track 2 · Guitar</button>
                </div>

                <button id="btn-panel-rec" type="button" class="min-h-[48px] px-4 rounded-xl bg-red-600 hover:bg-red-500 active:scale-[0.99] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer">
                  <span class="w-3 h-3 rounded-full bg-white"></span>
                  <span id="label-panel-rec">Mulai Rekam Vocal</span>
                </button>
              </div>

              <!-- Live Input Level Meter -->
              <div class="bg-[#11161f] border border-[#232c3b] rounded-xl p-3 flex items-center gap-3">
                <span class="text-xs font-medium text-slate-400 whitespace-nowrap">Level Mic</span>
                <div class="flex-1 h-2.5 bg-[#1d2532] rounded-full overflow-hidden">
                  <div id="mic-meter-fill" class="h-full w-0 bg-emerald-400 transition-[width] duration-75"></div>
                </div>
                <span id="mic-status-text" class="text-xs text-slate-400 font-mono-tabular whitespace-nowrap">Nonaktif</span>
              </div>

              <!-- Recorded Clips & Manual Timing Offset (-250ms to +250ms) -->
              <div id="clips-container" class="grid grid-cols-1 gap-3"></div>
            </div>

            <hr class="border-[#273142]" />

            <!-- Audio Effects Rack -->
            <div class="flex flex-col gap-3.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 class="text-base font-semibold text-slate-100">Efek Audio Dasar</h2>
                  <p class="text-xs text-slate-400">EQ 3-Band, Delay, dan Reverb</p>
                </div>
                <div class="flex items-center gap-2">
                  <select id="select-fx-target" class="min-h-[38px] px-2.5 rounded-lg bg-[#1d2532] border border-[#323f54] text-xs font-medium text-slate-100 cursor-pointer" aria-label="Target efek audio">
                    <option value="master">Bus: Master Mix</option>
                    <option value="vocal_guitar">Bus: Vocal &amp; Guitar</option>
                  </select>
                  <button id="btn-reset-fx" type="button" class="min-h-[38px] px-3 rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-xs font-medium text-slate-300 cursor-pointer">
                    Reset
                  </button>
                </div>
              </div>

              <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                <!-- EQ 3-Band -->
                <div class="bg-[#11161f] border border-[#232c3b] rounded-xl p-3 flex flex-col gap-2">
                  <div class="text-xs font-semibold text-slate-200">EQ 3-Band</div>
                  <label class="flex flex-col">
                    <div class="flex justify-between text-xs text-slate-400"><span>Low</span><span id="val-eqLow" class="font-mono-tabular text-slate-200">0 dB</span></div>
                    <input id="fx-eqLow" type="range" min="-12" max="12" step="0.5" value="0" class="studio-slider" />
                  </label>
                  <label class="flex flex-col">
                    <div class="flex justify-between text-xs text-slate-400"><span>Mid</span><span id="val-eqMid" class="font-mono-tabular text-slate-200">0 dB</span></div>
                    <input id="fx-eqMid" type="range" min="-12" max="12" step="0.5" value="0" class="studio-slider" />
                  </label>
                  <label class="flex flex-col">
                    <div class="flex justify-between text-xs text-slate-400"><span>High</span><span id="val-eqHigh" class="font-mono-tabular text-slate-200">0 dB</span></div>
                    <input id="fx-eqHigh" type="range" min="-12" max="12" step="0.5" value="0" class="studio-slider" />
                  </label>
                </div>

                <!-- Delay -->
                <div class="bg-[#11161f] border border-[#232c3b] rounded-xl p-3 flex flex-col gap-2">
                  <div class="text-xs font-semibold text-slate-200">Delay</div>
                  <label class="flex flex-col">
                    <div class="flex justify-between text-xs text-slate-400"><span>Delay Time</span><span id="val-delayTime" class="font-mono-tabular text-slate-200">280 ms</span></div>
                    <input id="fx-delayTime" type="range" min="0.05" max="0.60" step="0.01" value="0.28" class="studio-slider" />
                  </label>
                  <label class="flex flex-col">
                    <div class="flex justify-between text-xs text-slate-400"><span>Feedback</span><span id="val-delayFeedback" class="font-mono-tabular text-slate-200">28%</span></div>
                    <input id="fx-delayFeedback" type="range" min="0" max="0.75" step="0.01" value="0.28" class="studio-slider" />
                  </label>
                  <label class="flex flex-col">
                    <div class="flex justify-between text-xs text-slate-400"><span>Mix (Wet)</span><span id="val-delayWet" class="font-mono-tabular text-slate-200">18%</span></div>
                    <input id="fx-delayWet" type="range" min="0" max="0.80" step="0.01" value="0.18" class="studio-slider" />
                  </label>
                </div>

                <!-- Reverb -->
                <div class="bg-[#11161f] border border-[#232c3b] rounded-xl p-3 flex flex-col gap-2">
                  <div class="text-xs font-semibold text-slate-200">Reverb</div>
                  <label class="flex flex-col">
                    <div class="flex justify-between text-xs text-slate-400"><span>Decay</span><span id="val-reverbDecay" class="font-mono-tabular text-slate-200">1.8 s</span></div>
                    <input id="fx-reverbDecay" type="range" min="0.4" max="5.0" step="0.1" value="1.8" class="studio-slider" />
                  </label>
                  <label class="flex flex-col">
                    <div class="flex justify-between text-xs text-slate-400"><span>Mix (Wet)</span><span id="val-reverbWet" class="font-mono-tabular text-slate-200">22%</span></div>
                    <input id="fx-reverbWet" type="range" min="0" max="0.85" step="0.01" value="0.22" class="studio-slider" />
                  </label>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <!-- Mobile Bottom Tab Bar (Thumb Zone) -->
      <nav class="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-14 pb-safe bg-[#121720]/95 backdrop-blur-md border-t border-[#273142] grid grid-cols-3" aria-label="Panel instrumen dan efek">
        <button data-mobile-tab="drum" type="button" class="flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer">
          <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><rect x="14" y="14" width="7" height="7" rx="1"></rect></svg>
          <span>Drum</span>
        </button>
        <button data-mobile-tab="piano" type="button" class="flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer">
          <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="M7 4v9"></path><path d="M12 4v9"></path><path d="M17 4v9"></path></svg>
          <span>Piano</span>
        </button>
        <button data-mobile-tab="record_fx" type="button" class="flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer">
          <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="22"></line></svg>
          <span>Rekam &amp; FX</span>
        </button>
      </nav>

      <!-- Export Mixdown Bottom Sheet / Modal -->
      <div id="export-modal" class="hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
        <div class="w-full sm:max-w-md bg-[#161c26] border border-[#273142] rounded-t-3xl sm:rounded-2xl p-5 flex flex-col gap-4">
          <div class="w-10 h-1 bg-slate-600 rounded-full mx-auto sm:hidden"></div>
          <div class="flex items-center justify-between">
            <div>
              <h3 class="text-base font-semibold text-slate-100">Export Demo Mix</h3>
              <p class="text-xs text-slate-400">Gabungkan seluruh track aktif &amp; efek menjadi file audio</p>
            </div>
            <button id="btn-close-export" type="button" class="min-w-[40px] min-h-[40px] rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#1d2532] flex items-center justify-center cursor-pointer" aria-label="Tutup modal export">✕</button>
          </div>

          <div class="bg-[#11161f] border border-[#232c3b] rounded-xl p-3.5 flex flex-col gap-2">
            <div class="flex justify-between text-xs">
              <span class="text-slate-400">Durasi Mixdown</span>
              <span id="export-dur-label" class="font-mono-tabular font-semibold text-amber-400">8 detik</span>
            </div>
            <input id="slider-export-dur" type="range" min="4" max="60" step="1" value="8" class="studio-slider" />
          </div>

          <div id="export-progress-box" class="hidden bg-[#11161f] border border-amber-500/40 rounded-xl p-3.5 flex flex-col gap-2">
            <div class="flex items-center justify-between text-xs">
              <span class="text-amber-300 font-medium">Merekam Master Mix...</span>
              <span id="export-progress-time" class="font-mono-tabular text-slate-200">0.0 / 8.0s</span>
            </div>
            <div class="h-2 bg-[#1d2532] rounded-full overflow-hidden">
              <div id="export-progress-bar" class="h-full w-0 bg-amber-500 transition-[width] duration-150"></div>
            </div>
            <button id="btn-finish-export-early" type="button" class="mt-1 min-h-[42px] rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-xs font-semibold text-slate-100 cursor-pointer">
              Selesaikan &amp; Simpan Sekarang
            </button>
          </div>

          <div id="export-result-box" class="hidden bg-[#11161f] border border-emerald-500/40 rounded-xl p-3.5 flex flex-col gap-3">
            <div class="flex items-center justify-between text-xs">
              <span class="text-emerald-400 font-semibold">Mix Siap Diunduh</span>
              <span id="export-result-meta" class="font-mono-tabular text-slate-400">WAV (16-bit PCM)</span>
            </div>
            <audio id="export-preview-audio" controls class="w-full h-10"></audio>
            <a id="btn-download-export" href="#" download="mini-sketchpad-demo.wav" class="min-h-[46px] rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors">
              Unduh File Audio
            </a>
          </div>

          <button id="btn-start-export" type="button" class="min-h-[48px] w-full rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer">
            Rekam &amp; Buat File Demo
          </button>
        </div>
      </div>
    </div>
  `;

  // ---- Error Helpers ----
  const errorBanner = rootEl.querySelector('#error-banner');
  const errorText = rootEl.querySelector('#error-text');

  function showError(msg) {
    state.errorMsg = msg;
    errorText.textContent = msg;
    errorBanner.classList.remove('hidden');
  }

  function clearError() {
    state.errorMsg = '';
    errorBanner.classList.add('hidden');
  }

  rootEl.querySelector('#btn-dismiss-error').addEventListener('click', clearError);
  engine.onError = (msg) => showError(msg);

  // ---- Render Mixer 4 Track ----
  const mixerListEl = rootEl.querySelector('#mixer-list');
  const armedSummaryEl = rootEl.querySelector('#armed-summary');

  function renderMixer() {
    const trackList = Object.values(engine.tracks);
    armedSummaryEl.textContent = `Siap Rekam: ${engine.tracks[engine.armedTrackId].name}`;

    mixerListEl.innerHTML = trackList
      .map((t) => {
        const isArmed = (t.id === 'vocal' || t.id === 'guitar') && engine.armedTrackId === t.id;
        let subLabel = '';
        if (t.id === 'vocal' || t.id === 'guitar') {
          subLabel = t.clip
            ? `${formatTime(t.clip.duration)} · ${t.offsetMs >= 0 ? '+' : ''}${t.offsetMs} ms`
            : 'Belum ada rekaman';
        } else if (t.id === 'drum') {
          const activeCount = engine.drumGrid.flat().filter(Boolean).length;
          subLabel = `${activeCount} langkah aktif`;
        } else {
          subLabel = `PolySynth · ${engine.pianoTone}`;
        }

        return `
          <div class="px-4 py-3 flex flex-col gap-2 ${isArmed ? 'bg-red-950/15' : ''}">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2.5 min-w-0">
                ${
                  t.id === 'vocal' || t.id === 'guitar'
                    ? `<button data-arm-btn="${t.id}" type="button" class="min-w-[44px] min-h-[36px] px-2.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                        isArmed
                          ? 'bg-red-600 border-red-400 text-white'
                          : 'bg-[#1d2532] border-[#323f54] text-slate-300 hover:border-slate-500'
                      }">${isArmed ? 'ARM' : 'Arm'}</button>`
                    : `<div class="w-[44px] h-[36px] rounded-lg bg-[#1d2532] border border-[#273142] flex items-center justify-center text-xs font-mono-tabular text-slate-400 shrink-0">${
                        t.id === 'drum' ? 'DR' : 'KB'
                      }</div>`
                }
                <div class="min-w-0">
                  <div class="text-sm font-semibold text-slate-100 truncate">${t.name}</div>
                  <div class="text-xs text-slate-400 font-mono-tabular truncate">${subLabel}</div>
                </div>
              </div>

              <div class="flex items-center gap-1.5 shrink-0">
                <button data-mute-btn="${t.id}" type="button" aria-pressed="${t.muted}" class="min-w-[44px] min-h-[44px] rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  t.muted
                    ? 'bg-amber-500 border-amber-400 text-slate-950'
                    : 'bg-[#1d2532] border-[#323f54] text-slate-300 hover:text-white'
                }">M</button>
                <button data-solo-btn="${t.id}" type="button" aria-pressed="${t.solo}" class="min-w-[44px] min-h-[44px] rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  t.solo
                    ? 'bg-cyan-400 border-cyan-300 text-slate-950'
                    : 'bg-[#1d2532] border-[#323f54] text-slate-300 hover:text-white'
                }">S</button>
              </div>
            </div>

            <div class="flex items-center gap-3">
              <span class="text-[11px] text-slate-400 w-7">Vol</span>
              <input data-vol-slider="${t.id}" type="range" min="0" max="100" value="${t.volume}" class="studio-slider flex-1" aria-label="Volume ${t.name}" />
              <span data-vol-val="${t.id}" class="text-xs font-mono-tabular text-slate-300 w-9 text-right">${t.volume}%</span>
            </div>
          </div>
        `;
      })
      .join('');

    mixerListEl.querySelectorAll('[data-arm-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        engine.armedTrackId = btn.getAttribute('data-arm-btn');
        renderMixer();
        renderRecordPanelControls();
      });
    });

    mixerListEl.querySelectorAll('[data-mute-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        engine.toggleMute(btn.getAttribute('data-mute-btn'));
        renderMixer();
      });
    });

    mixerListEl.querySelectorAll('[data-solo-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        engine.toggleSolo(btn.getAttribute('data-solo-btn'));
        renderMixer();
      });
    });

    mixerListEl.querySelectorAll('[data-vol-slider]').forEach((slider) => {
      slider.addEventListener('input', (e) => {
        const id = slider.getAttribute('data-vol-slider');
        const val = e.target.value;
        engine.setTrackVolume(id, val);
        const label = mixerListEl.querySelector(`[data-vol-val="${id}"]`);
        if (label) label.textContent = `${val}%`;
      });
    });
  }

  // ---- Render Drum 16-Step Sequencer ----
  const drumGridEl = rootEl.querySelector('#drum-grid-container');
  const DRUM_LABELS = ['Kick', 'Snare', 'CH', 'OH'];

  function renderDrumGrid() {
    const headerRow = `
      <div class="grid grid-cols-[64px_repeat(16,minmax(38px,1fr))] gap-1.5 items-center">
        <div class="sticky left-0 z-10 bg-[#161c26] text-[11px] font-medium text-slate-400 pr-2">Suara</div>
        ${Array.from({ length: 16 }, (_, step) => {
          const isBeatStart = step % 4 === 0;
          const isCurrent = engine.currentStep === step;
          return `<div data-step-head="${step}" class="text-center font-mono-tabular text-[11px] py-1 rounded ${
            isCurrent
              ? 'bg-amber-500 text-slate-950 font-bold'
              : isBeatStart
              ? 'text-slate-200 font-semibold'
              : 'text-slate-500'
          }">${step + 1}</div>`;
        }).join('')}
      </div>
    `;

    const voiceRows = DRUM_LABELS.map((label, voiceIdx) => {
      const stepsHtml = engine.drumGrid[voiceIdx]
        .map((active, stepIdx) => {
          const beatGroup = Math.floor(stepIdx / 4);
          const isAltBeat = beatGroup % 2 === 1;
          const isCurrent = engine.currentStep === stepIdx;
          let bgClass = isAltBeat ? 'bg-[#1a2230] border-[#2b374b]' : 'bg-[#1f2939] border-[#324056]';
          if (active) {
            bgClass = isCurrent
              ? 'bg-amber-300 border-white shadow-[0_0_12px_rgba(245,158,11,0.5)]'
              : 'bg-amber-500 border-amber-400';
          } else if (isCurrent) {
            bgClass = 'bg-[#2c394f] border-amber-400/70';
          }

          return `
            <button
              type="button"
              data-drum-pad="${voiceIdx}:${stepIdx}"
              aria-pressed="${active}"
              aria-label="${label} langkah ${stepIdx + 1}"
              class="min-h-[44px] rounded-lg border transition-transform active:scale-95 cursor-pointer ${bgClass}"
            ></button>
          `;
        })
        .join('');

      return `
        <div class="grid grid-cols-[64px_repeat(16,minmax(38px,1fr))] gap-1.5 items-center">
          <button type="button" data-preview-voice="${voiceIdx}" class="sticky left-0 z-10 bg-[#161c26] hover:bg-[#1d2532] min-h-[44px] pr-2 pl-1 rounded-lg text-left text-xs font-semibold text-slate-200 flex items-center cursor-pointer border border-transparent hover:border-[#323f54]">
            ${label}
          </button>
          ${stepsHtml}
        </div>
      `;
    }).join('');

    drumGridEl.innerHTML = headerRow + voiceRows;

    drumGridEl.querySelectorAll('[data-drum-pad]').forEach((pad) => {
      pad.addEventListener('click', async () => {
        try {
          await engine.ensureReady();
          clearError();
        } catch (err) {
          showError(err.message);
          return;
        }
        const [v, s] = pad.getAttribute('data-drum-pad').split(':').map(Number);
        const nowActive = engine.toggleDrumStep(v, s);
        if (nowActive && !engine.isPlaying) {
          engine.previewDrumVoice(v);
        }
        renderDrumGrid();
        renderMixer();
      });
    });

    drumGridEl.querySelectorAll('[data-preview-voice]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          clearError();
          await engine.previewDrumVoice(Number(btn.getAttribute('data-preview-voice')));
        } catch (err) {
          showError(err.message);
        }
      });
    });
  }

  function highlightSequencerStep(step, bar, beat) {
    // Update header bar.beat
    const barBeatEl = rootEl.querySelector('#hdr-barbeat');
    if (barBeatEl) barBeatEl.textContent = `${bar}.${beat}`;

    // Update 4-beat LEDs
    rootEl.querySelectorAll('[data-beat-led]').forEach((led) => {
      const b = Number(led.getAttribute('data-beat-led'));
      if (step >= 0 && b === beat) {
        led.className = b === 1 ? 'w-3 h-3 rounded-full bg-amber-400' : 'w-3 h-3 rounded-full bg-emerald-400';
      } else {
        led.className = 'w-3 h-3 rounded-full bg-[#273142]';
      }
    });

    // Update step columns without full DOM rebuild for zero-jank 60fps performance
    drumGridEl.querySelectorAll('[data-step-head]').forEach((el) => {
      const s = Number(el.getAttribute('data-step-head'));
      const isBeatStart = s % 4 === 0;
      if (s === step) {
        el.className = 'text-center font-mono-tabular text-[11px] py-1 rounded bg-amber-500 text-slate-950 font-bold';
      } else {
        el.className = `text-center font-mono-tabular text-[11px] py-1 rounded ${
          isBeatStart ? 'text-slate-200 font-semibold' : 'text-slate-500'
        }`;
      }
    });

    drumGridEl.querySelectorAll('[data-drum-pad]').forEach((pad) => {
      const [v, s] = pad.getAttribute('data-drum-pad').split(':').map(Number);
      const active = engine.drumGrid[v][s];
      const isAltBeat = Math.floor(s / 4) % 2 === 1;
      const isCurrent = s === step;
      let bgClass = isAltBeat ? 'bg-[#1a2230] border-[#2b374b]' : 'bg-[#1f2939] border-[#324056]';
      if (active) {
        bgClass = isCurrent
          ? 'bg-amber-300 border-white shadow-[0_0_12px_rgba(245,158,11,0.5)]'
          : 'bg-amber-500 border-amber-400';
      } else if (isCurrent) {
        bgClass = 'bg-[#2c394f] border-amber-400/70';
      }
      pad.className = `min-h-[44px] rounded-lg border transition-transform active:scale-95 cursor-pointer ${bgClass}`;
    });
  }

  engine.onStep = (step, bar, beat) => {
    highlightSequencerStep(step, bar, beat);
  };

  rootEl.querySelectorAll('[data-drum-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      engine.loadDrumPreset(btn.getAttribute('data-drum-preset'));
      renderDrumGrid();
      renderMixer();
    });
  });

  // ---- Render Touch Piano ----
  const pianoKeyboardEl = rootEl.querySelector('#piano-keyboard');
  const labelOctaveEl = rootEl.querySelector('#label-octave');

  function renderPiano() {
    labelOctaveEl.textContent = `Oktaf ${state.pianoOctave}`;
    rootEl.querySelectorAll('[data-piano-octs]').forEach((btn) => {
      const count = Number(btn.getAttribute('data-piano-octs'));
      btn.className =
        count === state.pianoOctaves
          ? 'px-2.5 py-1.5 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 cursor-pointer'
          : 'px-2.5 py-1.5 text-xs font-medium rounded-md text-slate-300 hover:text-white cursor-pointer';
    });

    const { whites, blacks, whiteCount } = buildPianoKeys(state.pianoOctave, state.pianoOctaves);
    pianoKeyboardEl.style.minWidth = state.pianoOctaves === 2 ? '640px' : '320px';

    const whiteWidthPct = 100 / whiteCount;
    const blackWidthPct = whiteWidthPct * 0.62;

    const whiteHtml = whites
      .map(
        (k) => `
        <button
          type="button"
          data-piano-note="${k.note}"
          style="left: ${k.whiteIndex * whiteWidthPct}%; width: ${whiteWidthPct}%;"
          class="piano-white-key absolute top-0 bottom-0 flex flex-col justify-end items-center pb-2.5 text-[11px] font-mono-tabular font-semibold cursor-pointer"
        >${k.label}</button>`
      )
      .join('');

    const blackHtml = blacks
      .map(
        (k) => `
        <button
          type="button"
          data-piano-note="${k.note}"
          style="left: ${(k.afterWhiteIndex + 1) * whiteWidthPct - blackWidthPct / 2}%; width: ${blackWidthPct}%; height: 60%;"
          class="piano-black-key absolute top-0 z-10 flex flex-col justify-end items-center pb-2 text-[10px] font-mono-tabular font-medium cursor-pointer"
        >${k.label}</button>`
      )
      .join('');

    pianoKeyboardEl.innerHTML = whiteHtml + blackHtml;

    const releasePointerNote = (pointerId) => {
      const active = activePointers.get(pointerId);
      if (!active) return;
      activePointers.delete(pointerId);
      // Only release note if no other finger is holding the same note
      const stillHeld = Array.from(activePointers.values()).some((v) => v.note === active.note);
      if (!stillHeld) {
        engine.pianoNoteOff(active.note);
        active.el.classList.remove('is-active');
      }
    };

    pianoKeyboardEl.querySelectorAll('[data-piano-note]').forEach((keyEl) => {
      keyEl.addEventListener('pointerdown', async (e) => {
        e.preventDefault();
        const note = keyEl.getAttribute('data-piano-note');
        try {
          if (keyEl.setPointerCapture) keyEl.setPointerCapture(e.pointerId);
        } catch (_) {}
        activePointers.set(e.pointerId, { note, el: keyEl });
        keyEl.classList.add('is-active');
        try {
          clearError();
          await engine.pianoNoteOn(note);
        } catch (err) {
          showError(err.message);
        }
      });

      keyEl.addEventListener('pointerup', (e) => releasePointerNote(e.pointerId));
      keyEl.addEventListener('pointercancel', (e) => releasePointerNote(e.pointerId));
      keyEl.addEventListener('lostpointercapture', (e) => releasePointerNote(e.pointerId));
    });
  }

  rootEl.querySelector('#btn-oct-down').addEventListener('click', () => {
    state.pianoOctave = Math.max(2, state.pianoOctave - 1);
    renderPiano();
  });

  rootEl.querySelector('#btn-oct-up').addEventListener('click', () => {
    state.pianoOctave = Math.min(5, state.pianoOctave + 1);
    renderPiano();
  });

  rootEl.querySelectorAll('[data-piano-octs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.pianoOctaves = Number(btn.getAttribute('data-piano-octs'));
      renderPiano();
    });
  });

  rootEl.querySelector('#select-piano-tone').addEventListener('change', (e) => {
    engine.setPianoTone(e.target.value);
    renderMixer();
  });

  // ---- Record & Timing Offset Panel ----
  const clipsContainerEl = rootEl.querySelector('#clips-container');
  const micMeterFillEl = rootEl.querySelector('#mic-meter-fill');
  const micStatusTextEl = rootEl.querySelector('#mic-status-text');
  const btnPanelRec = rootEl.querySelector('#btn-panel-rec');
  const labelPanelRec = rootEl.querySelector('#label-panel-rec');

  function startMicMeterLoop() {
    cancelAnimationFrame(micMeterRaf);
    const loop = () => {
      if (state.micReady) {
        const lvl = engine.getMicLevel();
        micMeterFillEl.style.width = `${Math.round(lvl * 100)}%`;
        micMeterFillEl.className =
          lvl > 0.85
            ? 'h-full bg-red-500 transition-[width] duration-75'
            : lvl > 0.55
            ? 'h-full bg-amber-400 transition-[width] duration-75'
            : 'h-full bg-emerald-400 transition-[width] duration-75';
      }
      micMeterRaf = requestAnimationFrame(loop);
    };
    micMeterRaf = requestAnimationFrame(loop);
  }

  function renderRecordPanelControls() {
    rootEl.querySelectorAll('[data-arm-track]').forEach((btn) => {
      const id = btn.getAttribute('data-arm-track');
      const active = engine.armedTrackId === id;
      btn.className = active
        ? 'flex-1 min-h-[44px] rounded-lg text-xs sm:text-sm font-semibold bg-red-600 text-white transition-colors cursor-pointer'
        : 'flex-1 min-h-[44px] rounded-lg text-xs sm:text-sm font-medium text-slate-300 hover:text-white transition-colors cursor-pointer';
    });

    const armedName = engine.tracks[engine.armedTrackId].name;
    if (engine.isRecording) {
      btnPanelRec.className =
        'min-h-[48px] px-4 rounded-xl bg-slate-100 hover:bg-white text-red-700 font-bold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer';
      labelPanelRec.textContent = `Stop Rekam (${formatTime(state.recElapsedSec)})`;
    } else {
      btnPanelRec.className =
        'min-h-[48px] px-4 rounded-xl bg-red-600 hover:bg-red-500 active:scale-[0.99] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer';
      labelPanelRec.textContent = `Mulai Rekam ${armedName}`;
    }
  }

  function renderClips() {
    const audioTracks = [engine.tracks.vocal, engine.tracks.guitar];
    clipsContainerEl.innerHTML = audioTracks
      .map((t) => {
        if (!t.clip) {
          return `
            <div class="bg-[#11161f] border border-[#232c3b] rounded-xl p-3.5 flex items-center justify-between gap-3">
              <div>
                <div class="text-sm font-semibold text-slate-200">${t.name}</div>
                <div class="text-xs text-slate-400">Belum ada rekaman. Pilih track lalu tekan REC.</div>
              </div>
              <button data-quick-arm="${t.id}" type="button" class="min-h-[40px] px-3 rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap">
                Pilih ${t.name}
              </button>
            </div>
          `;
        }

        const offsetSign = t.offsetMs > 0 ? '+' : '';
        return `
          <div class="bg-[#11161f] border border-[#273142] rounded-xl p-3.5 flex flex-col gap-3">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 text-sm">
                <span class="font-semibold text-slate-100">${t.name}</span>
                <span class="text-slate-500">·</span>
                <span class="font-mono-tabular text-xs text-amber-400">${formatTime(t.clip.duration)}</span>
              </div>
              <button data-delete-clip="${t.id}" type="button" class="min-h-[38px] px-3 rounded-lg bg-[#1d2532] hover:bg-red-950/70 border border-[#323f54] hover:border-red-700/60 text-xs font-medium text-red-300 cursor-pointer">
                Hapus Klip
              </button>
            </div>

            <canvas data-waveform="${t.id}" class="w-full h-11 rounded-lg bg-[#161c26] px-1"></canvas>

            <div class="flex flex-col gap-1.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-xs font-medium text-slate-300">Timing Offset (Sinkronisasi)</span>
                <span data-offset-readout="${t.id}" class="font-mono-tabular text-xs font-semibold text-amber-400">${offsetSign}${t.offsetMs} ms</span>
              </div>

              <div class="flex items-center gap-2">
                <button data-offset-nudge="${t.id}:-10" type="button" class="min-w-[46px] min-h-[40px] rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-xs font-mono-tabular text-slate-200 cursor-pointer">-10</button>
                <input data-offset-slider="${t.id}" type="range" min="-250" max="250" step="5" value="${t.offsetMs}" class="studio-slider flex-1" aria-label="Timing offset ${t.name} milidetik" />
                <button data-offset-nudge="${t.id}:10" type="button" class="min-w-[46px] min-h-[40px] rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-xs font-mono-tabular text-slate-200 cursor-pointer">+10</button>
                <button data-offset-reset="${t.id}" type="button" class="min-w-[44px] min-h-[40px] rounded-lg bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-xs font-mono-tabular text-slate-400 cursor-pointer">0</button>
              </div>
              <p class="text-[11px] text-slate-400">Geser ke kiri (-) jika suara rekaman terasa terlambat di HP.</p>
            </div>
          </div>
        `;
      })
      .join('');

    // Draw waveforms
    audioTracks.forEach((t) => {
      if (t.clip) {
        const canvas = clipsContainerEl.querySelector(`[data-waveform="${t.id}"]`);
        drawWaveform(canvas, t.clip.peaks, t.id === 'vocal' ? '#f59e0b' : '#38bdf8');
      }
    });

    clipsContainerEl.querySelectorAll('[data-quick-arm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        engine.armedTrackId = btn.getAttribute('data-quick-arm');
        renderMixer();
        renderRecordPanelControls();
      });
    });

    clipsContainerEl.querySelectorAll('[data-delete-clip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        engine.deleteClip(btn.getAttribute('data-delete-clip'));
        renderClips();
        renderMixer();
      });
    });

    clipsContainerEl.querySelectorAll('[data-offset-slider]').forEach((slider) => {
      slider.addEventListener('input', (e) => {
        const id = slider.getAttribute('data-offset-slider');
        const val = engine.setTrackOffset(id, e.target.value);
        const readout = clipsContainerEl.querySelector(`[data-offset-readout="${id}"]`);
        if (readout) readout.textContent = `${val > 0 ? '+' : ''}${val} ms`;
        renderMixer();
      });
    });

    clipsContainerEl.querySelectorAll('[data-offset-nudge]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [id, delta] = btn.getAttribute('data-offset-nudge').split(':');
        const next = engine.setTrackOffset(id, engine.tracks[id].offsetMs + Number(delta));
        const slider = clipsContainerEl.querySelector(`[data-offset-slider="${id}"]`);
        const readout = clipsContainerEl.querySelector(`[data-offset-readout="${id}"]`);
        if (slider) slider.value = next;
        if (readout) readout.textContent = `${next > 0 ? '+' : ''}${next} ms`;
        renderMixer();
      });
    });

    clipsContainerEl.querySelectorAll('[data-offset-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-offset-reset');
        engine.setTrackOffset(id, 0);
        const slider = clipsContainerEl.querySelector(`[data-offset-slider="${id}"]`);
        const readout = clipsContainerEl.querySelector(`[data-offset-readout="${id}"]`);
        if (slider) slider.value = 0;
        if (readout) readout.textContent = '0 ms';
        renderMixer();
      });
    });
  }

  engine.onClipSaved = () => {
    renderClips();
    renderMixer();
  };

  rootEl.querySelectorAll('[data-arm-track]').forEach((btn) => {
    btn.addEventListener('click', () => {
      engine.armedTrackId = btn.getAttribute('data-arm-track');
      renderMixer();
      renderRecordPanelControls();
    });
  });

  rootEl.querySelector('#btn-test-mic').addEventListener('click', async () => {
    try {
      clearError();
      await engine.requestMicrophone();
      state.micReady = true;
      micStatusTextEl.textContent = 'Aktif';
      micStatusTextEl.className = 'text-xs text-emerald-400 font-mono-tabular whitespace-nowrap';
      startMicMeterLoop();
    } catch (err) {
      showError(err.message);
    }
  });

  // ---- Transport Controls & Recording Sync ----
  const btnPlay = rootEl.querySelector('#btn-play');
  const labelPlay = rootEl.querySelector('#label-play');
  const btnStop = rootEl.querySelector('#btn-stop');
  const btnRec = rootEl.querySelector('#btn-rec');
  const labelRec = rootEl.querySelector('#label-rec');
  const recDot = rootEl.querySelector('#rec-dot');
  const btnMetronome = rootEl.querySelector('#btn-metronome');
  const bpmValueEl = rootEl.querySelector('#bpm-value');
  const hdrBpmEl = rootEl.querySelector('#hdr-bpm');
  const sliderBpm = rootEl.querySelector('#slider-bpm');

  function updateTransportUI() {
    if (engine.isPlaying) {
      btnPlay.className =
        'min-h-[54px] rounded-xl bg-amber-500 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer whitespace-nowrap';
      labelPlay.textContent = 'Playing';
      btnPlay.querySelector('svg').classList.remove('text-amber-400');
    } else {
      btnPlay.className =
        'min-h-[54px] rounded-xl bg-[#1d2532] hover:bg-[#253042] border border-[#323f54] text-slate-100 font-semibold text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer whitespace-nowrap';
      labelPlay.textContent = 'Play';
      btnPlay.querySelector('svg').classList.add('text-amber-400');
    }

    if (engine.isRecording) {
      btnRec.className =
        'min-h-[54px] rounded-xl bg-red-600 border border-red-400 text-white font-bold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer whitespace-nowrap';
      recDot.className = 'w-3 h-3 rounded-full bg-white animate-pulse shrink-0';
      labelRec.textContent = formatTime(state.recElapsedSec);
    } else {
      btnRec.className =
        'min-h-[54px] rounded-xl bg-red-600/20 hover:bg-red-600/30 border border-red-500/50 text-red-200 font-semibold text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer whitespace-nowrap';
      recDot.className = 'w-3 h-3 rounded-full bg-red-500 shrink-0';
      labelRec.textContent = 'REC';
    }
    renderRecordPanelControls();
  }

  engine.onTransportChange = () => {
    if (!engine.isRecording) {
      clearInterval(recTimerInterval);
    }
    updateTransportUI();
  };

  async function toggleRecordingFlow() {
    try {
      clearError();
      if (engine.isRecording) {
        clearInterval(recTimerInterval);
        engine.stop();
        return;
      }
      await engine.startRecording(engine.armedTrackId);
      state.micReady = true;
      micStatusTextEl.textContent = 'Merekam';
      micStatusTextEl.className = 'text-xs text-red-400 font-mono-tabular whitespace-nowrap';
      startMicMeterLoop();
      state.recElapsedSec = 0;
      clearInterval(recTimerInterval);
      recTimerInterval = setInterval(() => {
        state.recElapsedSec = (performance.now() - engine.recordStartTime) / 1000;
        labelRec.textContent = formatTime(state.recElapsedSec);
        labelPanelRec.textContent = `Stop Rekam (${formatTime(state.recElapsedSec)})`;
      }, 100);
      updateTransportUI();
    } catch (err) {
      showError(err.message);
    }
  }

  btnPlay.addEventListener('click', async () => {
    try {
      clearError();
      if (engine.isPlaying) {
        engine.stop();
      } else {
        await engine.play();
      }
    } catch (err) {
      showError(err.message);
    }
  });

  btnStop.addEventListener('click', () => {
    clearInterval(recTimerInterval);
    engine.stop();
  });

  btnRec.addEventListener('click', toggleRecordingFlow);
  btnPanelRec.addEventListener('click', toggleRecordingFlow);

  function updateBpmDisplay(val) {
    const bpm = engine.setBpm(val);
    bpmValueEl.textContent = String(bpm);
    hdrBpmEl.textContent = `${bpm} BPM`;
    sliderBpm.value = String(bpm);
  }

  sliderBpm.addEventListener('input', (e) => updateBpmDisplay(e.target.value));
  rootEl.querySelector('#btn-bpm-down').addEventListener('click', () => updateBpmDisplay(engine.bpm - 2));
  rootEl.querySelector('#btn-bpm-up').addEventListener('click', () => updateBpmDisplay(engine.bpm + 2));

  btnMetronome.addEventListener('click', async () => {
    try {
      await engine.ensureReady();
      clearError();
    } catch (err) {
      showError(err.message);
    }
    const enabled = engine.setMetronome(!engine.metronomeEnabled);
    btnMetronome.setAttribute('aria-pressed', String(enabled));
    btnMetronome.querySelector('span').textContent = enabled ? 'Klik: On' : 'Klik: Off';
    btnMetronome.className = enabled
      ? 'min-h-[44px] px-3 rounded-lg bg-amber-500/15 border border-amber-500/50 text-amber-300 font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap'
      : 'min-h-[44px] px-3 rounded-lg bg-[#1d2532] border border-[#323f54] text-slate-400 font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap';
  });

  // ---- FX Rack Controls ----
  rootEl.querySelector('#select-fx-target').addEventListener('change', (e) => {
    engine.setFxTarget(e.target.value);
  });

  const fxBindings = [
    { id: 'eqLow', format: (v) => `${Number(v) > 0 ? '+' : ''}${Number(v)} dB` },
    { id: 'eqMid', format: (v) => `${Number(v) > 0 ? '+' : ''}${Number(v)} dB` },
    { id: 'eqHigh', format: (v) => `${Number(v) > 0 ? '+' : ''}${Number(v)} dB` },
    { id: 'delayTime', format: (v) => `${Math.round(Number(v) * 1000)} ms` },
    { id: 'delayFeedback', format: (v) => `${Math.round(Number(v) * 100)}%` },
    { id: 'delayWet', format: (v) => `${Math.round(Number(v) * 100)}%` },
    { id: 'reverbDecay', format: (v) => `${Number(v).toFixed(1)} s` },
    { id: 'reverbWet', format: (v) => `${Math.round(Number(v) * 100)}%` },
  ];

  fxBindings.forEach(({ id, format }) => {
    const input = rootEl.querySelector(`#fx-${id}`);
    const valEl = rootEl.querySelector(`#val-${id}`);
    input.addEventListener('input', (e) => {
      const val = e.target.value;
      engine.updateFx(id, val);
      valEl.textContent = format(val);
    });
  });

  rootEl.querySelector('#btn-reset-fx').addEventListener('click', () => {
    const defaults = engine.resetFx();
    fxBindings.forEach(({ id, format }) => {
      rootEl.querySelector(`#fx-${id}`).value = defaults[id];
      rootEl.querySelector(`#val-${id}`).textContent = format(defaults[id]);
    });
  });

  // ---- Tabs Switching (Desktop + Mobile Bottom Nav) ----
  function switchTab(tabId) {
    state.activeTab = tabId;
    ['drum', 'piano', 'record_fx'].forEach((id) => {
      const panel = rootEl.querySelector(`#panel-${id}`);
      if (id === tabId) panel.classList.remove('hidden');
      else panel.classList.add('hidden');
    });

    rootEl.querySelectorAll('[data-tab-btn]').forEach((btn) => {
      const active = btn.getAttribute('data-tab-btn') === tabId;
      btn.className = active
        ? 'min-h-[48px] px-4 text-sm font-semibold text-amber-400 border-b-2 border-amber-400 bg-[#161c26] cursor-pointer whitespace-nowrap'
        : 'min-h-[48px] px-4 text-sm font-medium text-slate-400 hover:text-slate-200 border-b-2 border-transparent cursor-pointer whitespace-nowrap';
    });

    rootEl.querySelectorAll('[data-mobile-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-mobile-tab') === tabId;
      btn.className = active
        ? 'flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold text-amber-400 cursor-pointer'
        : 'flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-slate-400 hover:text-slate-200 cursor-pointer';
    });

    if (tabId === 'record_fx') {
      renderClips();
    }
  }

  rootEl.querySelectorAll('[data-tab-btn]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab-btn')));
  });

  rootEl.querySelectorAll('[data-mobile-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.getAttribute('data-mobile-tab'));
      // Smoothly scroll workspace into view on small phones if user is scrolled at top
      const panel = rootEl.querySelector(`#panel-${btn.getAttribute('data-mobile-tab')}`);
      if (panel && window.innerWidth < 1024) {
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  });

  // ---- Export Mixdown Modal ----
  const exportModal = rootEl.querySelector('#export-modal');
  const sliderExportDur = rootEl.querySelector('#slider-export-dur');
  const exportDurLabel = rootEl.querySelector('#export-dur-label');
  const exportProgressBox = rootEl.querySelector('#export-progress-box');
  const exportProgressTime = rootEl.querySelector('#export-progress-time');
  const exportProgressBar = rootEl.querySelector('#export-progress-bar');
  const exportResultBox = rootEl.querySelector('#export-result-box');
  const exportResultMeta = rootEl.querySelector('#export-result-meta');
  const exportPreviewAudio = rootEl.querySelector('#export-preview-audio');
  const btnDownloadExport = rootEl.querySelector('#btn-download-export');
  const btnStartExport = rootEl.querySelector('#btn-start-export');

  rootEl.querySelector('#btn-open-export').addEventListener('click', () => {
    const recDur = engine.getRecommendedExportDuration();
    state.exportDurationSec = Math.max(4, Math.min(60, recDur));
    sliderExportDur.value = String(state.exportDurationSec);
    exportDurLabel.textContent = `${state.exportDurationSec} detik`;
    exportProgressBox.classList.add('hidden');
    exportModal.classList.remove('hidden');
  });

  rootEl.querySelector('#btn-close-export').addEventListener('click', () => {
    if (engine.isExporting) {
      engine.finishExportMix();
      clearInterval(exportProgressInterval);
    }
    exportModal.classList.add('hidden');
  });

  sliderExportDur.addEventListener('input', (e) => {
    state.exportDurationSec = Number(e.target.value);
    exportDurLabel.textContent = `${state.exportDurationSec} detik`;
  });

  engine.onExportComplete = (result) => {
    clearInterval(exportProgressInterval);
    exportProgressBox.classList.add('hidden');
    btnStartExport.disabled = false;
    btnStartExport.textContent = 'Rekam Ulang Demo';
    if (result) {
      exportResultBox.classList.remove('hidden');
      exportResultMeta.textContent = `${result.format}${result.duration ? ` · ${result.duration.toFixed(1)}s` : ''}`;
      exportPreviewAudio.src = result.url;
      btnDownloadExport.href = result.url;
      btnDownloadExport.download = result.filename;
    }
  };

  btnStartExport.addEventListener('click', async () => {
    try {
      clearError();
      exportResultBox.classList.add('hidden');
      exportProgressBox.classList.remove('hidden');
      btnStartExport.disabled = true;
      btnStartExport.textContent = 'Sedang Merekam Mix...';

      const targetSec = state.exportDurationSec;
      const startedAt = performance.now();
      exportProgressBar.style.width = '0%';
      exportProgressTime.textContent = `0.0 / ${targetSec.toFixed(1)}s`;

      await engine.startExportMix(targetSec);

      clearInterval(exportProgressInterval);
      exportProgressInterval = setInterval(() => {
        const elapsed = Math.min(targetSec, (performance.now() - startedAt) / 1000);
        const pct = Math.min(100, (elapsed / targetSec) * 100);
        exportProgressBar.style.width = `${pct.toFixed(1)}%`;
        exportProgressTime.textContent = `${elapsed.toFixed(1)} / ${targetSec.toFixed(1)}s`;
      }, 100);
    } catch (err) {
      exportProgressBox.classList.add('hidden');
      btnStartExport.disabled = false;
      btnStartExport.textContent = 'Rekam & Buat File Demo';
      showError(err.message);
    }
  });

  rootEl.querySelector('#btn-finish-export-early').addEventListener('click', () => {
    engine.finishExportMix();
  });

  // ---- Initial Render ----
  renderMixer();
  renderDrumGrid();
  renderPiano();
  renderRecordPanelControls();
  renderClips();
  switchTab('drum');
}
