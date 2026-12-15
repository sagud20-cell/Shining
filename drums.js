(() => {
  const SLOTS = 8, MAX_SEC = 2.0;
  const NAMES = ['KICK', 'SNARE', 'HAT', 'RIM', 'TOM', 'CLAP', 'ZAP', 'SUB'];
  const BASE_PAN = [0, -0.18, 0.38, -0.45, 0.25, -0.32, 0.5, 0];

  let ctx, outNode, dGain, fxIn, fxDrive, fxDriveTrim, fxCrush, fxLP, fxHP, fxRoomWet;
  let buf = Array(SLOTS).fill(null);
  let curSlot = 0, bpm = 120, isPlaying = false, step = 0, timer = null, isRec = false;
  let pattern = [], grainRules = Array.from({ length: SLOTS }, () => ({ active: false, slices: [] }));
  let vol = 0.85;

  // FX state
  let fxOn = false;
  let fxState = { drive: 0.25, filter: 0.5, room: 0.2, crush: 0, spread: 0.45 };

  // PO-33 Punch-In FX state
  let punchFx = null; // 'LOOP8', 'LOOP16', 'SCRATCH', 'HALF', 'DROP', 'REV'
  let punchLatched = false;
  let loopAnchorStep = 0;

  window.getDrumsBpm = () => bpm;
  window.setDrumsBpm = (val, silent = false) => {
    bpm = Math.max(40, Math.min(240, Math.round(val)));
    const disp = document.getElementById('dBpmDisp');
    if (disp) disp.textContent = bpm;
    if (!silent && window.onDrumsBpmChange) window.onDrumsBpmChange(bpm);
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
      const norm = flt / 0.47;
      const hz = 160 * Math.pow(65, norm);
      fxLP.frequency.setTargetAtTime(hz, now, 0.015);
      fxHP.frequency.setTargetAtTime(24, now, 0.015);
    } else if (flt > 0.53) {
      const norm = (flt - 0.53) / 0.47;
      const hz = 40 * Math.pow(85, norm);
      fxHP.frequency.setTargetAtTime(hz, now, 0.015);
      fxLP.frequency.setTargetAtTime(18500, now, 0.015);
    } else {
      fxLP.frequency.setTargetAtTime(18500, now, 0.015);
      fxHP.frequency.setTargetAtTime(24, now, 0.015);
    }

    const rm = active ? fxState.room : 0;
    fxRoomWet.gain.setTargetAtTime(rm * 0.65, now, 0.015);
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

    dGain = ctx.createGain();
    dGain.gain.value = vol;

    fxIn.connect(fxDrive);
    fxDrive.connect(fxDriveTrim);
    fxDriveTrim.connect(fxCrush);
    fxCrush.connect(fxHP);
    fxHP.connect(fxLP);

    fxLP.connect(dGain);
    fxLP.connect(roomSend);
    fxRoomWet.connect(dGain);
    dGain.connect(outNode);

    applyDrumsFx();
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

  function makeReversedBuffer(srcBuf) {
    const rev = ctx.createBuffer(srcBuf.numberOfChannels, srcBuf.length, srcBuf.sampleRate);
    for (let c = 0; c < srcBuf.numberOfChannels; c++) {
      const s = srcBuf.getChannelData(c);
      const d = rev.getChannelData(c);
      for (let i = 0; i < srcBuf.length; i++) d[i] = s[srcBuf.length - 1 - i];
    }
    return rev;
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
      return { slot, vel: 0.6 + Math.random() * 0.4, panJitter: (Math.random() * 2 - 1) * 0.45 };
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

  function triggerSlot(slotIdx, vel = 1.0, panJitter = 0, stepNum = 0) {
    if (!ctx || !buf[slotIdx]) return;
    const now = ctx.currentTime;
    const rawSample = buf[slotIdx];
    const isRev = punchFx === 'REV';
    const sample = isRev ? makeReversedBuffer(rawSample) : rawSample;
    const rule = grainRules[slotIdx];
    const basePan = calcSlotPan(slotIdx, panJitter);

    // Модификаторы скорости/питча от PO-33 Punch-In FX
    let rateMult = 1.0;
    let scratchDrop = false;
    if (punchFx === 'HALF') rateMult = 0.55;
    else if (punchFx === 'SCRATCH') {
      rateMult = 1.25 - (stepNum % 4) * 0.22;
      scratchDrop = true;
    }

    if (!rule || !rule.active) {
      const src = ctx.createBufferSource();
      const g = ctx.createGain();
      const pan = ctx.createStereoPanner();
      src.buffer = sample;
      src.playbackRate.setValueAtTime(rateMult, now);
      if (scratchDrop) {
        src.playbackRate.exponentialRampToValueAtTime(0.28, now + Math.min(0.25, sample.duration));
      }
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
        const r = sl.rate * rateMult;
        src.playbackRate.setValueAtTime(r, cursor);
        if (scratchDrop) {
          src.playbackRate.exponentialRampToValueAtTime(Math.max(0.2, r * 0.35), cursor + sl.dur);
        }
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
        src.start(cursor, Math.min(sl.offset, Math.max(0, sample.duration - 0.02)), playLen * r);
        cursor += playLen;
      });
    }
  }

  // Секвенсор с поддержкой PO-33 Punch-In FX
  function toggleDrumsPlay() {
    if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
    isPlaying = !isPlaying;
    const btn = document.getElementById('dPlay');
    if (btn) {
      btn.textContent = isPlaying ? '■' : '▶';
      btn.classList.toggle('on', isPlaying);
    }
    if (isPlaying) {
      step = 0;
      const tick = () => {
        if (!isPlaying) return;

        let playStep = step;
        let stepIntervalMs = (60 / bpm / 4) * 1000;
        let skipHit = false;

        if (punchFx === 'LOOP8') {
          playStep = loopAnchorStep + (step % 2);
        } else if (punchFx === 'LOOP16') {
          playStep = loopAnchorStep;
          stepIntervalMs *= 0.5;
        } else if (punchFx === 'HALF') {
          stepIntervalMs *= 1.65;
        } else if (punchFx === 'DROP') {
          skipHit = (step % 4 === 1 || step % 4 === 3 || Math.random() < 0.38);
        } else if (punchFx === 'SCRATCH') {
          playStep = (loopAnchorStep + ((step % 2 === 0) ? 0 : 15)) % 16;
          stepIntervalMs *= 0.75;
        }

        const ev = pattern[playStep % 16];
        if (ev && !skipHit) {
          triggerSlot(ev.slot, ev.vel, ev.panJitter || 0, step);
        }

        const led = document.getElementById('dStep');
        if (led) {
          led.textContent = punchFx
            ? `FX:${punchFx}`
            : `STEP ${String((playStep % 16) + 1).padStart(2, '0')}/16`;
        }

        step = (step + 1) % 16;
        timer = setTimeout(tick, stepIntervalMs);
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
          <div class="vbox" id="dVolB"><div class="vknob" id="dVolK"></div><div class="vval" id="dVolV">85%</div></div>
          <button class="pb" id="dPlay">▶</button>
        </div>
      </div>

      <div style="border:1px solid var(--line);background:var(--panel);padding:9px;display:flex;flex-direction:column;align-items:center;gap:7px">
        <div style="display:flex;align-items:center;gap:14px">
          <button class="pb" id="dPrev" title="Прослушать сэмпл">▶</button>
          <div style="border:1px solid var(--fg);padding:4px 14px;text-align:center;min-width:96px">
            <div style="font-size:15px;letter-spacing:2px" id="dSlotDisp">01</div>
            <div style="font-size:8px;color:var(--dim)" id="dSlotName">KICK (0.45с)</div>
          </div>
          <button class="pb" id="dRec" title="Запись с микрофона 2с">●</button>
        </div>
        <div class="enc" id="dEnc1" style="width:82px;height:82px"><div class="dial" id="dDial1" style="width:62px;height:62px"><div class="mark"></div></div></div>
        <div style="display:flex;gap:8px;align-items:center">
          <span class="hint">Энкодер 1: Выбор слота</span>
          <label class="wb" style="height:20px;font-size:9px" for="dFin">[FILE]</label>
          <input type="file" id="dFin" accept="audio/*" style="display:none">
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;align-items:center">
        <div class="kcol" style="border:1px solid var(--line);padding:6px">
          <div class="enc" id="dEnc2" style="width:64px;height:64px"><div class="dial" id="dDial2" style="width:46px;height:46px"><div class="mark"></div></div></div>
          <div class="hint" style="margin-top:4px">Ритм-паттерн</div>
        </div>

        <div class="kcol" style="border:1px solid var(--line);padding:6px">
          <div style="border:1px solid var(--hi);padding:1px 8px;font-size:11px;margin-bottom:3px" id="dBpmDisp">${bpm}</div>
          <div class="enc" id="dEnc4" style="width:52px;height:52px"><div class="dial" id="dDial4" style="width:36px;height:36px"><div class="mark"></div></div></div>
          <div class="hint" style="margin-top:3px">BPM</div>
        </div>

        <div class="kcol" style="border:1px solid var(--line);padding:6px">
          <div class="enc" id="dEnc3" style="width:64px;height:64px"><div class="dial" id="dDial3" style="width:46px;height:46px"><div class="mark"></div></div></div>
          <div class="hint" style="margin-top:4px">Грануляция</div>
        </div>
      </div>

      <div class="sgrp" style="padding:6px">
        <div class="sttl" style="display:flex;justify-content:space-between;align-items:center;padding:0 2px">
          <span>PUNCH-IN FX (PO-33)</span>
          <span id="dPunchHint" style="font-size:7px;color:var(--dim)">УДЕРЖАНИЕ / 2×КЛИК=LOCK</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4px">
          <button class="sbtn d-pfx" data-fx="LOOP8">LOOP 1/8</button>
          <button class="sbtn d-pfx" data-fx="LOOP16">ROLL 1/16</button>
          <button class="sbtn d-pfx" data-fx="SCRATCH">SCRATCH</button>
          <button class="sbtn d-pfx" data-fx="HALF">HALF-TIME</button>
          <button class="sbtn d-pfx" data-fx="DROP">DROP-OUT</button>
          <button class="sbtn d-pfx" data-fx="REV">REVERSE</button>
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

      <div class="tel">
        <div class="tcell"><div class="tlbl">Секвенсор</div><div class="tval" id="dStep">STOP</div></div>
        <div class="tcell"><div class="tlbl">Деструктор</div><div class="tval" id="dGrSt">ЧИСТЫЙ</div></div>
        <div class="tcell"><div class="tlbl">Сброс гранул</div><div class="tval" id="dGrRst" style="cursor:pointer;text-decoration:underline">СБРОСИТЬ</div></div>
      </div>
    `;

    // Привязка PO-33 Punch-In FX кнопок (Momentary Hold + Double Click Latch)
    const pfxBtns = Array.from(root.querySelectorAll('.d-pfx'));
    const syncPunchUI = () => {
      pfxBtns.forEach(b => b.classList.toggle('on', punchFx === b.dataset.fx));
      const hint = document.getElementById('dPunchHint');
      if (hint) {
        hint.textContent = punchLatched && punchFx ? `LOCKED: ${punchFx}` : 'УДЕРЖАНИЕ / 2×КЛИК=LOCK';
        hint.style.color = punchLatched && punchFx ? 'var(--fg)' : 'var(--dim)';
      }
    };

    const engagePunch = (fxName, latch = false) => {
      if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
      if (punchFx !== fxName) {
        loopAnchorStep = (step + 15) % 16;
      }
      punchFx = fxName;
      punchLatched = latch;
      syncPunchUI();
    };

    const releasePunch = () => {
      if (punchLatched) return;
      punchFx = null;
      syncPunchUI();
    };

    pfxBtns.forEach(btn => {
      const fx = btn.dataset.fx;
      btn.onmousedown = () => engagePunch(fx, false);
      btn.ontouchstart = e => { e.preventDefault(); engagePunch(fx, false); };
      btn.ondblclick = () => {
        if (punchLatched && punchFx === fx) {
          punchLatched = false;
          punchFx = null;
        } else {
          engagePunch(fx, true);
        }
        syncPunchUI();
      };
    });
    window.addEventListener('mouseup', releasePunch);
    window.addEventListener('touchend', releasePunch);

    // Сворачивание и активация панели DRUMS // FX & PAN
    let fxOpen = false;
    const dFxHead = document.getElementById('dFxHead');
    const dFxGrid = document.getElementById('dFxGrid');
    const dFxTitle = dFxHead.querySelector('.mtitle');
    const dFxTog = document.getElementById('dFxTog');

    const setFxOpen = (open) => {
      fxOpen = open;
      dFxGrid.style.display = fxOpen ? 'flex' : 'none';
      dFxHead.style.borderBottom = fxOpen ? '1px solid var(--line)' : '0';
      dFxHead.style.paddingBottom = fxOpen ? '6px' : '0';
      dFxTitle.textContent = (fxOpen ? '▾ ' : '▸ ') + 'DRUMS // FX & PAN';
    };

    dFxHead.onclick = (e) => {
      if (e.target === dFxTog) return;
      setFxOpen(!fxOpen);
    };

    dFxTog.onclick = () => {
      if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
      fxOn = !fxOn;
      dFxTog.textContent = fxOn ? 'ACTIVE' : 'BYPASS';
      dFxTog.classList.toggle('on', fxOn);
      dFxGrid.classList.toggle('off', !fxOn);
      if (fxOn && !fxOpen) setFxOpen(true);
      applyDrumsFx();
    };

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

    const updSlotUI = () => {
      document.getElementById('dSlotDisp').textContent = String(curSlot + 1).padStart(2, '0');
      const dur = buf[curSlot] ? buf[curSlot].duration.toFixed(2) + 'с' : 'ПУСТО';
      document.getElementById('dSlotName').textContent = `${NAMES[curSlot]} (${dur})`;
    };

    const bindWheel = (elId, dialId, onStep) => {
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
        if (Math.abs(acc) >= 28) {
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

    bindWheel('dEnc1', 'dDial1', dir => {
      curSlot = (curSlot + dir + SLOTS) % SLOTS;
      updSlotUI();
    });

    bindWheel('dEnc2', 'dDial2', () => {
      mutatePattern();
      document.getElementById('dSt').textContent = 'Паттерн обновлен';
    });

    bindWheel('dEnc3', 'dDial3', () => {
      mutateGranular(false);
      document.getElementById('dGrSt').textContent = '2-3 ГРАНУЛЫ';
    });

    bindWheel('dEnc4', 'dDial4', dir => {
      window.setDrumsBpm(bpm + dir * 2);
    });

    document.getElementById('dPlay').onclick = toggleDrumsPlay;
    document.getElementById('dPrev').onclick = () => {
      if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
      triggerSlot(curSlot, 0.95, 0, 0);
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

    const vBox = document.getElementById('dVolB'), vKnob = document.getElementById('dVolK'), vVal = document.getElementById('dVolV');
    let vDrag = false, vY = 0, vStart = vol;
    vKnob.style.transform = `rotate(${vol * 270 - 135}deg)`;
    vBox.onmousedown = e => { vDrag = true; vY = e.clientY; vStart = vol; };
    vBox.ontouchstart = e => { e.preventDefault(); vDrag = true; vY = e.touches[0].clientY; vStart = vol; };
    vBox.ondblclick = () => { vol = 0.85; vVal.textContent = '85%'; vKnob.style.transform = `rotate(${vol * 270 - 135}deg)`; if (dGain) dGain.gain.value = vol; };
    window.addEventListener('mousemove', e => {
      if (!vDrag) return;
      vol = Math.max(0, Math.min(1, vStart + (vY - e.clientY) * 0.008));
      vVal.textContent = Math.round(vol * 100) + '%';
      vKnob.style.transform = `rotate(${vol * 270 - 135}deg)`;
      if (dGain && ctx) dGain.gain.setTargetAtTime(vol, ctx.currentTime, 0.015);
    });
    window.addEventListener('mouseup', () => vDrag = false);
  };
})();
