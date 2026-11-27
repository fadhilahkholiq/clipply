/**
 * @fileoverview Web Audio API mixer combining system audio and microphone audio
 * through independent GainNodes into a DynamicsCompressorNode and MediaStreamAudioDestinationNode.
 */

export class AudioMixer {
  constructor() {
    /** @type {AudioContext | null} */
    this.audioContext = null;
    /** @type {GainNode | null} */
    this.systemGainNode = null;
    /** @type {GainNode | null} */
    this.micGainNode = null;
    /** @type {BiquadFilterNode | null} */
    this.micFilterNode = null;
    /** @type {AnalyserNode | null} */
    this.micAnalyserNode = null;
    /** @type {Uint8Array | null} */
    this.micAnalyserData = null;
    /** @type {DynamicsCompressorNode | null} */
    this.compressorNode = null;
    /** @type {MediaStreamAudioDestinationNode | null} */
    this.destinationNode = null;
    /** @type {MediaStreamAudioSourceNode | null} */
    this.systemSourceNode = null;
    /** @type {MediaStreamAudioSourceNode | null} */
    this.micSourceNode = null;

    this.systemGainValue = 1;
    this.micGainValue = 1;
    this.systemMuted = false;
    this.micMuted = false;
    this.voiceCleanupEnabled = true;
  }

  /**
   * Pre-create and resume the AudioContext synchronously inside a user click gesture
   * (before getDisplayMedia picker / 3-2-1 countdown) so autoplay policies never
   * leave the mixer AudioContext suspended when recording begins.
   */
  warmUp() {
    if (this.audioContext && this.audioContext.state !== 'closed') {
      if (this.audioContext.state === 'suspended') {
        void this.audioContext.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      this.audioContext = ctx;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    } catch {
      // Ignore pre-warm errors
    }
  }

  /**
   * Wire the microphone branch with an 80Hz highpass BiquadFilterNode (when voiceCleanup is enabled)
   * and an AnalyserNode (fftSize: 256) for real-time VU metering.
   * @param {AudioContext} ctx
   * @param {MediaStreamTrack} micAudioTrack
   * @param {AudioNode | null} outputNode
   */
  #wireMicBranch(ctx, micAudioTrack, outputNode) {
    const micStream = new MediaStream([micAudioTrack]);
    const micSource = ctx.createMediaStreamSource(micStream);

    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 80;
    highpass.Q.value = 0.7;

    const micGainNode = ctx.createGain();
    micGainNode.gain.value = this.micMuted ? 0 : this.micGainValue;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;

    if (this.voiceCleanupEnabled) {
      micSource.connect(highpass);
      highpass.connect(micGainNode);
    } else {
      micSource.connect(micGainNode);
    }

    micGainNode.connect(analyser);
    if (outputNode) {
      micGainNode.connect(outputNode);
    }

    this.micSourceNode = micSource;
    this.micFilterNode = highpass;
    this.micGainNode = micGainNode;
    this.micAnalyserNode = analyser;
    this.micAnalyserData = new Uint8Array(analyser.frequencyBinCount);
  }

  /**
   * Start a lightweight mic-only AudioContext branch (zero speaker loopback)
   * so the real-time VU meter works in IDLE preview before recording starts.
   * @param {Object} params
   * @param {MediaStreamTrack | null} params.micAudioTrack
   * @param {number} [params.micGain]
   * @param {boolean} [params.voiceCleanup]
   * @returns {Promise<boolean>}
   */
  async startMicMonitor({
    micAudioTrack,
    micGain = this.micGainValue,
    voiceCleanup = this.voiceCleanupEnabled,
  }) {
    if (!micAudioTrack || micAudioTrack.readyState !== 'live') {
      await this.stopMicMonitor();
      return false;
    }

    const AudioCtx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AudioCtx) return false;

    let ctx = this.audioContext;
    if (!ctx || ctx.state === 'closed') {
      await this.dispose();
      ctx = new AudioCtx();
      this.audioContext = ctx;
    } else {
      this.#disconnectNodes();
    }

    try {
      if (ctx.state === 'suspended') {
        await Promise.race([
          ctx.resume().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 250)),
        ]);
      }
      if (ctx.state !== 'running') {
        await this.dispose();
        return false;
      }

      this.micGainValue = Math.max(0, Math.min(1.5, micGain));
      this.voiceCleanupEnabled = Boolean(voiceCleanup);
      this.micMuted = false;
      this.#wireMicBranch(ctx, micAudioTrack, null);
      return true;
    } catch {
      await this.dispose();
      return false;
    }
  }

  /**
   * Stop standalone mic preview monitor cleanly when no recording mix is active.
   */
  async stopMicMonitor() {
    if (!this.destinationNode) {
      await this.dispose();
    }
  }

  /**
   * Build a unified mixed audio track from optional system & mic tracks.
   * Returns null (without stalling MediaRecorder) when neither source is active
   * or when the browser prevents AudioContext from entering 'running' state.
   * @param {Object} params
   * @param {MediaStreamTrack | null} [params.systemAudioTrack]
   * @param {MediaStreamTrack | null} [params.micAudioTrack]
   * @param {number} [params.systemGain=1]
   * @param {number} [params.micGain=1]
   * @param {boolean} [params.voiceCleanup]
   * @returns {Promise<MediaStreamTrack | null>}
   */
  async buildMixedTrack({
    systemAudioTrack = null,
    micAudioTrack = null,
    systemGain = 1,
    micGain = 1,
    voiceCleanup = this.voiceCleanupEnabled,
  }) {
    const hasSystem = Boolean(systemAudioTrack && systemAudioTrack.readyState === 'live');
    const hasMic = Boolean(micAudioTrack && micAudioTrack.readyState === 'live');

    if (!hasSystem && !hasMic) {
      await this.dispose();
      return null;
    }

    const AudioCtx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AudioCtx) {
      await this.dispose();
      return null;
    }

    // Reuse warmed-up AudioContext if still open; otherwise reset & create fresh
    let ctx = this.audioContext;
    if (!ctx || ctx.state === 'closed') {
      await this.dispose();
      ctx = new AudioCtx();
      this.audioContext = ctx;
    } else {
      // Disconnect any prior nodes before wiring fresh tracks on the warmed context
      this.#disconnectNodes();
    }

    try {
      if (ctx.state === 'suspended') {
        // Bound resume() wait so autoplay-restricted environments never deadlock recording start
        await Promise.race([
          ctx.resume().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 250)),
        ]);
      }

      // If still suspended, a MediaStreamAudioDestinationNode emits zero frames and can stall MediaRecorder
      if (ctx.state !== 'running') {
        await this.dispose();
        return null;
      }

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.15;

      const destination = ctx.createMediaStreamDestination();
      compressor.connect(destination);

      this.compressorNode = compressor;
      this.destinationNode = destination;
      this.systemGainValue = systemGain;
      this.micGainValue = micGain;
      this.voiceCleanupEnabled = Boolean(voiceCleanup);
      this.systemMuted = false;
      this.micMuted = false;

      if (hasSystem && systemAudioTrack) {
        const sysStream = new MediaStream([systemAudioTrack]);
        const sysSource = ctx.createMediaStreamSource(sysStream);
        const sysGain = ctx.createGain();
        sysGain.gain.value = this.systemGainValue;
        sysSource.connect(sysGain);
        sysGain.connect(compressor);
        this.systemSourceNode = sysSource;
        this.systemGainNode = sysGain;
      }

      if (hasMic && micAudioTrack) {
        this.#wireMicBranch(ctx, micAudioTrack, compressor);
      }

      return destination.stream.getAudioTracks()[0] ?? null;
    } catch (err) {
      await this.dispose();
      throw err;
    }
  }

  /**
   * Toggle the 80Hz highpass BiquadFilterNode on the live microphone branch.
   * @param {boolean} enabled
   */
  setVoiceCleanup(enabled) {
    const next = Boolean(enabled);
    if (this.voiceCleanupEnabled === next) return;
    this.voiceCleanupEnabled = next;

    if (!this.micSourceNode || !this.micFilterNode || !this.micGainNode) return;
    try {
      this.micSourceNode.disconnect();
      this.micFilterNode.disconnect();
      if (next) {
        this.micSourceNode.connect(this.micFilterNode);
        this.micFilterNode.connect(this.micGainNode);
      } else {
        this.micSourceNode.connect(this.micGainNode);
      }
    } catch {
      // Ignore rewire errors if nodes are closing
    }
  }

  /**
   * Whether a live, unmuted microphone analyser is ready to sample.
   * @returns {boolean}
   */
  hasActiveMicAnalyser() {
    return Boolean(
      this.micAnalyserNode &&
        this.micAnalyserData &&
        !this.micMuted &&
        this.audioContext?.state === 'running'
    );
  }

  /**
   * Sample instantaneous normalized microphone level [0..1] from AnalyserNode.
   * @returns {number}
   */
  getMicLevel() {
    if (!this.hasActiveMicAnalyser() || !this.micAnalyserNode || !this.micAnalyserData) {
      return 0;
    }
    this.micAnalyserNode.getByteTimeDomainData(this.micAnalyserData);
    let sumSq = 0;
    const len = this.micAnalyserData.length;
    for (let i = 0; i < len; i += 1) {
      const normalized = (this.micAnalyserData[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, len));
    if (rms < 0.008) return 0;
    return Math.min(1, rms * 3.5);
  }

  /**
   * Adjust system audio gain (0..1.5).
   * @param {number} value
   */
  setSystemGain(value) {
    this.systemGainValue = Math.max(0, Math.min(1.5, value));
    if (this.systemGainNode && this.audioContext && !this.systemMuted) {
      this.systemGainNode.gain.setTargetAtTime(
        this.systemGainValue,
        this.audioContext.currentTime,
        0.02
      );
    }
  }

  /**
   * Adjust microphone audio gain (0..1.5).
   * @param {number} value
   */
  setMicGain(value) {
    this.micGainValue = Math.max(0, Math.min(1.5, value));
    if (this.micGainNode && this.audioContext && !this.micMuted) {
      this.micGainNode.gain.setTargetAtTime(
        this.micGainValue,
        this.audioContext.currentTime,
        0.02
      );
    }
  }

  /**
   * Mute or unmute system audio live.
   * @param {boolean} muted
   */
  setSystemMuted(muted) {
    this.systemMuted = Boolean(muted);
    if (this.systemGainNode && this.audioContext) {
      this.systemGainNode.gain.setTargetAtTime(
        this.systemMuted ? 0 : this.systemGainValue,
        this.audioContext.currentTime,
        0.02
      );
    }
  }

  /**
   * Mute or unmute microphone audio live.
   * @param {boolean} muted
   */
  setMicMuted(muted) {
    this.micMuted = Boolean(muted);
    if (this.micGainNode && this.audioContext) {
      this.micGainNode.gain.setTargetAtTime(
        this.micMuted ? 0 : this.micGainValue,
        this.audioContext.currentTime,
        0.02
      );
    }
  }

  /**
   * Return the unified output audio track if active.
   * @returns {MediaStreamTrack | null}
   */
  getOutputTrack() {
    return this.destinationNode?.stream.getAudioTracks()[0] ?? null;
  }

  /**
   * Stop destination tracks and disconnect all graph nodes without closing AudioContext.
   */
  #disconnectNodes() {
    if (this.destinationNode?.stream) {
      for (const track of this.destinationNode.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
    }

    const nodes = [
      this.systemSourceNode,
      this.systemGainNode,
      this.micSourceNode,
      this.micFilterNode,
      this.micGainNode,
      this.micAnalyserNode,
      this.compressorNode,
      this.destinationNode,
    ];
    for (const node of nodes) {
      if (node) {
        try {
          node.disconnect();
        } catch {
          // Ignore already-disconnected errors
        }
      }
    }

    this.systemSourceNode = null;
    this.systemGainNode = null;
    this.micSourceNode = null;
    this.micFilterNode = null;
    this.micGainNode = null;
    this.micAnalyserNode = null;
    this.micAnalyserData = null;
    this.compressorNode = null;
    this.destinationNode = null;
  }

  /**
   * Idempotently disconnect all audio nodes and close AudioContext.
   */
  async dispose() {
    this.#disconnectNodes();

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== 'closed') {
        try {
          await ctx.close();
        } catch {
          // Ignore close errors
        }
      }
    }
  }
}
