(() => {
  let rawSrc = null, rawOn = false, sBpm = 120, isRhyMode = false;
  let synthGainNode = null, synthVol = 0.85, masterVol = 0.85, wiredVolumes = false;

  // ZERO // ECHO state for SYNTH
  let zOn = false, zMode = 'STEP', zInited = false;
  let zState = { mix: 0.45, feed: 0.42, speed: 0.5, stab: 0.25, trim: 0.2, filter: 0.5, drop: 0 };
  let zTapIn, zLP, zHP, zWet, zWow, zFlutter, zNoiseGain, zComp;
  let zCapBuf = null, zCapWrite = 0, zCapProc = null, zEchoTimer = null;

  const STEP_RATIOS = [
    { r: -1.0, lbl: '-1× REV' },
    { r: 0.5,  lbl: '-1 OCT' },
    { r: 0.75, lbl: '-5TH' },
    { r: 1.0,  lbl: '1.0×' },
    { r: 1.5,  lbl: '+5TH' },
    { r: 2.0,  lbl: '+1 OCT' },
    { r: -2.0, lbl: '+1 OCT REV' }
  ];

  // Перехват маршрута для разделения громкости SYNTH и общей громкости MASTER (SYNTH + DRUMS)
  function ensureVolumeRouting() {
    if (wiredVolumes) return true;
    const st = window._shiningState;
    if (!st || !st.ctx || !st.lim || !st.mst) return false;
    const ctx = st.ctx;
    const mst = st.mst;

    try {
      synthGainNode = ctx.createGain();
      synthGainNode.gain.value = synthVol;

      st.lim.disconnect(mst);
      st.lim.connect(synthGainNode);
      synthGainNode.connect(mst);

      mst.gain.setValueAtTime(masterVol, ctx.currentTime);
      wiredVolumes = true;
      return true;
    } catch {
      return false;
    }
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

  function getZeroSpeedInfo() {
    if (zMode === 'STEP') {
      const idx = Math.min(STEP_RATIOS.length - 1, Math.floor(zState.speed * STEP_RATIOS.length));
      return STEP_RATIOS[idx];
    } else {
      const r = 0.4 + zState.speed * 1.6;
      return { r, lbl: r.toFixed(2) + '×' };
    }
  }

  function applyZeroFx() {
    const st = window._shiningState;
    if (!st || !st.ctx || !zWet) return;
    const now = st.ctx.currentTime;
    zWet.gain.setTargetAtTime(zOn ? zState.mix * 0.95 : 0, now, 0.02);

    const sb = zOn ? zState.stab : 0;
    zWow.gain.setTargetAtTime(sb * 0.0075, now, 0.02);
    zFlutter.gain.setTargetAtTime(sb * 0.0022, now, 0.02);
    zNoiseGain.gain.setTargetAtTime(sb * 0.055, now, 0.02);

    const flt = zState.filter;
    if (flt < 0.47) {
      const hz = 180 * Math.pow(55, flt / 0.47);
      zLP.frequency.setTargetAtTime(hz, now, 0.02);
      zHP.frequency.setTargetAtTime(28, now, 0.02);
    } else if (flt > 0.53) {
      const hz = 45 * Math.pow(75, (flt - 0.53) / 0.47);
      zHP.frequency.setTargetAtTime(hz, now, 0.02);
      zLP.frequency.setTargetAtTime(16000, now, 0.02);
    } else {
      zLP.frequency.setTargetAtTime(16000, now, 0.02);
      zHP.frequency.setTargetAtTime(28, now, 0.02);
    }
  }

  function fireZeroEcho() {
    const st = window._shiningState;
    if (!st || !st.ctx || !zOn || !zCapBuf) return;
    if (zState.drop > 0.01 && Math.random() < zState.drop * 0.85) return;

    const ctx = st.ctx;
    const now = ctx.currentTime;
    const sr = ctx.sampleRate;
    const capLen = zCapBuf.length;
    const spInfo = getZeroSpeedInfo();
    const isRev = spInfo.r < 0;
    const rate = Math.abs(spInfo.r);

    const sliceSec = Math.max(0.022, 0.55 * Math.pow(1 - zState.trim, 2.3));
    const sliceSamples = Math.min(capLen - 16, Math.floor(sliceSec * sr));

    const tempBuf = ctx.createBuffer(1, sliceSamples, sr);
    const dst = tempBuf.getChannelData(0);
    const src = zCapBuf.getChannelData(0);

    const startRead = (zCapWrite - sliceSamples + capLen) % capLen;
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
    grainSrc.detune.value = (Math.random() - 0.5) * zState.stab * 65;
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
    pan.connect(zTapIn);
    grainSrc.start(now);

    if (zState.feed > 0.02) {
      const fbAmt = Math.min(0.88, zState.feed * 0.92);
      for (let i = 0; i < sliceSamples; i++) {
        const wIdx = (zCapWrite + i) % capLen;
        src[wIdx] = Math.tanh(src[wIdx] + dst[i] * fbAmt);
      }
    }
  }

  function startZeroEngine() {
    if (zEchoTimer) clearInterval(zEchoTimer);
    zEchoTimer = setInterval(() => {
      if (!zOn) return;
      fireZeroEcho();
    }, Math.max(28, Math.round(240 * Math.pow(1 - zState.trim, 1.6) + 28)));
  }

  function initSynthZero() {
    if (zInited) return true;
    const st = window._shiningState;
    if (!st || !st.ctx || !st.lim) return false;
    ensureVolumeRouting();
    const ctx = st.ctx;
    const tapSource = st.lpf || st.lim;

    zCapBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    zCapProc = ctx.createScriptProcessor(1024, 1, 1);
    zCapProc.onaudioprocess = e => {
      const inp = e.inputBuffer.getChannelData(0);
      const cap = zCapBuf.getChannelData(0);
      const len = cap.length;
      for (let i = 0; i < inp.length; i++) {
        cap[zCapWrite] = cap[zCapWrite] * 0.35 + inp[i];
        zCapWrite = (zCapWrite + 1) % len;
      }
    };
    const silentSink = ctx.createGain();
    silentSink.gain.value = 0;
    zCapProc.connect(silentSink);
    silentSink.connect(ctx.destination);

    tapSource.connect(zCapProc);

    zTapIn = ctx.createGain();
    const hDelay = ctx.createDelay(0.1);
    hDelay.delayTime.value = 0.018;
    const wowOsc = ctx.createOscillator();
    const fltOsc = ctx.createOscillator();
    wowOsc.frequency.value = 0.75;
    fltOsc.type = 'triangle';
    fltOsc.frequency.value = 6.8;
    zWow = ctx.createGain();
    zFlutter = ctx.createGain();
    wowOsc.connect(zWow);
    zWow.connect(hDelay.delayTime);
    fltOsc.connect(zFlutter);
    zFlutter.connect(hDelay.delayTime);
    wowOsc.start();
    fltOsc.start();

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = makeTapeNoise(ctx);
    noiseSrc.loop = true;
    zNoiseGain = ctx.createGain();
    zNoiseGain.gain.value = 0;
    noiseSrc.connect(zNoiseGain);
    noiseSrc.start();

    zHP = ctx.createBiquadFilter();
    zHP.type = 'highpass';
    zLP = ctx.createBiquadFilter();
    zLP.type = 'lowpass';
    zLP.Q.value = 1.5;

    zComp = ctx.createDynamicsCompressor();
    zComp.threshold.value = -10;
    zComp.ratio.value = 8;

    zWet = ctx.createGain();
    zWet.gain.value = 0;

    zTapIn.connect(hDelay);
    zNoiseGain.connect(hDelay);
    hDelay.connect(zHP);
    zHP.connect(zLP);
    zLP.connect(zComp);
    zComp.connect(zWet);
    zWet.connect(synthGainNode || st.lim);

    zInited = true;
    applyZeroFx();
    startZeroEngine();
    return true;
  }

  function findEnvTarget() {
    const scope = document.querySelector('.scope');
    if (!scope) return null;
    const canvases = scope.querySelectorAll('canvas');
    if (canvases.length >= 2) {
      return canvases[1].closest('.ebox') || canvases[1].parentElement;
    }
    const known = document.getElementById('envCv') || document.getElementById('evCv') || document.getElementById('eCv');
    if (known) return known.closest('.ebox') || known.parentElement;
    const pbar = scope.querySelector('.pbar');
    if (pbar && pbar.nextElementSibling) {
      return pbar.nextElementSibling.lastElementChild || pbar.nextElementSibling;
    }
    return null;
  }

  function setupVolumeControls() {
    const oldVolB = document.getElementById('volB');
    const envTarget = findEnvTarget();

    // 1. В верхней панели ставим крупную ручку общей громкости MASTER (SYNTH + DRUMS)
    if (oldVolB && !document.getElementById('mstVolB')) {
      const mstBox = document.createElement('div');
      mstBox.className = 'vbox';
      mstBox.id = 'mstVolB';
      mstBox.title = 'Общая громкость SYNTH + DRUMS (двойной клик = 85%)';
      mstBox.style.cssText = 'height:38px;min-width:58px;padding:2px 6px;border:1px solid var(--hi);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;touch-action:none;cursor:ns-resize';
      mstBox.innerHTML = `
        <div class="vknob" id="mstVolK" style="width:20px;height:20px"></div>
        <div class="vval" id="mstVolV" style="font-size:7.5px;letter-spacing:.3px">MST 85%</div>
      `;
      oldVolB.parentNode.replaceChild(mstBox, oldVolB);
    }

    // 2. Выравниваем 7 энкодеров + диаграмму Envelope строго по 3 слева и 5 справа (настоящие колонки!)
    if (envTarget && !document.getElementById('synVolB')) {
      const synBox = document.createElement('div');
      synBox.className = 'mbox';
      synBox.id = 'synVolB';
      synBox.title = 'Громкость SYNTH (двойной клик = 85%)';
      synBox.innerHTML = `
        <div class="mknob" id="synVolK"></div>
        <div class="mmeta"><span>SYNTH</span><strong id="synVolV">85%</strong></div>
      `;
      envTarget.parentNode.insertBefore(synBox, envTarget.nextSibling);

      const leftMinis = document.querySelector('.kcol .minis');
      const rightRow = envTarget.parentElement;

      // Слева в .minis находятся 3 ручки (Скорость, Длина, Интервал) -> 3 равные колонки
      if (leftMinis) {
        const lCount = leftMinis.children.length;
        leftMinis.style.setProperty('display', 'grid', 'important');
        leftMinis.style.setProperty('grid-template-columns', `repeat(${lCount}, minmax(0, 1fr))`, 'important');
        leftMinis.style.setProperty('gap', '4px', 'important');
      }

      // Справа в .scope находятся 5 элементов (Реверс, Атака, Спад, Диаграмма, SYNTH) -> 5 равных колонок!
      if (rightRow) {
        const rCount = rightRow.children.length;
        rightRow.style.setProperty('display', 'grid', 'important');
        rightRow.style.setProperty('grid-template-columns', `repeat(${rCount}, minmax(0, 1fr))`, 'important');
        rightRow.style.setProperty('gap', '3px', 'important');
        rightRow.style.setProperty('align-items', 'stretch', 'important');
      }

      // Приводим размер, высоту и отступы всех 8 ячеек к единому стандарту
      const allCells = [
        ...(leftMinis ? Array.from(leftMinis.children) : []),
        ...(rightRow ? Array.from(rightRow.children) : [])
      ];

      allCells.forEach(cell => {
        cell.style.setProperty('min-width', '0', 'important');
        cell.style.setProperty('width', '100%', 'important');
        cell.style.setProperty('height', '52px', 'important');
        cell.style.setProperty('padding', '5px 1px', 'important');
        cell.style.setProperty('box-sizing', 'border-box', 'important');
        cell.style.setProperty('display', 'flex', 'important');
        cell.style.setProperty('flex-direction', 'column', 'important');
        cell.style.setProperty('align-items', 'center', 'important');
        cell.style.setProperty('justify-content', 'space-between', 'important');
        cell.style.setProperty('overflow', 'hidden', 'important');
        cell.style.setProperty('border', '1px solid var(--line)', 'important');

        const metaSpan = cell.querySelector('.mmeta span');
        const metaStrong = cell.querySelector('.mmeta strong');
        if (metaSpan) metaSpan.style.setProperty('font-size', '6px', 'important');
        if (metaStrong) metaStrong.style.setProperty('font-size', '7.5px', 'important');
      });

      // Подгоняем диаграмму Envelope внутри её ячейки того же размера
      const eCv = envTarget.querySelector('canvas');
      if (eCv) {
        eCv.style.setProperty('width', '84%', 'important');
        eCv.style.setProperty('max-width', '34px', 'important');
        eCv.style.setProperty('height', '22px', 'important');
        eCv.style.setProperty('display', 'block', 'important');
        eCv.style.setProperty('margin', '0 auto', 'important');
      }
      envTarget.querySelectorAll('span, div, strong').forEach(txt => {
        if (!txt.querySelector('canvas')) {
          txt.style.setProperty('font-size', '6px', 'important');
          txt.style.setProperty('line-height', '1.1', 'important');
          txt.style.setProperty('text-align', 'center', 'important');
          txt.style.setProperty('white-space', 'nowrap', 'important');
        }
      });
    }

    const applyMasterVol = (v) => {
      masterVol = Math.max(0, Math.min(1, v));
      const k = document.getElementById('mstVolK');
      const l = document.getElementById('mstVolV');
      if (k) k.style.transform = `rotate(${masterVol * 270 - 135}deg)`;
      if (l) l.textContent = `MST ${Math.round(masterVol * 100)}%`;

      ensureVolumeRouting();
      const st = window._shiningState;
      if (st && st.mst && st.ctx) {
        st.mst.gain.setTargetAtTime(masterVol, st.ctx.currentTime, 0.015);
      }
    };

    const applySynthVol = (v) => {
      synthVol = Math.max(0, Math.min(1, v));
      const k = document.getElementById('synVolK');
      const l = document.getElementById('synVolV');
      if (k) k.style.transform = `rotate(${synthVol * 270 - 135}deg)`;
      if (l) l.textContent = `${Math.round(synthVol * 100)}%`;

      ensureVolumeRouting();
      const st = window._shiningState;
      if (synthGainNode && st && st.ctx) {
        synthGainNode.gain.setTargetAtTime(synthVol, st.ctx.currentTime, 0.015);
      }
    };

    applyMasterVol(0.85);
    applySynthVol(0.85);

    const bindDrag = (el, getV, setV, defV) => {
      if (!el || el._boundVol) return;
      el._boundVol = true;
      let dg = false, sy = 0, sv = defV;
      el.onmousedown = e => { dg = true; sy = e.clientY; sv = getV(); };
      el.ontouchstart = e => { e.preventDefault(); dg = true; sy = e.touches[0].clientY; sv = getV(); };
      el.ondblclick = () => setV(defV);
      window.addEventListener('mousemove', e => { if (dg) setV(sv + (sy - e.clientY) * 0.008); });
      window.addEventListener('touchmove', e => { if (dg && e.touches[0]) setV(sv + (sy - e.touches[0].clientY) * 0.008); });
      window.addEventListener('mouseup', () => dg = false);
      window.addEventListener('touchend', () => dg = false);
    };

    bindDrag(document.getElementById('mstVolB'), () => masterVol, applyMasterVol, 0.85);
    bindDrag(document.getElementById('synVolB'), () => synthVol, applySynthVol, 0.85);

    const routeCheck = setInterval(() => {
      if (ensureVolumeRouting()) clearInterval(routeCheck);
    }, 300);
  }

  function boot() {
    setupVolumeControls();

    // 1. Кнопка [▶] сразу за надписью "Буфер петли"
    const shead = document.querySelector('.scope .shead');
    if (shead && !document.getElementById('rawPlayBtn')) {
      const spans = shead.querySelectorAll('span');
      if (spans.length >= 1) {
        const leftWrap = document.createElement('div');
        leftWrap.style.cssText = 'display:flex;align-items:center;gap:6px';
        spans[0].parentNode.insertBefore(leftWrap, spans[0]);
        leftWrap.appendChild(spans[0]);

        const btn = document.createElement('button');
        btn.id = 'rawPlayBtn';
        btn.textContent = '▶';
        btn.title = 'Прослушать чистый сэмпл';
        btn.style.cssText = 'border:1px solid var(--hi);background:0;color:var(--fg);font-family:"Courier New",Courier,monospace;font-size:8px;padding:1px 6px;cursor:pointer;line-height:1.2';
        btn.onclick = () => {
          const st = window._shiningState;
          if (!st || !st.ctx || !st.sBuf) return;
          if (st.ctx.state === 'suspended') st.ctx.resume();
          ensureVolumeRouting();

          if (rawOn) {
            if (rawSrc) { try { rawSrc.stop(); } catch {} rawSrc = null; }
            rawOn = false;
            btn.textContent = '▶';
            btn.style.background = '0';
            btn.style.color = 'var(--fg)';
            return;
          }

          rawSrc = st.ctx.createBufferSource();
          rawSrc.buffer = st.sBuf;
          rawSrc.connect(synthGainNode || st.lim);
          rawSrc.onended = () => {
            rawOn = false;
            rawSrc = null;
            btn.textContent = '▶';
            btn.style.background = '0';
            btn.style.color = 'var(--fg)';
          };
          rawOn = true;
          btn.textContent = '■';
          btn.style.background = 'var(--fg)';
          btn.style.color = 'var(--bg)';
          rawSrc.start();
        };
        leftWrap.appendChild(btn);
      }
    }

    // 2. Сворачиваемая панель ZERO // ECHO строго внутри контейнера SYNTH (после MEMENTO // TAPE)
    const synthContainer = document.getElementById('synthView') || document.querySelector('.app');
    const memPanels = synthContainer ? synthContainer.querySelectorAll('.mem') : [];
    const anchorPanel = memPanels.length ? memPanels[memPanels.length - 1] : null;
    if (anchorPanel && !document.getElementById('sZeroBox')) {
      const zBox = document.createElement('div');
      zBox.className = 'mem';
      zBox.id = 'sZeroBox';
      zBox.innerHTML = `
        <div class="mhead" id="sZeroHead" style="cursor:pointer;border-bottom:0;padding-bottom:0">
          <span class="mtitle">▸ ZERO // ECHO</span>
          <button class="mtog" id="sZeroTog">BYPASS</button>
        </div>
        <div class="mgrid off" id="sZeroGrid" style="display:none;border-top:1px solid var(--line);padding-top:7px;margin-top:4px">
          <div class="frow"><label>Echo Mix</label><input type="range" id="szMixS" min="0" max="100" value="45"><span id="szMixV">45%</span></div>
          <div class="frow"><label>Feedback</label><input type="range" id="szFedS" min="0" max="100" value="42"><span id="szFedV">42%</span></div>
          <div style="display:grid;grid-template-columns:72px 46px 1fr 48px;align-items:center;gap:5px;font-size:10px">
            <label style="color:var(--dim);text-transform:uppercase">Speed</label>
            <button class="sbtn on" id="szSpdMode" style="padding:2px 0;font-size:8px">STEP</button>
            <input type="range" id="szSpdS" min="0" max="100" value="50">
            <span id="szSpdV" style="text-align:right;font-size:8.5px">1.0×</span>
          </div>
          <div class="frow"><label>Stability</label><input type="range" id="szStbS" min="0" max="100" value="25"><span id="szStbV">25%</span></div>
          <div class="frow"><label>Trimmer</label><input type="range" id="szTrmS" min="0" max="100" value="20"><span id="szTrmV">20%</span></div>
          <div class="frow"><label>Filter LP/HP</label><input type="range" id="szFltS" min="0" max="100" value="50"><span id="szFltV">THRU</span></div>
          <div class="frow"><label>Dropper</label><input type="range" id="szDrpS" min="0" max="100" value="0"><span id="szDrpV">0%</span></div>
        </div>
      `;
      anchorPanel.parentNode.insertBefore(zBox, anchorPanel.nextSibling);

      let zOpen = false;
      const head = document.getElementById('sZeroHead');
      const grid = document.getElementById('sZeroGrid');
      const title = head.querySelector('.mtitle');
      const tog = document.getElementById('sZeroTog');

      const setOpen = v => {
        zOpen = v;
        grid.style.display = zOpen ? 'flex' : 'none';
        head.style.borderBottom = zOpen ? '1px solid var(--line)' : '0';
        head.style.paddingBottom = zOpen ? '6px' : '0';
        title.textContent = (zOpen ? '▾ ' : '▸ ') + 'ZERO // ECHO';
      };

      head.onclick = e => { if (e.target !== tog) setOpen(!zOpen); };
      tog.onclick = () => {
        if (!window._shiningState && window.bootShiningAudio) window.bootShiningAudio();
        if (!initSynthZero()) {
          alert('Сначала запустите звук или загрузите сэмпл');
          return;
        }
        zOn = !zOn;
        tog.textContent = zOn ? 'ACTIVE' : 'BYPASS';
        tog.classList.toggle('on', zOn);
        grid.classList.toggle('off', !zOn);
        applyZeroFx();
        if (zOn) {
          startZeroEngine();
          if (!zOpen) setOpen(true);
        }
      };

      const updSpeedLabel = () => {
        document.getElementById('szSpdV').textContent = getZeroSpeedInfo().lbl;
      };

      document.getElementById('szMixS').oninput = e => {
        document.getElementById('szMixV').textContent = e.target.value + '%';
        zState.mix = e.target.value * 0.01;
        applyZeroFx();
      };
      document.getElementById('szFedS').oninput = e => {
        document.getElementById('szFedV').textContent = e.target.value + '%';
        zState.feed = e.target.value * 0.01;
      };
      document.getElementById('szSpdMode').onclick = () => {
        zMode = zMode === 'STEP' ? 'SMOOTH' : 'STEP';
        const b = document.getElementById('szSpdMode');
        b.textContent = zMode;
        b.classList.toggle('on', zMode === 'STEP');
        updSpeedLabel();
      };
      document.getElementById('szSpdS').oninput = e => {
        zState.speed = e.target.value * 0.01;
        updSpeedLabel();
      };
      document.getElementById('szStbS').oninput = e => {
        document.getElementById('szStbV').textContent = e.target.value + '%';
        zState.stab = e.target.value * 0.01;
        applyZeroFx();
      };
      document.getElementById('szTrmS').oninput = e => {
        document.getElementById('szTrmV').textContent = e.target.value + '%';
        zState.trim = e.target.value * 0.01;
        if (zOn) startZeroEngine();
      };
      document.getElementById('szFltS').oninput = e => {
        const v = +e.target.value;
        document.getElementById('szFltV').textContent = v < 47 ? `LP ${Math.round((47 - v) / 47 * 100)}%` : (v > 53 ? `HP ${Math.round((v - 53) / 47 * 100)}%` : 'THRU');
        zState.filter = v * 0.01;
        applyZeroFx();
      };
      document.getElementById('szDrpS').oninput = e => {
        document.getElementById('szDrpV').textContent = e.target.value + '%';
        zState.drop = e.target.value * 0.01;
      };
    }

    // 3. Компактная плашка BPM + SYNC под переключателем Текстура / Ритм
    const mTex = document.getElementById('mTex');
    const mRhy = document.getElementById('mRhy');
    const sgrp = mTex ? mTex.closest('.sgrp') : null;

    if (sgrp && !document.getElementById('rhyBpmBar')) {
      const bar = document.createElement('div');
      bar.id = 'rhyBpmBar';
      bar.style.cssText = 'display:none;align-items:center;justify-content:space-between;gap:6px;margin-top:6px;padding-top:6px;border-top:1px solid var(--line)';
      bar.innerHTML = `
        <div style="display:flex;align-items:center;gap:6px">
          <div class="mbox" id="sBpmB" style="flex-direction:row;padding:3px 6px;gap:5px;border-color:var(--hi)">
            <div class="mknob" id="sBpmK" style="width:16px;height:16px"></div>
            <div class="mmeta" style="text-align:left"><span>BPM</span><strong id="sBpmV">120</strong></div>
          </div>
        </div>
        <button class="sbtn" id="sSyncBtn" style="padding:5px 8px;font-size:8px">SYNC</button>
      `;
      sgrp.appendChild(bar);

      const applySynthBpm = (val, fromDrums = false) => {
        sBpm = Math.max(40, Math.min(240, Math.round(val)));
        const vEl = document.getElementById('sBpmV');
        const kEl = document.getElementById('sBpmK');
        if (vEl) vEl.textContent = sBpm;
        if (kEl) kEl.style.transform = `rotate(${((sBpm - 40) / 200) * 270 - 135}deg)`;

        if (window._shiningSetGap) {
          const newGap = 120 / sBpm;
          window._shiningSetGap(newGap);
        }

        const isSync = window.getDrumsSync ? window.getDrumsSync() : false;
        if (isSync && !fromDrums && window.setDrumsBpm) {
          window.setDrumsBpm(sBpm, true);
        }
      };

      const box = document.getElementById('sBpmB');
      let dg = false, sy = 0, sv = 120;
      box.onmousedown = e => { dg = true; sy = e.clientY; sv = sBpm; };
      box.ontouchstart = e => { e.preventDefault(); dg = true; sy = e.touches[0].clientY; sv = sBpm; };
      box.ondblclick = () => applySynthBpm(120);
      window.addEventListener('mousemove', e => { if (dg) applySynthBpm(sv + (sy - e.clientY) * 0.5); });
      window.addEventListener('touchmove', e => { if (dg && e.touches[0]) applySynthBpm(sv + (sy - e.touches[0].clientY) * 0.5); });
      window.addEventListener('mouseup', () => dg = false);
      window.addEventListener('touchend', () => dg = false);

      const syncBtn = document.getElementById('sSyncBtn');
      syncBtn.onclick = () => {
        const cur = window.getDrumsSync ? window.getDrumsSync() : false;
        if (window.setDrumsSync) window.setDrumsSync(!cur);
      };

      window.onDrumsBpmChange = (dBpm) => {
        const isSync = window.getDrumsSync ? window.getDrumsSync() : false;
        if (isSync) applySynthBpm(dBpm, true);
      };

      window.onDrumsSyncChange = (isSync, drumsPlaying) => {
        if (window._shiningSetClockLock) {
          window._shiningSetClockLock(isSync && drumsPlaying);
        }
        if (isSync && window.getDrumsBpm) {
          applySynthBpm(window.getDrumsBpm(), true);
        }
      };

      window.onDrumsClockStep = (step, stepSec, hitSlot) => {
        if (!window._shiningClockTick) return;
        window._shiningClockTick(step, stepSec, hitSlot, isRhyMode);
      };

      const toggleBar = (show) => {
        isRhyMode = show;
        bar.style.display = show ? 'flex' : 'none';
        const isSync = window.getDrumsSync ? window.getDrumsSync() : false;
        if (show) applySynthBpm(isSync && window.getDrumsBpm ? window.getDrumsBpm() : sBpm, true);
      };

      if (mTex) mTex.addEventListener('click', () => toggleBar(false));
      if (mRhy) mRhy.addEventListener('click', () => toggleBar(true));
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
