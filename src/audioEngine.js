/**
 * Mini Sketchpad Studio - Core Audio Engine (Tone.js via CDN)
 * Pure JavaScript Web Audio + Tone.js engine optimized for mobile browsers.
 */

const DRUM_VOICES = ['kick', 'snare', 'ch', 'oh'];

const DRUM_PRESETS = {
  basic: [
    [1,0,0,0, 0,0,0,0, 1,0,0,0, 0,0,0,0], // kick
    [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,0], // snare
    [1,0,1,0, 1,0,1,0, 1,0,1,0, 1,0,0,0], // ch
    [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,1,0], // oh
  ],
  pop: [
    [1,0,0,0, 0,0,1,0, 1,0,0,1, 0,0,0,0],
    [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,1],
    [1,1,1,1, 1,1,1,1, 1,1,1,1, 1,1,0,0],
    [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,1,0],
  ],
  funk: [
    [1,0,1,0, 0,0,0,1, 0,0,1,0, 0,1,0,0],
    [0,0,0,0, 1,0,0,1, 0,1,0,0, 1,0,0,0],
    [1,1,0,1, 1,1,0,1, 1,1,0,1, 1,0,0,0],
    [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,1,0],
  ],
  clear: [
    [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0],
    [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0],
    [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0],
    [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0],
  ],
};

function cloneGrid(grid) {
  return grid.map((row) => row.map((v) => Boolean(v)));
}

function sliderToGain(value) {
  const normalized = Math.max(0, Math.min(100, Number(value))) / 100;
  if (normalized <= 0.001) return 0;
  return Math.pow(normalized, 1.75);
}

function computePeaks(audioBuffer, barCount = 64) {
  const channel = audioBuffer.getChannelData(0);
  const blockSize = Math.max(1, Math.floor(channel.length / barCount));
  const peaks = [];
  for (let i = 0; i < barCount; i++) {
    const start = i * blockSize;
    let max = 0;
    for (let j = 0; j < blockSize && start + j < channel.length; j += Math.max(1, Math.floor(blockSize / 32))) {
      const val = Math.abs(channel[start + j]);
      if (val > max) max = val;
    }
    peaks.push(Math.min(1, max));
  }
  return peaks;
}

function encodeAudioBufferToWav(audioBuffer) {
  const numChannels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = audioBuffer.sampleRate;
  const length = audioBuffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  function writeString(offset, str) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(audioBuffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      let sample = channels[ch][i];
      sample = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export class StudioAudioEngine {
  constructor() {
    this.initialized = false;
    this.isPlaying = false;
    this.isRecording = false;
    this.isExporting = false;

    this.bpm = 116;
    this.metronomeEnabled = true;
    this.armedTrackId = 'vocal';
    this.fxTarget = 'master'; // 'master' | 'vocal_guitar'
    this.pianoTone = 'electric';

    this.currentStep = -1;
    this.stepCounter = 0;
    this.repeatEventId = null;

    this.drumGrid = cloneGrid(DRUM_PRESETS.basic);

    this.tracks = {
      vocal: {
        id: 'vocal',
        name: 'Vocal',
        type: 'audio',
        volume: 88,
        muted: false,
        solo: false,
        offsetMs: 0,
        clip: null, // { player, buffer, duration, peaks, mimeType }
      },
      guitar: {
        id: 'guitar',
        name: 'Guitar',
        type: 'audio',
        volume: 85,
        muted: false,
        solo: false,
        offsetMs: 0,
        clip: null,
      },
      drum: {
        id: 'drum',
        name: 'Drum',
        type: 'sequencer',
        volume: 82,
        muted: false,
        solo: false,
      },
      piano: {
        id: 'piano',
        name: 'Piano',
        type: 'synth',
        volume: 80,
        muted: false,
        solo: false,
      },
    };

    this.fx = {
      eqLow: 0,    // -12 to +12 dB
      eqMid: 0,    // -12 to +12 dB
      eqHigh: 0,   // -12 to +12 dB
      delayTime: 0.28, // 0.05 to 0.60 s
      delayFeedback: 0.28, // 0 to 0.75
      delayWet: 0.18, // 0 to 0.8
      reverbDecay: 1.8, // 0.4 to 5.0 s
      reverbWet: 0.22, // 0 to 0.85
    };

    // Nodes
    this.nodes = {};
    this.micStream = null;
    this.micSource = null;
    this.micAnalyser = null;
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.recordStartTime = 0;
    this.exportTimer = null;
    this.reverbDebounce = null;

    // Callbacks
    this.onStep = null;
    this.onTransportChange = null;
    this.onError = null;
    this.onClipSaved = null;
    this.onExportComplete = null;
  }

  getTone() {
    if (typeof window !== 'undefined' && window.Tone) {
      return window.Tone;
    }
    return null;
  }

  async loadFallbackToneCdn() {
    if (this.getTone()) return window.Tone;
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/tone@14.8.49/build/Tone.js';
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Gagal memuat pustaka Tone.js dari CDN.'));
      document.head.appendChild(script);
    });
    return this.getTone();
  }

  async ensureReady() {
    let Tone = this.getTone();
    if (!Tone) {
      Tone = await this.loadFallbackToneCdn();
    }
    if (!Tone) {
      throw new Error('Pustaka audio Tone.js tidak tersedia. Periksa koneksi internet Anda.');
    }

    try {
      await Tone.start();
      if (Tone.context && Tone.context.state !== 'running') {
        await Tone.context.resume();
      }
    } catch (err) {
      throw new Error(
        'Browser membatasi pemutaran audio otomatis. Ketuk tombol sekali lagi untuk mengaktifkan suara.'
      );
    }

    if (!this.initialized) {
      this._buildAudioGraph(Tone);
      this.initialized = true;
    }
    return Tone;
  }

  _buildAudioGraph(Tone) {
    // Master Bus & Recorder
    const masterLimiter = new Tone.Limiter(-1).toDestination();
    const masterRecorder = new Tone.Recorder();
    masterLimiter.connect(masterRecorder);

    // FX Chain (EQ3 -> FeedbackDelay -> Reverb)
    const eq3 = new Tone.EQ3({
      low: this.fx.eqLow,
      mid: this.fx.eqMid,
      high: this.fx.eqHigh,
      lowFrequency: 250,
      highFrequency: 3200,
    });

    const delay = new Tone.FeedbackDelay({
      delayTime: this.fx.delayTime,
      feedback: this.fx.delayFeedback,
      wet: this.fx.delayWet,
    });

    const reverb = new Tone.Reverb({
      decay: this.fx.reverbDecay,
      preDelay: 0.015,
      wet: this.fx.reverbWet,
    });

    const fxBusInput = new Tone.Gain(1);
    fxBusInput.chain(eq3, delay, reverb, masterLimiter);

    // Instrument routing (Master FX vs Dry)
    const instrumentToFxGain = new Tone.Gain(this.fxTarget === 'master' ? 1 : 0);
    const instrumentDryGain = new Tone.Gain(this.fxTarget === 'master' ? 0 : 1);
    instrumentToFxGain.connect(fxBusInput);
    instrumentDryGain.connect(masterLimiter);

    // Track Gains
    const vocalGain = new Tone.Gain(1).connect(fxBusInput);
    const guitarGain = new Tone.Gain(1).connect(fxBusInput);
    const drumGain = new Tone.Gain(1);
    drumGain.connect(instrumentToFxGain);
    drumGain.connect(instrumentDryGain);

    const pianoGain = new Tone.Gain(1);
    pianoGain.connect(instrumentToFxGain);
    pianoGain.connect(instrumentDryGain);

    // Drum Voices (Lightweight crisp synthesis)
    const kickSynth = new Tone.MembraneSynth({
      pitchDecay: 0.045,
      octaves: 6,
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: 0.28, sustain: 0.01, release: 0.2 },
    }).connect(drumGain);

    const snareFilter = new Tone.Filter(1850, 'bandpass').connect(drumGain);
    const snareNoise = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.16, sustain: 0 },
    }).connect(snareFilter);
    const snareBody = new Tone.MembraneSynth({
      pitchDecay: 0.02,
      octaves: 3,
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.001, decay: 0.09, sustain: 0, release: 0.08 },
    }).connect(drumGain);

    const chFilter = new Tone.Filter(7600, 'highpass').connect(drumGain);
    const chSynth = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.055, sustain: 0 },
    }).connect(chFilter);

    const ohFilter = new Tone.Filter(6800, 'highpass').connect(drumGain);
    const ohSynth = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.3, sustain: 0.01, release: 0.1 },
    }).connect(ohFilter);

    // Piano PolySynth
    const pianoSynth = new Tone.PolySynth(Tone.Synth, {
      maxPolyphony: 8,
      oscillator: { type: 'triangle8' },
      envelope: {
        attack: 0.012,
        decay: 0.35,
        sustain: 0.42,
        release: 0.65,
      },
    }).connect(pianoGain);

    // Metronome direct to Destination (never baked into exported mix or FX)
    const metronomeGain = new Tone.Gain(0.5).toDestination();
    const metronomeSynth = new Tone.Synth({
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: 0.055, sustain: 0, release: 0.04 },
    }).connect(metronomeGain);

    this.nodes = {
      masterLimiter,
      masterRecorder,
      fxBusInput,
      eq3,
      delay,
      reverb,
      instrumentToFxGain,
      instrumentDryGain,
      trackGains: {
        vocal: vocalGain,
        guitar: guitarGain,
        drum: drumGain,
        piano: pianoGain,
      },
      drums: {
        kickSynth,
        snareNoise,
        snareBody,
        chSynth,
        ohSynth,
      },
      pianoSynth,
      metronomeSynth,
      metronomeGain,
    };

    Tone.Transport.bpm.value = this.bpm;
    this.updateTrackMix();
    this._scheduleSequencer(Tone);
  }

  _scheduleSequencer(Tone) {
    if (this.repeatEventId !== null) {
      Tone.Transport.clear(this.repeatEventId);
    }
    this.repeatEventId = Tone.Transport.scheduleRepeat((time) => {
      const step = this.stepCounter % 16;
      const bar = Math.floor(this.stepCounter / 16) + 1;
      const beat = Math.floor(step / 4) + 1;

      const { kickSynth, snareNoise, snareBody, chSynth, ohSynth } = this.nodes.drums;

      if (this.drumGrid[0][step]) {
        kickSynth.triggerAttackRelease('C1', '8n', time, 0.95);
      }
      if (this.drumGrid[1][step]) {
        snareNoise.triggerAttackRelease('16n', time, 0.85);
        snareBody.triggerAttackRelease('D2', '16n', time, 0.55);
      }
      if (this.drumGrid[2][step]) {
        chSynth.triggerAttackRelease('32n', time, 0.6);
      }
      if (this.drumGrid[3][step]) {
        ohSynth.triggerAttackRelease('8n', time, 0.65);
      }

      if (this.metronomeEnabled && step % 4 === 0) {
        const pitch = step === 0 ? 'C6' : 'G5';
        const vel = step === 0 ? 0.85 : 0.45;
        this.nodes.metronomeSynth.triggerAttackRelease(pitch, '32n', time, vel);
      }

      this.stepCounter++;

      Tone.Draw.schedule(() => {
        this.currentStep = step;
        if (this.onStep) {
          this.onStep(step, bar, beat);
        }
      }, time);
    }, '16n');
  }

  // ---- Track Mix & FX Controls ----

  updateTrackMix() {
    if (!this.initialized) return;
    const Tone = this.getTone();
    const anySolo = Object.values(this.tracks).some((t) => t.solo);
    const now = Tone ? Tone.now() : 0;

    for (const track of Object.values(this.tracks)) {
      const gainNode = this.nodes.trackGains[track.id];
      if (!gainNode) continue;
      const isAudible = !track.muted && (!anySolo || track.solo);
      const target = isAudible ? sliderToGain(track.volume) : 0;
      gainNode.gain.rampTo(target, 0.02, now);
    }
  }

  setTrackVolume(trackId, volume) {
    if (!this.tracks[trackId]) return;
    this.tracks[trackId].volume = Math.max(0, Math.min(100, Number(volume)));
    this.updateTrackMix();
  }

  toggleMute(trackId) {
    if (!this.tracks[trackId]) return;
    this.tracks[trackId].muted = !this.tracks[trackId].muted;
    this.updateTrackMix();
    return this.tracks[trackId].muted;
  }

  toggleSolo(trackId) {
    if (!this.tracks[trackId]) return;
    this.tracks[trackId].solo = !this.tracks[trackId].solo;
    this.updateTrackMix();
    return this.tracks[trackId].solo;
  }

  setBpm(newBpm) {
    const clamped = Math.max(60, Math.min(180, Math.round(Number(newBpm) || 116)));
    this.bpm = clamped;
    const Tone = this.getTone();
    if (Tone && this.initialized) {
      Tone.Transport.bpm.rampTo(clamped, 0.04);
    }
    return this.bpm;
  }

  setMetronome(enabled) {
    this.metronomeEnabled = Boolean(enabled);
    return this.metronomeEnabled;
  }

  setFxTarget(target) {
    this.fxTarget = target === 'vocal_guitar' ? 'vocal_guitar' : 'master';
    if (!this.initialized) return;
    const Tone = this.getTone();
    const now = Tone.now();
    this.nodes.instrumentToFxGain.gain.rampTo(this.fxTarget === 'master' ? 1 : 0, 0.03, now);
    this.nodes.instrumentDryGain.gain.rampTo(this.fxTarget === 'master' ? 0 : 1, 0.03, now);
  }

  updateFx(param, value) {
    const num = Number(value);
    this.fx[param] = num;
    if (!this.initialized) return;

    const { eq3, delay, reverb } = this.nodes;
    if (param === 'eqLow') eq3.low.value = num;
    if (param === 'eqMid') eq3.mid.value = num;
    if (param === 'eqHigh') eq3.high.value = num;
    if (param === 'delayTime') delay.delayTime.rampTo(num, 0.04);
    if (param === 'delayFeedback') delay.feedback.rampTo(Math.min(0.8, num), 0.04);
    if (param === 'delayWet') delay.wet.rampTo(num, 0.04);
    if (param === 'reverbWet') reverb.wet.rampTo(num, 0.04);
    if (param === 'reverbDecay') {
      clearTimeout(this.reverbDebounce);
      this.reverbDebounce = setTimeout(() => {
        if (this.nodes.reverb) {
          this.nodes.reverb.decay = Math.max(0.3, Math.min(6, num));
        }
      }, 140);
    }
  }

  resetFx() {
    const defaults = {
      eqLow: 0,
      eqMid: 0,
      eqHigh: 0,
      delayTime: 0.28,
      delayFeedback: 0.28,
      delayWet: 0.18,
      reverbDecay: 1.8,
      reverbWet: 0.22,
    };
    Object.entries(defaults).forEach(([k, v]) => this.updateFx(k, v));
    return { ...this.fx };
  }

  // ---- Drum & Piano ----

  toggleDrumStep(voiceIdx, stepIdx) {
    if (voiceIdx < 0 || voiceIdx > 3 || stepIdx < 0 || stepIdx > 15) return false;
    this.drumGrid[voiceIdx][stepIdx] = !this.drumGrid[voiceIdx][stepIdx];
    return this.drumGrid[voiceIdx][stepIdx];
  }

  async previewDrumVoice(voiceIdx) {
    await this.ensureReady();
    const Tone = this.getTone();
    const now = Tone.now();
    const { kickSynth, snareNoise, snareBody, chSynth, ohSynth } = this.nodes.drums;
    if (voiceIdx === 0) kickSynth.triggerAttackRelease('C1', '8n', now, 0.95);
    if (voiceIdx === 1) {
      snareNoise.triggerAttackRelease('16n', now, 0.85);
      snareBody.triggerAttackRelease('D2', '16n', now, 0.55);
    }
    if (voiceIdx === 2) chSynth.triggerAttackRelease('32n', now, 0.65);
    if (voiceIdx === 3) ohSynth.triggerAttackRelease('8n', now, 0.7);
  }

  loadDrumPreset(presetName) {
    const preset = DRUM_PRESETS[presetName] || DRUM_PRESETS.basic;
    this.drumGrid = cloneGrid(preset);
    return this.drumGrid;
  }

  setPianoTone(toneName) {
    this.pianoTone = toneName;
    if (!this.initialized || !this.nodes.pianoSynth) return;
    if (toneName === 'electric') {
      this.nodes.pianoSynth.set({
        oscillator: { type: 'triangle8' },
        envelope: { attack: 0.012, decay: 0.35, sustain: 0.42, release: 0.65 },
      });
    } else if (toneName === 'warm') {
      this.nodes.pianoSynth.set({
        oscillator: { type: 'sine' },
        envelope: { attack: 0.03, decay: 0.45, sustain: 0.55, release: 0.9 },
      });
    } else {
      this.nodes.pianoSynth.set({
        oscillator: { type: 'fatsawtooth', count: 2, spread: 12 },
        envelope: { attack: 0.008, decay: 0.25, sustain: 0.35, release: 0.45 },
      });
    }
  }

  async pianoNoteOn(note) {
    await this.ensureReady();
    if (this.nodes.pianoSynth) {
      this.nodes.pianoSynth.triggerAttack(note, undefined, 0.78);
    }
  }

  pianoNoteOff(note) {
    if (this.initialized && this.nodes.pianoSynth) {
      this.nodes.pianoSynth.triggerRelease(note);
    }
  }

  pianoReleaseAll() {
    if (this.initialized && this.nodes.pianoSynth) {
      this.nodes.pianoSynth.releaseAll();
    }
  }

  // ---- Transport & Audio Clip Synchronization ----

  async play({ silentMode = false } = {}) {
    const Tone = await this.ensureReady();
    if (this.isPlaying) return;

    Tone.Transport.stop();
    Tone.Transport.position = 0;
    this.stepCounter = 0;
    this.currentStep = -1;

    const startTime = Tone.now() + 0.06;

    // Schedule Vocal & Guitar audio clips with manual timing offset (-250ms to +250ms)
    for (const trackId of ['vocal', 'guitar']) {
      const track = this.tracks[trackId];
      if (track.clip && track.clip.player) {
        try {
          track.clip.player.stop();
        } catch (_) {}
        const offsetSec = (track.offsetMs || 0) / 1000;
        const duration = track.clip.duration || 0;
        if (offsetSec < 0) {
          // Negative offset pulls audio earlier by skipping the start of the clip
          const bufferOffset = Math.min(Math.max(0, duration - 0.05), Math.abs(offsetSec));
          track.clip.player.start(startTime, bufferOffset);
        } else {
          // Positive offset delays the clip start relative to Transport 0:0:0
          track.clip.player.start(startTime + offsetSec, 0);
        }
      }
    }

    Tone.Transport.start(startTime);
    this.isPlaying = true;
    if (!silentMode && this.onTransportChange) {
      this.onTransportChange({ isPlaying: true, isRecording: this.isRecording });
    }
  }

  stop() {
    const Tone = this.getTone();
    if (Tone && this.initialized) {
      Tone.Transport.stop();
      Tone.Transport.position = 0;
      for (const trackId of ['vocal', 'guitar']) {
        const clip = this.tracks[trackId].clip;
        if (clip && clip.player) {
          try {
            clip.player.stop();
          } catch (_) {}
        }
      }
      this.pianoReleaseAll();
    }

    if (this.isRecording) {
      this.stopRecording();
    }

    this.isPlaying = false;
    this.stepCounter = 0;
    this.currentStep = -1;
    if (this.onStep) this.onStep(-1, 1, 1);
    if (this.onTransportChange) {
      this.onTransportChange({ isPlaying: false, isRecording: false });
    }
  }

  // ---- Microphone Input & Recording ----

  async requestMicrophone() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Browser ini tidak mendukung akses mikrofon (pastikan aplikasi dibuka melalui HTTPS atau localhost).'
      );
    }

    if (this.micStream) {
      const active = this.micStream.getTracks().some((t) => t.readyState === 'live');
      if (active) return this.micStream;
    }

    await this.ensureReady();
    const Tone = this.getTone();

    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch (err) {
      if (err.name === 'OverconstrainedError') {
        this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } else if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        throw new Error(
          'Izin mikrofon ditolak. Buka pengaturan situs di browser HP Anda lalu izinkan akses Mikrofon.'
        );
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        throw new Error('Mikrofon tidak terdeteksi di perangkat ini.');
      } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
        throw new Error('Mikrofon sedang digunakan oleh aplikasi lain. Tutup aplikasi lain lalu coba lagi.');
      } else {
        throw new Error(`Gagal mengakses mikrofon: ${err.message || 'Kesalahan tidak diketahui'}`);
      }
    }

    // Connect mic stream ONLY to an AnalyserNode for visual level meter (prevents speaker feedback loop)
    const rawCtx = Tone.context.rawContext || Tone.context;
    this.micSource = rawCtx.createMediaStreamSource(this.micStream);
    this.micAnalyser = rawCtx.createAnalyser();
    this.micAnalyser.fftSize = 256;
    this.micSource.connect(this.micAnalyser);

    return this.micStream;
  }

  getMicLevel() {
    if (!this.micAnalyser) return 0;
    const data = new Uint8Array(this.micAnalyser.frequencyBinCount);
    this.micAnalyser.getByteTimeDomainData(data);
    let maxDev = 0;
    for (let i = 0; i < data.length; i++) {
      const dev = Math.abs(data[i] - 128) / 128;
      if (dev > maxDev) maxDev = dev;
    }
    return Math.min(1, maxDev * 1.8);
  }

  _pickRecorderMimeType() {
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    if (typeof MediaRecorder === 'undefined') return '';
    for (const mime of candidates) {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    }
    return '';
  }

  async startRecording(trackId = this.armedTrackId) {
    if (trackId !== 'vocal' && trackId !== 'guitar') {
      throw new Error('Pilih track Vocal atau Guitar untuk merekam audio.');
    }
    this.armedTrackId = trackId;

    const stream = await this.requestMicrophone();
    const Tone = await this.ensureReady();

    // Mute the currently armed track during overdub recording so previous take doesn't bleed,
    // or dispose old clip when new take completes. Actually temporarily silence armed track player.
    if (this.isPlaying) {
      this.stop();
    }

    this.recordedChunks = [];
    const mimeType = this._pickRecorderMimeType();
    const options = mimeType ? { mimeType } : undefined;
    this.mediaRecorder = new MediaRecorder(stream, options);

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.recordedChunks.push(e.data);
      }
    };

    this.mediaRecorder.onstop = async () => {
      try {
        const blob = new Blob(this.recordedChunks, {
          type: this.mediaRecorder.mimeType || 'audio/webm',
        });
        if (blob.size < 100) {
          throw new Error('Rekaman terlalu singkat atau suara tidak tertangkap mikrofon.');
        }
        const arrayBuf = await blob.arrayBuffer();
        const rawCtx = Tone.context.rawContext || Tone.context;
        const audioBuffer = await rawCtx.decodeAudioData(arrayBuf);
        await this._assignClipToTrack(trackId, audioBuffer, blob.type);
      } catch (err) {
        if (this.onError) {
          this.onError(err.message || 'Gagal memproses hasil rekaman.');
        }
      }
    };

    // Start playback of accompaniment (Drums, Metronome, and the OTHER audio track)
    this.isRecording = true;
    const startTime = Tone.now() + 0.06;
    Tone.Transport.stop();
    Tone.Transport.position = 0;
    this.stepCounter = 0;

    const otherTrackId = trackId === 'vocal' ? 'guitar' : 'vocal';
    const otherTrack = this.tracks[otherTrackId];
    if (otherTrack.clip && otherTrack.clip.player) {
      try {
        otherTrack.clip.player.stop();
      } catch (_) {}
      const offsetSec = (otherTrack.offsetMs || 0) / 1000;
      if (offsetSec < 0) {
        otherTrack.clip.player.start(startTime, Math.min(otherTrack.clip.duration - 0.05, Math.abs(offsetSec)));
      } else {
        otherTrack.clip.player.start(startTime + offsetSec, 0);
      }
    }

    this.mediaRecorder.start(100);
    this.recordStartTime = performance.now();
    Tone.Transport.start(startTime);
    this.isPlaying = true;

    if (this.onTransportChange) {
      this.onTransportChange({ isPlaying: true, isRecording: true });
    }
  }

  stopRecording() {
    if (!this.isRecording) return;
    this.isRecording = false;
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch (_) {}
    }
    if (this.onTransportChange) {
      this.onTransportChange({ isPlaying: this.isPlaying, isRecording: false });
    }
  }

  async _assignClipToTrack(trackId, audioBuffer, mimeType) {
    const Tone = this.getTone();
    const track = this.tracks[trackId];
    if (!track) return;

    if (track.clip && track.clip.player) {
      try {
        track.clip.player.stop();
        track.clip.player.dispose();
      } catch (_) {}
    }

    const player = new Tone.Player(audioBuffer).connect(this.nodes.trackGains[trackId]);

    track.clip = {
      player,
      buffer: audioBuffer,
      duration: audioBuffer.duration,
      peaks: computePeaks(audioBuffer, 72),
      mimeType,
    };

    if (this.onClipSaved) {
      this.onClipSaved(trackId, track.clip);
    }
  }

  deleteClip(trackId) {
    const track = this.tracks[trackId];
    if (!track || !track.clip) return;
    try {
      track.clip.player.stop();
      track.clip.player.dispose();
    } catch (_) {}
    track.clip = null;
  }

  setTrackOffset(trackId, offsetMs) {
    const track = this.tracks[trackId];
    if (!track) return 0;
    const clamped = Math.max(-250, Math.min(250, Math.round(Number(offsetMs) || 0)));
    track.offsetMs = clamped;
    return clamped;
  }

  // ---- Master Mix Export ----

  getRecommendedExportDuration() {
    const vocalDur = this.tracks.vocal.clip ? this.tracks.vocal.clip.duration : 0;
    const guitarDur = this.tracks.guitar.clip ? this.tracks.guitar.clip.duration : 0;
    const maxClip = Math.max(vocalDur, guitarDur);
    if (maxClip > 0.5) {
      return Math.ceil(maxClip + 1.2); // include reverb/delay tail
    }
    // Default 4 bars of the drum pattern at current BPM
    return Math.max(4, Math.ceil((16 * 60) / this.bpm));
  }

  async startExportMix(durationSec) {
    await this.ensureReady();
    if (this.isExporting) return;
    if (this.isPlaying) this.stop();

    const prevMetronome = this.metronomeEnabled;
    this.metronomeEnabled = false;
    this._exportPrevMetronome = prevMetronome;

    this.isExporting = true;
    await this.nodes.masterRecorder.start();
    await this.play({ silentMode: true });

    const totalMs = Math.max(2000, Math.round(durationSec * 1000));
    this.exportTimer = setTimeout(() => {
      this.finishExportMix();
    }, totalMs);
  }

  async finishExportMix() {
    if (!this.isExporting) return null;
    clearTimeout(this.exportTimer);
    this.isExporting = false;

    const Tone = this.getTone();
    let rawRecording;
    try {
      rawRecording = await this.nodes.masterRecorder.stop();
    } finally {
      this.stop();
      this.metronomeEnabled = Boolean(this._exportPrevMetronome);
    }

    if (!rawRecording || rawRecording.size === 0) {
      if (this.onError) this.onError('Hasil rekaman export kosong. Pastikan ada suara yang aktif.');
      return null;
    }

    try {
      const arrayBuf = await rawRecording.arrayBuffer();
      const rawCtx = Tone.context.rawContext || Tone.context;
      const decoded = await rawCtx.decodeAudioData(arrayBuf);
      const wavBlob = encodeAudioBufferToWav(decoded);
      const result = {
        blob: wavBlob,
        url: URL.createObjectURL(wavBlob),
        filename: `mini-sketchpad-demo-${this.bpm}bpm.wav`,
        duration: decoded.duration,
        format: 'WAV (16-bit PCM)',
      };
      if (this.onExportComplete) this.onExportComplete(result);
      return result;
    } catch (_) {
      const ext = rawRecording.type && rawRecording.type.includes('mp4') ? 'm4a' : 'webm';
      const result = {
        blob: rawRecording,
        url: URL.createObjectURL(rawRecording),
        filename: `mini-sketchpad-demo-${this.bpm}bpm.${ext}`,
        duration: 0,
        format: ext.toUpperCase(),
      };
      if (this.onExportComplete) this.onExportComplete(result);
      return result;
    }
  }
}

export { DRUM_VOICES };
