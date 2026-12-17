(() => {
  const SLOTS = 8, MAX_SEC = 2.0;
  const NAMES = ['KICK', 'SNARE', 'HAT', 'RIM', 'TOM', 'CLAP', 'ZAP', 'SUB'];
  const BASE_PAN = [0, -0.18, 0.38, -0.45, 0.25, -0.32, 0.5, 0];

  let ctx, outNode, dGain, fxIn, fxDrive, fxDriveTrim, fxCrush, fxLP, fxHP, fxRoomWet;
  let buf = Array(SLOTS).fill(null);
  let curSlot = 0, bpm = 120, swing = 0, isPlaying = false, step = 0, timer = null, isRec = false;
  let pattern = [], grainRules = Array.from({ length: SLOTS }, () => ({ active: false, slices: [] }));
  let vol = 0.85, syncActive = false, glitchAmt = 0;

  let fxOn = false;
  let fxState = { drive: 0.25, filter: 0.5, room: 0.2, crush: 0, spread: 0.45 };

  let zeroOn = false;
  let zeroMode = 'STEP';
  let zeroState = { mix: 0.45, feed: 0.42, speed: 0.5, stab: 0.25, trim: 0.2, filter: 0.5, drop: 0 };
  let zeroTapIn, zeroLP, zeroHP, zeroWet, zeroWow, zeroFlutter, zeroNoiseGain, zeroComp;
  let zeroCapBuf = null, zeroCapWrite = 0, zeroCapProc = null, zeroEchoTimer = null;

  const STEP_RATIOS = [
    { r: -1.0, lbl: '-1× REV' },
    { r: 0.5,  lbl: '-1 OCT' },
    { r: 0.75, lbl: '-5TH' },
    { r: 1.0,  lbl: '1.0×' },
    { r: 1.5,  lbl: '+5TH' },
    { r: 2.0,  lbl: '+1 OCT' },
    { r: -2.0, lbl: '+1 OCT REV' }
  ];

  window.getDrumsBpm = () => bpm;
  window.setDrumsBpm = (val, silent = false) => {
    bpm = Math.max(40, Math.min(240, Math.round(val)));
    const disp = document.getElementById('dBpmDisp');
    const dial = document.getElementById('dDial4');
    if (disp) disp.textContent = bpm;
    if (dial) dial.style.transform = `rotate(${((bpm - 40) / 200) * 270 - 135}deg)`;
    if (!silent && window.onDrumsBpmChange) window.onDrumsBpmChange(bpm);
  };

  window.getDrumsSync = () => syncActive;
  window.setDrumsSync = (val, silent = false) => {
    syncActive = !!val;
    const dBtn = document.getElementById('dSyncBtn');
    if (dBtn) {
      dBtn.classList.toggle('on', syncActive);
      dBtn.style.background = syncActive ? 'var(--fg)' : '0';
      dBtn.style.color = syncActive ? 'var(--bg)' : 'var(--fg)';
      dBtn.style.fontWeight = syncActive ? '700' : '400';
    }
    const sBtn = document.getElementById('sSyncBtn');
    if (sBtn) sBtn.classList.toggle('on', syncActive);
    if (window.onDrumsSyncChange) window.onDrumsSyncChange(syncActive, isPlaying);
    if (!silent && syncActive && window.onDrumsBpmChange) window.onDrumsBpmChange(bpm);
  };

  function makeDriveCurve(amount) {
    const n = 1024, c = new Float32Array(n);
    const k = 1 + amount * 28;
    const norm = Math.tanh(k);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      c[i] = amount <= 0.005 ? x : Math.tanh(k * x) / norm;
    }
    return c;
  }

  function makeCrushCurve(amount) {
    const n = 1024, c = new Float32Array(n);
    if (amount <= 0.01) {
      for (let i = 0; i < n; i++) c[i] = (i * 2) / n - 1;
      return c;
    }
    const steps = Math.max(3, Math.round(64 * Math.pow(1 - amount, 2.2)));
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      c[i] = Math.round(x * steps) / steps;
    }
    return c;
  }

  function makeTapeNoise(c) {
    const len = c.sampleRate * 2;
    const b = c.createBuffer(1, len, c.sampleRate);
    const d = b.getChannelData(0);
    let b0 = 0, b1 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.992 * b0 + w * 0.04;
      b1 = 0.96 * b1 + w * 0.06;
      d[i] = (b0 + b1) * 0.35 + (Math.random() < 0.0008 ? (Math.random() * 2 - 1) * 0.45 : 0);
    }
    return b;
  }

  function applyDrumsFx() {
    if (!ctx || !fxIn) return;
    const now = ctx.currentTime;
    const active = fxOn;

    const drv = active ? fxState.drive : 0;
    fxDrive.curve = makeDriveCurve(drv);
    fxDriveTrim.gain.setTargetAtTime(1 - drv * 0.42, now, 0.015);

    const cr = active ? fxState.crush : 0;
    fxCrush.curve = makeCrushCurve(cr);

    const flt = active ? fxState.filter : 0.5;
    if (flt < 0.47) {
      const hz = 160 * Math.pow(65, flt / 0.47);
      fxLP.frequency.setTargetAtTime(hz, now, 0.015);
      fxHP.frequency.setTargetAtTime(24, now, 0.015);
    } else if (flt > 0.53) {
      const hz = 40 * Math.pow(85, (flt - 0.53) / 0.47);
      fxHP.frequency.setTargetAtTime(hz, now, 0.015);
      fxLP.frequency.setTargetAtTime(18500, now, 0.015);
    } else {
      fxLP.frequency.setTargetAtTime(18500, now, 0.015);
      fxHP.frequency.setTargetAtTime(24, now, 0.015);
    }

    const rm = active ? fxState.room : 0;
    fxRoomWet.gain.setTargetAtTime(rm * 0.65, now, 0.015);
  }

  function getZeroSpeedInfo() {
    if (zeroMode === 'STEP') {
      const idx = Math.min(STEP_RATIOS.length - 1, Math.floor(zeroState.speed * STEP_RATIOS.length));
      return STEP_RATIOS[idx];
    } else {
      const r = 0.4 + zeroState.speed * 1.6;
      return { r, lbl: r.toFixed(2) + '×' };
    }
  }

  function applyZeroFx() {
    if (!ctx || !zeroWet) return;
    const now = ctx.currentTime;
    zeroWet.gain.setTargetAtTime(zeroOn ? zeroState.mix * 0.95 : 0, now, 0.02);

    const st = zeroOn ? zeroState.stab : 0;
    zeroWow.gain.setTargetAtTime(st * 0.0075, now, 0.02);
    zeroFlutter.gain.setTargetAtTime(st * 0.0022, now, 0.02);
    zeroNoiseGain.gain.setTargetAtTime(st * 0.055, now, 0.02);

    const flt = zeroState.filter;
    if (flt < 0.47) {
      const hz = 180 * Math.pow(55, flt / 0.47);
      zeroLP.frequency.setTargetAtTime(hz, now, 0.02);
      zeroHP.frequency.setTargetAtTime(28, now, 0.02);
    } else if (flt > 0.53) {
      const hz = 45 * Math.pow(75, (flt - 0.53) / 0.47);
      zeroHP.frequency.setTargetAtTime(hz, now, 0.02);
      zeroLP.frequency.setTargetAtTime(16000, now, 0.02);
    } else {
      zeroLP.frequency.setTargetAtTime(16000, now, 0.02);
      zeroHP.frequency.setTargetAtTime(28, now, 0.02);
    }
  }

  function fireZeroEcho() {
    if (!ctx || !zeroOn || !zeroCapBuf) return;
    if (zeroState.drop > 0.01 && Math.random() < zeroState.drop * 0.85) return;

    const now = ctx.currentTime;
    const sr = ctx.sampleRate;
    const capLen = zeroCapBuf.length;
    const spInfo = getZeroSpeedInfo();
    const isRev = spInfo.r < 0;
    const rate = Math.abs(spInfo.r);

    const sliceSec = Math.max(0.022, 0.55 * Math.pow(1 - zeroState.trim, 2.3));
    const sliceSamples = Math.min(capLen - 16, Math.floor(sliceSec * sr));

    const tempBuf = ctx.createBuffer(1, sliceSamples, sr);
    const dst = tempBuf.getChannelData(0);
    const src = zeroCapBuf.getChannelData(0);

    const startRead = (zeroCapWrite - sliceSamples + capLen) % capLen;
    let peak = 0;
    for (let i = 0; i < sliceSamples; i++) {
      const idx = isRev
        ? (startRead + sliceSamples - 1 - i) % capLen
        : (startRead + i) % capLen;
      const v = src[idx];
      dst[i] = v;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }

    if (peak < 0.004) return;

    const grainSrc = ctx.createBufferSource();
    const env = ctx.createGain();
    const pan = ctx.createStereoPanner();

    grainSrc.buffer = tempBuf;
    grainSrc.playbackRate.value = rate;
    grainSrc.detune.value = (Math.random() - 0.5) * zeroState.stab * 65;
    pan.pan.value = (Math.random() * 2 - 1) * 0.65;

    const playDur = sliceSec / rate;
    const att = Math.min(0.008, playDur * 0.25);
    const rel = Math.min(0.015, playDur * 0.35);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.85, now + att);
    env.gain.setValueAtTime(0.85, now + Math.max(att + 0.002, playDur - rel));
    env.gain.exponentialRampToValueAtTime(0.0001, now + playDur);

    grainSrc.connect(env);
    env.connect(pan);
    pan.connect(zeroTapIn);
    grainSrc.start(now);

    if (zeroState.feed > 0.02) {
      const fbAmt = Math.min(0.88, zeroState.feed * 0.92);
      for (let i = 0; i < sliceSamples; i++) {
        const wIdx = (zeroCapWrite + i) % capLen;
        src[wIdx] = Math.tanh(src[wIdx] + dst[i] * fbAmt);
      }
    }
  }

  function startZeroEngine() {
    if (zeroEchoTimer) clearInterval(zeroEchoTimer);
    zeroEchoTimer = setInterval(() => {
      if (!zeroOn || !ctx) return;
      fireZeroEcho();
    }, Math.max(28, Math.round(240 * Math.pow(1 - zeroState.trim, 1.6) + 28)));
  }

  window.initDrumsAudio = (audioCtx, limiterNode) => {
    if (ctx) return;
    ctx = audioCtx;
    outNode = limiterNode;

    fxIn = ctx.createGain();
    fxDrive = ctx.createWaveShaper();
    fxDrive.oversample = '2x';
    fxDriveTrim = ctx.createGain();
    fxCrush = ctx.createWaveShaper();

    fxHP = ctx.createBiquadFilter();
    fxHP.type = 'highpass';
    fxHP.frequency.value = 24;

    fxLP = ctx.createBiquadFilter();
    fxLP.type = 'lowpass';
    fxLP.frequency.value = 18500;
    fxLP.Q.value = 1.4;

    const roomSend = ctx.createGain();
    roomSend.gain.value = 0.45;
    const roomMerge = ctx.createChannelMerger(2);
    const roomFilter = ctx.createBiquadFilter();
    roomFilter.type = 'lowpass';
    roomFilter.frequency.value = 3400;
    fxRoomWet = ctx.createGain();
    fxRoomWet.gain.value = 0;

    [0.019, 0.027, 0.037, 0.047].forEach((t, idx) => {
      const d = ctx.createDelay(0.15);
      const fb = ctx.createGain();
      d.delayTime.value = t;
      fb.gain.value = 0.56 + idx * 0.03;
      roomSend.connect(d);
      d.connect(fb);
      fb.connect(d);
      d.connect(roomMerge, 0, idx % 2);
    });
    roomMerge.connect(roomFilter);
    roomFilter.connect(fxRoomWet);

    zeroCapBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    zeroCapProc = ctx.createScriptProcessor(1024, 1, 1);
    zeroCapProc.onaudioprocess = e => {
      const inp = e.inputBuffer.getChannelData(0);
      const cap = zeroCapBuf.getChannelData(0);
      const len = cap.length;
      for (let i = 0; i < inp.length; i++) {
        cap[zeroCapWrite] = cap[zeroCapWrite] * 0.35 + inp[i];
        zeroCapWrite = (zeroCapWrite + 1) % len;
      }
    };
    const silentSink = ctx.createGain();
    silentSink.gain.value = 0;
    zeroCapProc.connect(silentSink);
    silentSink.connect(ctx.destination);

    zeroTapIn = ctx.createGain();
    const hDelay = ctx.createDelay(0.1);
    hDelay.delayTime.value = 0.018;
    const wowOsc = ctx.createOscillator();
    const fltOsc = ctx.createOscillator();
    wowOsc.frequency.value = 0.75;
    fltOsc.type = 'triangle';
    fltOsc.frequency.value = 6.8;
    zeroWow = ctx.createGain();
    zeroFlutter = ctx.createGain();
    wowOsc.connect(zeroWow);
    zeroWow.connect(hDelay.delayTime);
    fltOsc.connect(zeroFlutter);
    zeroFlutter.connect(hDelay.delayTime);
    wowOsc.start();
    fltOsc.start();

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = makeTapeNoise(ctx);
    noiseSrc.loop = true;
    zeroNoiseGain = ctx.createGain();
    zeroNoiseGain.gain.value = 0;
    noiseSrc.connect(zeroNoiseGain);
    noiseSrc.start();

    zeroHP = ctx.createBiquadFilter();
    zeroHP.type = 'highpass';
    zeroLP = ctx.createBiquadFilter();
    zeroLP.type = 'lowpass';
    zeroLP.Q.value = 1.5;

    zeroComp = ctx.createDynamicsCompressor();
    zeroComp.threshold.value = -10;
    zeroComp.ratio.value = 8;

    zeroWet = ctx.createGain();
    zeroWet.gain.value = 0;

    zeroTapIn.connect(hDelay);
    zeroNoiseGain.connect(hDelay);
    hDelay.connect(zeroHP);
    zeroHP.connect(zeroLP);
    zeroLP.connect(zeroComp);
    zeroComp.connect(zeroWet);

    dGain = ctx.createGain();
    dGain.gain.value = vol;

    fxIn.connect(fxDrive);
    fxDrive.connect(fxDriveTrim);
    fxDriveTrim.connect(fxCrush);
    fxCrush.connect(fxHP);
    fxHP.connect(fxLP);

    fxLP.connect(dGain);
    fxLP.connect(roomSend);
    fxLP.connect(zeroCapProc);
    fxRoomWet.connect(dGain);
    zeroWet.connect(dGain);
    dGain.connect(outNode);

    applyDrumsFx();
    applyZeroFx();
    startZeroEngine();
    generateDefaultBank();
    mutatePattern();
  };

  function trimSilence(audioBuffer) {
    const sr = audioBuffer.sampleRate;
    const ch0 = audioBuffer.getChannelData(0);
    const thresh = 0.015;
    let startIdx = 0;
    for (let i = 0; i < ch0.length; i++) {
      if (Math.abs(ch0[i]) > thresh) {
        startIdx = Math.max(0, i - Math.floor(sr * 0.003));
        break;
      }
    }
    const maxLen = Math.floor(sr * MAX_SEC);
    const newLen = Math.min(maxLen, Math.max(Math.floor(sr * 0.05), ch0.length - startIdx));
    const trimmed = ctx.createBuffer(audioBuffer.numberOfChannels, newLen, sr);
    for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
      const src = audioBuffer.getChannelData(c);
      const dst = trimmed.getChannelData(c);
      for (let i = 0; i < newLen; i++) dst[i] = src[startIdx + i] || 0;
    }
    return trimmed;
  }

  function generateDefaultBank() {
    const sr = ctx.sampleRate;
    for (let s = 0; s < SLOTS; s++) {
      const len = Math.floor(sr * 0.45);
      const b = ctx.createBuffer(1, len, sr);
      const d = b.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        if (s === 0) d[i] = Math.sin(2 * Math.PI * (140 * Math.exp(-t * 22) + 42) * t) * Math.exp(-t * 9);
        else if (s === 1) d[i] = ((Math.random() * 2 - 1) * 0.7 + Math.sin(2 * Math.PI * 190 * t) * 0.5) * Math.exp(-t * 14);
        else if (s === 2) d[i] = (Math.random() * 2 - 1) * Math.exp(-t * 45) * 0.6;
        else if (s === 3) d[i] = Math.sin(2 * Math.PI * 820 * t) * Math.exp(-t * 35) * 0.7;
        else if (s === 4) d[i] = Math.sin(2 * Math.PI * (110 * Math.exp(-t * 10) + 65) * t) * Math.exp(-t * 8);
        else if (s === 5) d[i] = (Math.random() * 2 - 1) * (0.5 + 0.5 * Math.sin(t * 180)) * Math.exp(-t * 12);
        else if (s === 6) d[i] = Math.sin(2 * Math.PI * (900 * Math.exp(-t * 18)) * t) * Math.exp(-t * 15) * 0.6;
        else d[i] = Math.sin(2 * Math.PI * 55 * t) * Math.exp(-t * 5) * 0.8;
      }
      buf[s] = b;
    }
  }

  function mutatePattern() {
    const activeSlots = buf.map((b, i) => b ? i : -1).filter(i => i >= 0);
    if (!activeSlots.length) return;
    pattern = Array.from({ length: 16 }, (_, idx) => {
      const prob = idx % 4 === 0 ? 0.85 : (idx % 2 === 0 ? 0.55 : 0.35);
      if (Math.random() > prob) return null;
      const slot = idx === 0 ? 0 : activeSlots[Math.floor(Math.random() * activeSlots.length)];
      return {
        slot,
        vel: 0.6 + Math.random() * 0.4,
        panJitter: (Math.random() * 2 - 1) * 0.45,
        gSeed: Math.random()
      };
    });
  }

  function mutateGranular(reset = false) {
    for (let s = 0; s < SLOTS; s++) {
      if (reset || !buf[s]) {
        grainRules[s] = { active: false, slices: [] };
        continue;
      }
      const totalDur = buf[s].duration;
      const count = Math.random() > 0.45 ? 3 : 2;
      const sliceDur = totalDur / count;
      const slices = Array.from({ length: count }, () => ({
        offset: Math.random() * Math.max(0.01, totalDur - sliceDur),
        dur: sliceDur,
        rate: [0.5, 0.75, 1, 1, 1.5, 2][Math.floor(Math.random() * 6)],
        pan: (Math.random() * 1.6) - 0.8
      }));
      grainRules[s] = { active: true, slices };
    }
  }

  function calcSlotPan(slotIdx, panJitter = 0) {
    if (slotIdx === 0 || slotIdx === 7) return 0;
    const spread = fxState.spread;
    const raw = (BASE_PAN[slotIdx] * 1.6 + panJitter) * spread;
    return Math.max(-0.95, Math.min(0.95, raw));
  }

  function triggerSlot(slotIdx, vel = 1.0, panJitter = 0, glitchMode = 'NONE', stepSec = 0.125) {
    if (!ctx || !buf[slotIdx]) return;
    const now = ctx.currentTime;
    const sample = buf[slotIdx];
    const rule = grainRules[slotIdx];
    const basePan = calcSlotPan(slotIdx, panJitter);

    if (glitchMode === 'SCRATCH') {
      const sr = ctx.sampleRate;
      const len = Math.min(sample.length, Math.floor(sr * Math.min(0.32, stepSec * 1.6)));
      if (len < 64) return;
      const revBuf = ctx.createBuffer(1, len, sr);
      const dst = revBuf.getChannelData(0);
      const src = sample.getChannelData(0);
      const isRev = Math.random() > 0.35;
      for (let i = 0; i < len; i++) {
        dst[i] = isRev ? src[len - 1 - i] : src[i];
      }
      const sSrc = ctx.createBufferSource();
      const sGain = ctx.createGain();
      const sPan = ctx.createStereoPanner();
      sSrc.buffer = revBuf;
      sPan.pan.value = basePan;

      const startRate = isRev ? 1.85 : 0.45;
      const endRate = isRev ? 0.32 : 2.1;
      sSrc.playbackRate.setValueAtTime(startRate, now);
      sSrc.playbackRate.exponentialRampToValueAtTime(endRate, now + (len / sr));

      sGain.gain.setValueAtTime(vel, now);
      sGain.gain.exponentialRampToValueAtTime(0.001, now + (len / sr) * 1.15);

      sSrc.connect(sGain);
      sGain.connect(sPan);
      sPan.connect(fxIn);
      sSrc.start(now);
      return;
    }

    if (glitchMode === 'STUTTER') {
      const repeats = Math.random() > 0.45 ? 3 : 4;
      const subStep = stepSec / repeats;
      for (let r = 0; r < repeats; r++) {
        const t0 = now + r * subStep;
        const sSrc = ctx.createBufferSource();
        const sGain = ctx.createGain();
        const sPan = ctx.createStereoPanner();
        sSrc.buffer = sample;
        sSrc.playbackRate.value = 1 + (r * 0.12);
        sPan.pan.value = Math.max(-0.95, Math.min(0.95, basePan + (r % 2 === 0 ? -0.35 : 0.35)));
        const rVel = vel * (1 - r * 0.16);
        sGain.gain.setValueAtTime(rVel, t0);
        sGain.gain.exponentialRampToValueAtTime(0.001, t0 + subStep * 0.92);
        sSrc.connect(sGain);
        sGain.connect(sPan);
        sPan.connect(fxIn);
        sSrc.start(t0, 0, subStep);
      }
      return;
    }

    if (!rule || !rule.active) {
      const src = ctx.createBufferSource();
      const g = ctx.createGain();
      const pan = ctx.createStereoPanner();
      src.buffer = sample;
      g.gain.value = vel;
      pan.pan.value = basePan;
      src.connect(g);
      g.connect(pan);
      pan.connect(fxIn);
      src.start(now);
    } else {
      let cursor = now;
      rule.slices.forEach(sl => {
        const src = ctx.createBufferSource();
        const g = ctx.createGain();
        const pan = ctx.createStereoPanner();
        src.buffer = sample;
        src.playbackRate.value = sl.rate;
        const slicePan = (slotIdx === 0 || slotIdx === 7)
          ? sl.pan * 0.25 * fxState.spread
          : Math.max(-0.95, Math.min(0.95, basePan * 0.5 + sl.pan * fxState.spread));
        pan.pan.value = slicePan;

        const playLen = sl.dur;
        g.gain.setValueAtTime(0.001, cursor);
        g.gain.linearRampToValueAtTime(vel, cursor + 0.006);
        g.gain.setValueAtTime(vel, cursor + Math.max(0.007, playLen - 0.01));
        g.gain.exponentialRampToValueAtTime(0.001, cursor + playLen);

        src.connect(g);
        g.connect(pan);
        pan.connect(fxIn);
        src.start(cursor, Math.min(sl.offset, Math.max(0, sample.duration - 0.02)), playLen * sl.rate);
        cursor += playLen;
      });
    }
  }

  function toggleDrumsPlay() {
    if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
    isPlaying = !isPlaying;
    const btn = document.getElementById('dPlay');
    if (btn) {
      btn.textContent = isPlaying ? '■' : '▶';
      btn.classList.toggle('on', isPlaying);
    }
    if (window.onDrumsSyncChange) window.onDrumsSyncChange(syncActive, isPlaying);

    if (isPlaying) {
      step = 0;
      const tick = () => {
        if (!isPlaying) return;

        const baseStepMs = (60 / bpm / 4) * 1000;
        const swingOffset = baseStepMs * 0.62 * (swing / 100);
        const stepMs = (step % 2 === 0) ? (baseStepMs + swingOffset) : (baseStepMs - swingOffset);
        const stepSec = stepMs / 1000;

        const ev = pattern[step];
        const gProb = glitchAmt / 100;
        let hitSlot = -1;

        if (ev) {
          const isDrop = step !== 0 && gProb > 0.05 && Math.random() < gProb * 0.36;
          if (!isDrop) {
            let gMode = 'NONE';
            if (gProb > 0.02 && Math.random() < gProb * 0.68) {
              gMode = Math.random() > 0.48 ? 'SCRATCH' : 'STUTTER';
            }
            triggerSlot(ev.slot, ev.vel, ev.panJitter || 0, gMode, stepSec);
            hitSlot = ev.slot;
          }
        } else if (gProb > 0.25 && Math.random() < (gProb - 0.25) * 0.32) {
          const activeSlots = buf.map((b, i) => b ? i : -1).filter(i => i >= 0);
          if (activeSlots.length) {
            const rndSlot = activeSlots[Math.floor(Math.random() * activeSlots.length)];
            triggerSlot(rndSlot, 0.55, (Math.random() * 2 - 1) * 0.6, 'SCRATCH', stepSec);
            hitSlot = rndSlot;
          }
        }

        if (syncActive && window.onDrumsClockStep) {
          window.onDrumsClockStep(step, stepSec, hitSlot);
        }

        const led = document.getElementById('dStep');
        if (led) led.textContent = `STEP ${String(step + 1).padStart(2, '0')}/16`;

        step = (step + 1) % 16;
        timer = setTimeout(tick, Math.max(20, stepMs));
      };
      tick();
    } else {
      clearTimeout(timer);
    }
  }

  window.mountDrumsUI = () => {
    const root = document.getElementById('drumView');
    if (!root) return;
    root.innerHTML = `
      <div class="top">
        <div style="display:flex;align-items:center;gap:8px">
          <button class="wb" id="toSynth">‹ SYNTH</button>
          <div><h1>DRUMS</h1><div class="st" id="dSt">8 слотов • 2.0с • Trim ON</div></div>
        </div>
        <div class="tc">
          <button class="pb" id="dPlay">▶</button>
        </div>
      </div>

      <div style="border:1px solid var(--line);background:var(--panel);padding:10px 8px;display:grid;grid-template-columns:64px 1fr 64px;align-items:center;gap:6px">
        <!-- Левый угол: Конечный энкодер FX-GLITCH (52x52, ход 270° от -135° до +135°) -->
        <div class="kcol" style="gap:4px">
          <div style="font-size:9px;color:var(--fg);letter-spacing:.5px" id="dGlDisp">0%</div>
          <div class="enc" id="dGlEnc" style="width:52px;height:52px;cursor:ns-resize" title="FX-GLITCH (потяните вверх/вниз, двойной клик = 0%)">
            <div class="dial" id="dGlDial" style="width:38px;height:38px"><div class="mark"></div></div>
          </div>
          <div class="hint" style="font-size:7px;line-height:1.1">FX-GLITCH</div>
        </div>

        <!-- Центр: Банк сэмплов и Бесконечный Энкодер 1 -->
        <div style="display:flex;flex-direction:column;align-items:center;gap:7px">
          <div style="display:flex;align-items:center;gap:10px">
            <button class="pb" id="dPrev" style="width:34px;height:34px" title="Прослушать сэмпл">▶</button>
            <div style="border:1px solid var(--fg);padding:3px 10px;text-align:center;min-width:86px">
              <div style="font-size:14px;letter-spacing:2px" id="dSlotDisp">01</div>
              <div style="font-size:7.5px;color:var(--dim)" id="dSlotName">KICK (0.45с)</div>
            </div>
            <button class="pb" id="dRec" style="width:34px;height:34px" title="Запись с микрофона 2с">●</button>
          </div>
          <div class="enc" id="dEnc1" style="width:82px;height:82px"><div class="dial" id="dDial1" style="width:62px;height:62px"><div class="mark"></div></div></div>
          <div style="display:flex;gap:8px;align-items:center">
            <label class="wb" style="height:22px;font-size:9px;padding:0 10px" for="dFin">[FILE]</label>
            <input type="file" id="dFin" accept="audio/*" style="display:none">
            <button class="wb" id="dSyncBtn" style="height:22px;font-size:9px;padding:0 10px" title="Привязать гранулы SYNTH к ритму DRUMS">[SYNC]</button>
          </div>
        </div>

        <!-- Правый угол: Конечный энкодер VOL (52x52, ход 270° от -135° до +135°) -->
        <div class="kcol" style="gap:4px">
          <div style="font-size:9px;color:var(--fg);letter-spacing:.5px" id="dVolV">85%</div>
          <div class="enc" id="dVolB" style="width:52px;height:52px;cursor:ns-resize" title="Громкость DRUMS (потяните вверх/вниз, двойной клик = 85%)">
            <div class="dial" id="dVolK" style="width:38px;height:38px"><div class="mark"></div></div>
          </div>
          <div class="hint" style="font-size:7px;line-height:1.1">VOL</div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1.15fr 1fr;gap:8px;align-items:center">
        <!-- Бесконечный энкодер Ритм-паттерн -->
        <div class="kcol" style="border:1px solid var(--line);padding:6px">
          <div class="enc" id="dEnc2" style="width:66px;height:66px"><div class="dial" id="dDial2" style="width:48px;height:48px"><div class="mark"></div></div></div>
          <div class="hint" style="margin-top:4px">Ритм-паттерн</div>
        </div>

        <!-- Центральный блок: Конечные энкодеры BPM (40-240) и SWING (0%-100%) -->
        <div style="border:1px solid var(--line);padding:6px;display:grid;grid-template-columns:1fr 1fr;gap:4px">
          <div class="kcol">
            <div style="border:1px solid var(--hi);padding:1px 5px;font-size:10px;margin-bottom:3px" id="dBpmDisp">${bpm}</div>
            <div class="enc" id="dEnc4" style="width:46px;height:46px;cursor:ns-resize" title="BPM 40-240 (потяните вверх/вниз, двойной клик = 120)">
              <div class="dial" id="dDial4" style="width:32px;height:32px"><div class="mark"></div></div>
            </div>
            <div class="hint" style="margin-top:3px">BPM</div>
          </div>
          <div class="kcol">
            <div style="border:1px solid var(--hi);padding:1px 5px;font-size:10px;margin-bottom:3px" id="dSwgDisp">0%</div>
            <div class="enc" id="dEnc5" style="width:46px;height:46px;cursor:ns-resize" title="SWING 0-100% (потяните вверх/вниз, двойной клик = 0%)">
              <div class="dial" id="dDial5" style="width:32px;height:32px"><div class="mark"></div></div>
            </div>
            <div class="hint" style="margin-top:3px">SWING</div>
          </div>
        </div>

        <!-- Бесконечный энкодер Грануляция -->
        <div class="kcol" style="border:1px solid var(--line);padding:6px">
          <div class="enc" id="dEnc3" style="width:66px;height:66px"><div class="dial" id="dDial3" style="width:48px;height:48px"><div class="mark"></div></div></div>
          <div class="hint" style="margin-top:4px">Грануляция</div>
        </div>
      </div>

      <div class="mem" id="dFxBox">
        <div class="mhead" id="dFxHead" style="cursor:pointer;border-bottom:0;padding-bottom:0">
          <span class="mtitle">▸ DRUMS // FX &amp; PAN</span>
          <button class="mtog" id="dFxTog">BYPASS</button>
        </div>
        <div class="mgrid off" id="dFxGrid" style="display:none;border-top:1px solid var(--line);padding-top:7px;margin-top:4px">
          <div class="frow"><label>Punch / Drive</label><input type="range" id="dDrvS" min="0" max="100" value="25"><span id="dDrvV">25%</span></div>
          <div class="frow"><label>Filter LP/HP</label><input type="range" id="dFltS" min="0" max="100" value="50"><span id="dFltV">THRU</span></div>
          <div class="frow"><label>Short Room</label><input type="range" id="dRomS" min="0" max="100" value="20"><span id="dRomV">20%</span></div>
          <div class="frow"><label>Bit-Crush</label><input type="range" id="dCrsS" min="0" max="100" value="0"><span id="dCrsV">0%</span></div>
          <div class="frow"><label>Stereo Pan</label><input type="range" id="dPanS" min="0" max="100" value="45"><span id="dPanV">45%</span></div>
        </div>
      </div>

      <div class="mem" id="dZeroBox">
        <div class="mhead" id="dZeroHead" style="cursor:pointer;border-bottom:0;padding-bottom:0">
          <span class="mtitle">▸ ZERO // ECHO</span>
          <button class="mtog" id="dZeroTog">BYPASS</button>
        </div>
        <div class="mgrid off" id="dZeroGrid" style="display:none;border-top:1px solid var(--line);padding-top:7px;margin-top:4px">
          <div class="frow"><label>Echo Mix</label><input type="range" id="zMixS" min="0" max="100" value="45"><span id="zMixV">45%</span></div>
          <div class="frow"><label>Feedback</label><input type="range" id="zFedS" min="0" max="100" value="42"><span id="zFedV">42%</span></div>
          <div style="display:grid;grid-template-columns:72px 46px 1fr 48px;align-items:center;gap:5px;font-size:10px">
            <label style="color:var(--dim);text-transform:uppercase">Speed</label>
            <button class="sbtn on" id="zSpdMode" style="padding:2px 0;font-size:8px">STEP</button>
            <input type="range" id="zSpdS" min="0" max="100" value="50">
            <span id="zSpdV" style="text-align:right;font-size:8.5px">1.0×</span>
          </div>
          <div class="frow"><label>Stability</label><input type="range" id="zStbS" min="0" max="100" value="25"><span id="zStbV">25%</span></div>
          <div class="frow"><label>Trimmer</label><input type="range" id="zTrmS" min="0" max="100" value="20"><span id="zTrmV">20%</span></div>
          <div class="frow"><label>Filter LP/HP</label><input type="range" id="zFltS" min="0" max="100" value="50"><span id="zFltV">THRU</span></div>
          <div class="frow"><label>Dropper</label><input type="range" id="zDrpS" min="0" max="100" value="0"><span id="zDrpV">0%</span></div>
        </div>
      </div>

      <div class="tel">
        <div class="tcell"><div class="tlbl">Секвенсор</div><div class="tval" id="dStep">STOP</div></div>
        <div class="tcell"><div class="tlbl">Деструктор</div><div class="tval" id="dGrSt">ЧИСТЫЙ</div></div>
        <div class="tcell"><div class="tlbl">Сброс гранул</div><div class="tval" id="dGrRst" style="cursor:pointer;text-decoration:underline">СБРОСИТЬ</div></div>
      </div>
    `;

    const bindPanel = (headId, gridId, togId, titleBase, onToggle) => {
      let open = false;
      const head = document.getElementById(headId);
      const grid = document.getElementById(gridId);
      const title = head.querySelector('.mtitle');
      const tog = document.getElementById(togId);
      const setOpen = v => {
        open = v;
        grid.style.display = open ? 'flex' : 'none';
        head.style.borderBottom = open ? '1px solid var(--line)' : '0';
        head.style.paddingBottom = open ? '6px' : '0';
        title.textContent = (open ? '▾ ' : '▸ ') + titleBase;
      };
      head.onclick = e => { if (e.target !== tog) setOpen(!open); };
      tog.onclick = () => {
        if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
        const isOn = onToggle();
        tog.textContent = isOn ? 'ACTIVE' : 'BYPASS';
        tog.classList.toggle('on', isOn);
        grid.classList.toggle('off', !isOn);
        if (isOn && !open) setOpen(true);
      };
    };

    bindPanel('dFxHead', 'dFxGrid', 'dFxTog', 'DRUMS // FX & PAN', () => {
      fxOn = !fxOn;
      applyDrumsFx();
      return fxOn;
    });

    document.getElementById('dDrvS').oninput = e => {
      document.getElementById('dDrvV').textContent = e.target.value + '%';
      fxState.drive = e.target.value * 0.01;
      applyDrumsFx();
    };
    document.getElementById('dFltS').oninput = e => {
      const v = +e.target.value;
      document.getElementById('dFltV').textContent = v < 47 ? `LP ${Math.round((47 - v) / 47 * 100)}%` : (v > 53 ? `HP ${Math.round((v - 53) / 47 * 100)}%` : 'THRU');
      fxState.filter = v * 0.01;
      applyDrumsFx();
    };
    document.getElementById('dRomS').oninput = e => {
      document.getElementById('dRomV').textContent = e.target.value + '%';
      fxState.room = e.target.value * 0.01;
      applyDrumsFx();
    };
    document.getElementById('dCrsS').oninput = e => {
      document.getElementById('dCrsV').textContent = e.target.value + '%';
      fxState.crush = e.target.value * 0.01;
      applyDrumsFx();
    };
    document.getElementById('dPanS').oninput = e => {
      document.getElementById('dPanV').textContent = e.target.value + '%';
      fxState.spread = e.target.value * 0.01;
    };

    bindPanel('dZeroHead', 'dZeroGrid', 'dZeroTog', 'ZERO // ECHO', () => {
      zeroOn = !zeroOn;
      applyZeroFx();
      if (zeroOn) startZeroEngine();
      return zeroOn;
    });

    const updSpeedLabel = () => {
      document.getElementById('zSpdV').textContent = getZeroSpeedInfo().lbl;
    };

    document.getElementById('zMixS').oninput = e => {
      document.getElementById('zMixV').textContent = e.target.value + '%';
      zeroState.mix = e.target.value * 0.01;
      applyZeroFx();
    };
    document.getElementById('zFedS').oninput = e => {
      document.getElementById('zFedV').textContent = e.target.value + '%';
      zeroState.feed = e.target.value * 0.01;
    };
    document.getElementById('zSpdMode').onclick = () => {
      zeroMode = zeroMode === 'STEP' ? 'SMOOTH' : 'STEP';
      const b = document.getElementById('zSpdMode');
      b.textContent = zeroMode;
      b.classList.toggle('on', zeroMode === 'STEP');
      updSpeedLabel();
    };
    document.getElementById('zSpdS').oninput = e => {
      zeroState.speed = e.target.value * 0.01;
      updSpeedLabel();
    };
    document.getElementById('zStbS').oninput = e => {
      document.getElementById('zStbV').textContent = e.target.value + '%';
      zeroState.stab = e.target.value * 0.01;
      applyZeroFx();
    };
    document.getElementById('zTrmS').oninput = e => {
      document.getElementById('zTrmV').textContent = e.target.value + '%';
      zeroState.trim = e.target.value * 0.01;
      if (zeroOn) startZeroEngine();
    };
    document.getElementById('zFltS').oninput = e => {
      const v = +e.target.value;
      document.getElementById('zFltV').textContent = v < 47 ? `LP ${Math.round((47 - v) / 47 * 100)}%` : (v > 53 ? `HP ${Math.round((v - 53) / 47 * 100)}%` : 'THRU');
      zeroState.filter = v * 0.01;
      applyZeroFx();
    };
    document.getElementById('zDrpS').oninput = e => {
      document.getElementById('zDrpV').textContent = e.target.value + '%';
      zeroState.drop = e.target.value * 0.01;
    };

    document.getElementById('dSyncBtn').onclick = () => {
      window.setDrumsSync(!syncActive);
      document.getElementById('dSt').textContent = syncActive ? 'SYNC: SYNTH привязан к ритму' : '8 слотов • 2.0с • Trim ON';
    };

    const updSlotUI = () => {
      document.getElementById('dSlotDisp').textContent = String(curSlot + 1).padStart(2, '0');
      const dur = buf[curSlot] ? buf[curSlot].duration.toFixed(2) + 'с' : 'ПУСТО';
      document.getElementById('dSlotName').textContent = `${NAMES[curSlot]} (${dur})`;
    };

    // Бесконечный энкодер (круговое вращение для перебора слотов и мутаций)
    const bindInfiniteWheel = (elId, dialId, onStep) => {
      const el = document.getElementById(elId), dial = document.getElementById(dialId);
      let drag = false, lastA = 0, rot = 0, acc = 0;
      const getA = (x, y) => {
        const r = el.getBoundingClientRect();
        return Math.atan2(y - r.top - r.height / 2, x - r.left - r.width / 2) * 57.2958;
      };
      const start = (x, y) => { if (!ctx && window.bootShiningAudio) window.bootShiningAudio(); drag = true; lastA = getA(x, y); };
      const move = (x, y) => {
        if (!drag) return;
        const a = getA(x, y);
        let d = a - lastA;
        if (d > 180) d -= 360;
        if (d < -180) d += 360;
        rot += d; acc += d; lastA = a;
        dial.style.transform = `rotate(${rot}deg)`;
        if (Math.abs(acc) >= 24) {
          onStep(acc > 0 ? 1 : -1);
          acc = 0;
        }
      };
      el.addEventListener('mousedown', e => start(e.clientX, e.clientY));
      el.addEventListener('touchstart', e => { e.preventDefault(); start(e.touches[0].clientX, e.touches[0].clientY); });
      window.addEventListener('mousemove', e => move(e.clientX, e.clientY));
      window.addEventListener('touchmove', e => { if (e.touches[0]) move(e.touches[0].clientX, e.touches[0].clientY); });
      window.addEventListener('mouseup', () => drag = false);
      window.addEventListener('touchend', () => drag = false);
    };

    // Конечный потенциометр (ход 270° от -135° до +135° с жесткими упорами, вертикальный драг как на SYNTH)
    const bindFinitePot = (elId, getVal, setVal, defVal, sens) => {
      const el = document.getElementById(elId);
      let drag = false, startY = 0, startVal = defVal;
      const start = (y) => {
        if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
        drag = true;
        startY = y;
        startVal = getVal();
      };
      const move = (y) => {
        if (!drag) return;
        setVal(startVal + (startY - y) * sens);
      };
      el.addEventListener('mousedown', e => start(e.clientY));
      el.addEventListener('touchstart', e => { e.preventDefault(); start(e.touches[0].clientY); });
      el.addEventListener('dblclick', () => setVal(defVal));
      window.addEventListener('mousemove', e => move(e.clientY));
      window.addEventListener('touchmove', e => { if (e.touches[0]) move(e.touches[0].clientY); });
      window.addEventListener('mouseup', () => drag = false);
      window.addEventListener('touchend', () => drag = false);
    };

    // Бесконечные энкодеры (Слоты, Ритм-паттерн, Грануляция)
    bindInfiniteWheel('dEnc1', 'dDial1', dir => {
      curSlot = (curSlot + dir + SLOTS) % SLOTS;
      updSlotUI();
    });

    bindInfiniteWheel('dEnc2', 'dDial2', () => {
      mutatePattern();
      document.getElementById('dSt').textContent = 'Паттерн обновлен';
    });

    bindInfiniteWheel('dEnc3', 'dDial3', () => {
      mutateGranular(false);
      document.getElementById('dGrSt').textContent = '2-3 ГРАНУЛЫ';
    });

    // 1. Конечный энкодер FX-GLITCH (0% - 100%, угол -135° ... +135°)
    const glDial = document.getElementById('dGlDial');
    const glDisp = document.getElementById('dGlDisp');
    const setGlitchUI = v => {
      glitchAmt = Math.max(0, Math.min(100, Math.round(v)));
      glDisp.textContent = glitchAmt + '%';
      glDial.style.transform = `rotate(${(glitchAmt / 100) * 270 - 135}deg)`;
    };
    setGlitchUI(0);
    bindFinitePot('dGlEnc', () => glitchAmt, setGlitchUI, 0, 0.65);

    // 2. Конечный энкодер VOL (0% - 100%, угол -135° ... +135°)
    const vKnob = document.getElementById('dVolK');
    const vVal = document.getElementById('dVolV');
    const setVolUI = v => {
      vol = Math.max(0, Math.min(1, v));
      vVal.textContent = Math.round(vol * 100) + '%';
      vKnob.style.transform = `rotate(${vol * 270 - 135}deg)`;
      if (dGain && ctx) dGain.gain.setTargetAtTime(vol, ctx.currentTime, 0.015);
    };
    setVolUI(vol);
    bindFinitePot('dVolB', () => vol, setVolUI, 0.85, 0.007);

    // 3. Конечный энкодер BPM (40 - 240, угол -135° ... +135°)
    window.setDrumsBpm(bpm, true);
    bindFinitePot('dEnc4', () => bpm, v => window.setDrumsBpm(v), 120, 0.8);

    // 4. Конечный энкодер SWING (0% - 100%, угол -135° ... +135°)
    const swgDial = document.getElementById('dDial5');
    const swgDisp = document.getElementById('dSwgDisp');
    const setSwingUI = v => {
      swing = Math.max(0, Math.min(100, Math.round(v)));
      swgDisp.textContent = swing + '%';
      swgDial.style.transform = `rotate(${(swing / 100) * 270 - 135}deg)`;
    };
    setSwingUI(0);
    bindFinitePot('dEnc5', () => swing, setSwingUI, 0, 0.65);

    document.getElementById('dPlay').onclick = toggleDrumsPlay;
    document.getElementById('dPrev').onclick = () => {
      if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
      triggerSlot(curSlot, 0.95, 0);
    };
    document.getElementById('dGrRst').onclick = () => {
      mutateGranular(true);
      document.getElementById('dGrSt').textContent = 'ЧИСТЫЙ';
    };

    document.getElementById('dRec').onclick = async () => {
      if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
      if (isRec) return;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mr = new MediaRecorder(stream), chunks = [];
        isRec = true;
        const btn = document.getElementById('dRec');
        btn.classList.add('rec');
        document.getElementById('dSt').textContent = `Запись в слот 0${curSlot + 1} (2.0с)...`;
        mr.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
        mr.onstop = async () => {
          stream.getTracks().forEach(t => t.stop());
          const raw = await ctx.decodeAudioData(await new Blob(chunks).arrayBuffer());
          buf[curSlot] = trimSilence(raw);
          isRec = false;
          btn.classList.remove('rec');
          updSlotUI();
          document.getElementById('dSt').textContent = `Слот 0${curSlot + 1} записан (Trim OK)`;
        };
        mr.start();
        setTimeout(() => { if (mr.state === 'recording') mr.stop(); }, 2050);
      } catch {
        alert('Нет доступа к микрофону');
        isRec = false;
      }
    };

    document.getElementById('dFin').onchange = async e => {
      const f = e.target.files[0];
      if (!f) return;
      if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
      const raw = await ctx.decodeAudioData(await f.arrayBuffer());
      buf[curSlot] = trimSilence(raw);
      NAMES[curSlot] = f.name.slice(0, 8).toUpperCase();
      updSlotUI();
      document.getElementById('dSt').textContent = `Загружен в слот 0${curSlot + 1}`;
    };
  };
})();
