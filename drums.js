(() => {
  const SLOTS = 8, MAX_SEC = 2.0;
  const NAMES = ['KICK', 'SNARE', 'HAT', 'RIM', 'TOM', 'CLAP', 'ZAP', 'SUB'];
  let ctx, outNode, dGain, buf = Array(SLOTS).fill(null);
  let curSlot = 0, bpm = 120, isPlaying = false, step = 0, timer = null, isRec = false;
  let pattern = [], grainRules = Array.from({ length: SLOTS }, () => ({ active: false, slices: [] }));
  let vol = 0.85;

  window.getDrumsBpm = () => bpm;
  window.setDrumsBpm = (val, silent = false) => {
    bpm = Math.max(40, Math.min(240, Math.round(val)));
    const disp = document.getElementById('dBpmDisp');
    if (disp) disp.textContent = bpm;
    if (!silent && window.onDrumsBpmChange) window.onDrumsBpmChange(bpm);
  };

  window.initDrumsAudio = (audioCtx, limiterNode) => {
    if (ctx) return;
    ctx = audioCtx;
    outNode = limiterNode;
    dGain = ctx.createGain();
    dGain.gain.value = vol;
    dGain.connect(outNode);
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
      return { slot, vel: 0.6 + Math.random() * 0.4 };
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

  function triggerSlot(slotIdx, vel = 1.0) {
    if (!ctx || !buf[slotIdx]) return;
    const now = ctx.currentTime;
    const sample = buf[slotIdx];
    const rule = grainRules[slotIdx];

    if (!rule || !rule.active) {
      const src = ctx.createBufferSource();
      const g = ctx.createGain();
      src.buffer = sample;
      g.gain.value = vel;
      src.connect(g);
      g.connect(dGain);
      src.start(now);
    } else {
      let cursor = now;
      rule.slices.forEach(sl => {
        const src = ctx.createBufferSource();
        const g = ctx.createGain();
        const pan = ctx.createStereoPanner();
        src.buffer = sample;
        src.playbackRate.value = sl.rate;
        pan.pan.value = sl.pan;

        const playLen = sl.dur;
        g.gain.setValueAtTime(0.001, cursor);
        g.gain.linearRampToValueAtTime(vel, cursor + 0.006);
        g.gain.setValueAtTime(vel, cursor + Math.max(0.007, playLen - 0.01));
        g.gain.exponentialRampToValueAtTime(0.001, cursor + playLen);

        src.connect(g);
        g.connect(pan);
        pan.connect(dGain);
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
    if (isPlaying) {
      step = 0;
      const tick = () => {
        if (!isPlaying) return;
        const ev = pattern[step];
        if (ev) triggerSlot(ev.slot, ev.vel);
        const led = document.getElementById('dStep');
        if (led) led.textContent = `STEP ${String(step + 1).padStart(2, '0')}/16`;
        step = (step + 1) % 16;
        timer = setTimeout(tick, (60 / bpm / 4) * 1000);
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

      <div style="border:1px solid var(--line);background:var(--panel);padding:12px;display:flex;flex-direction:column;align-items:center;gap:10px">
        <div style="display:flex;align-items:center;gap:14px">
          <button class="pb" id="dPrev" title="Прослушать сэмпл">▶</button>
          <div style="border:1px solid var(--fg);padding:6px 14px;text-align:center;min-width:96px">
            <div style="font-size:16px;letter-spacing:2px" id="dSlotDisp">01</div>
            <div style="font-size:8px;color:var(--dim)" id="dSlotName">KICK (0.45с)</div>
          </div>
          <button class="pb" id="dRec" title="Запись с микрофона 2с">●</button>
        </div>
        <div class="enc" id="dEnc1" style="width:96px;height:96px"><div class="dial" id="dDial1" style="width:72px;height:72px"><div class="mark"></div></div></div>
        <div style="display:flex;gap:8px;align-items:center">
          <span class="hint">Энкодер 1: Выбор слота</span>
          <label class="wb" style="height:24px;font-size:9px" for="dFin">[FILE]</label>
          <input type="file" id="dFin" accept="audio/*" style="display:none">
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;align-items:center;margin-top:4px">
        <div class="kcol" style="border:1px solid var(--line);padding:8px">
          <div class="enc" id="dEnc2" style="width:74px;height:74px"><div class="dial" id="dDial2" style="width:54px;height:54px"><div class="mark"></div></div></div>
          <div class="hint" style="margin-top:4px">Ритм-паттерн</div>
        </div>

        <div class="kcol" style="border:1px solid var(--line);padding:8px">
          <div style="border:1px solid var(--hi);padding:2px 8px;font-size:12px;margin-bottom:4px" id="dBpmDisp">${bpm}</div>
          <div class="enc" id="dEnc4" style="width:62px;height:62px"><div class="dial" id="dDial4" style="width:44px;height:44px"><div class="mark"></div></div></div>
          <div class="hint" style="margin-top:4px">BPM</div>
        </div>

        <div class="kcol" style="border:1px solid var(--line);padding:8px">
          <div class="enc" id="dEnc3" style="width:74px;height:74px"><div class="dial" id="dDial3" style="width:54px;height:54px"><div class="mark"></div></div></div>
          <div class="hint" style="margin-top:4px">Грануляция</div>
        </div>
      </div>

      <div class="tel" style="margin-top:4px">
        <div class="tcell"><div class="tlbl">Секвенсор</div><div class="tval" id="dStep">STOP</div></div>
        <div class="tcell"><div class="tlbl">Деструктор</div><div class="tval" id="dGrSt">ЧИСТЫЙ</div></div>
        <div class="tcell"><div class="tlbl">Сброс гранул</div><div class="tval" id="dGrRst" style="cursor:pointer;text-decoration:underline">СБРОСИТЬ</div></div>
      </div>
    `;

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
      window.setDrumsBpm(bpm + dir * 2, false);
    });

    document.getElementById('dPlay').onclick = toggleDrumsPlay;
    document.getElementById('dPrev').onclick = () => {
      if (!ctx && window.bootShiningAudio) window.bootShiningAudio();
      triggerSlot(curSlot, 0.95);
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
    window.addEventListener('touchmove', e => {
      if (!vDrag || !e.touches[0]) return;
      vol = Math.max(0, Math.min(1, vStart + (vY - e.touches[0].clientY) * 0.008));
      vVal.textContent = Math.round(vol * 100) + '%';
      vKnob.style.transform = `rotate(${vol * 270 - 135}deg)`;
      if (dGain && ctx) dGain.gain.setTargetAtTime(vol, ctx.currentTime, 0.015);
    });
    window.addEventListener('mouseup', () => vDrag = false);
    window.addEventListener('touchend', () => vDrag = false);
  };
})();
