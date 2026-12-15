(() => {
  let sBpm = 120, syncOn = false, rawSrc = null, rawPlaying = false;

  function boot() {
    const scopeHead = document.querySelector('#synthView .scope .shead');
    const rBtns = document.getElementById('mRhy');
    const modeGrp = rBtns ? rBtns.closest('.sgrp') : null;
    if (!scopeHead || !modeGrp) return;

    // 1. Кнопка [▶ СЭМПЛ] в шапке буфера петли
    const rawBtn = document.createElement('button');
    rawBtn.className = 'wb';
    rawBtn.id = 'rawPlayBtn';
    rawBtn.style.cssText = 'height:18px;padding:0 6px;font-size:8px;letter-spacing:.5px';
    rawBtn.textContent = '▶ СЭМПЛ';
    scopeHead.insertBefore(rawBtn, scopeHead.lastElementChild);

    const stopRaw = () => {
      if (rawSrc) {
        try { rawSrc.stop(); } catch {}
        rawSrc = null;
      }
      rawPlaying = false;
      rawBtn.textContent = '▶ СЭМПЛ';
      rawBtn.classList.remove('rec');
    };

    rawBtn.onclick = () => {
      if (window.bootShiningAudio) window.bootShiningAudio();
      if (rawPlaying) {
        stopRaw();
        return;
      }
      const st = window._shiningState;
      if (!st || !st.sBuf || !st.ctx || !st.lim) return;
      const src = st.ctx.createBufferSource();
      src.buffer = st.sBuf;
      src.connect(st.lim);
      src.onended = () => {
        if (rawSrc === src) stopRaw();
      };
      rawSrc = src;
      rawPlaying = true;
      rawBtn.textContent = '■ СТОП';
      rawBtn.classList.add('rec');
      src.start(0);
    };

    // 2. Компактная плашка BPM + SYNC под переключателем Текстура / Ритм
    const bpmRow = document.createElement('div');
    bpmRow.id = 'synthBpmRow';
    bpmRow.style.cssText = 'display:none;align-items:center;justify-content:space-between;gap:5px;margin-top:5px;padding-top:5px;border-top:1px solid var(--line)';
    bpmRow.innerHTML = `
      <div class="mbox" id="sBpmBox" style="flex:1;flex-direction:row;justify-content:space-between;padding:3px 6px;height:26px" title="Тяните вверх/вниз для смены BPM">
        <div style="display:flex;align-items:center;gap:5px">
          <div class="mknob" id="sBpmKnob" style="width:15px;height:15px"></div>
          <span style="font-size:7.5px;color:var(--dim);text-transform:uppercase">BPM</span>
        </div>
        <strong id="sBpmVal" style="font-size:10px">120</strong>
      </div>
      <button class="sbtn" id="sSyncBtn" style="height:26px;padding:0 7px;font-size:8px" title="Синхронизация BPM с DRUMS">SYNC</button>
    `;
    modeGrp.appendChild(bpmRow);

    const bKnob = document.getElementById('sBpmKnob');
    const bVal = document.getElementById('sBpmVal');
    const syncBtn = document.getElementById('sSyncBtn');
    const bBox = document.getElementById('sBpmBox');

    const applySynthBpm = (val, fromDrums = false) => {
      sBpm = Math.max(40, Math.min(240, Math.round(val)));
      bVal.textContent = sBpm;
      const norm = (sBpm - 40) / 200;
      bKnob.style.transform = `rotate(${norm * 270 - 135}deg)`;
      // Привязка интервала ритм-режима к 16-м долям выбранного BPM (база 120 BPM = 1.00x)
      if (window._shiningSetGap) {
        window._shiningSetGap(120 / sBpm);
      }
      if (syncOn && !fromDrums && window.setDrumsBpm) {
        window.setDrumsBpm(sBpm, true);
      }
    };
    applySynthBpm(120, true);

    // Связь с drums-v2.js
    window.onDrumsBpmChange = (dBpm) => {
      if (syncOn) applySynthBpm(dBpm, true);
    };

    syncBtn.onclick = () => {
      syncOn = !syncOn;
      syncBtn.classList.toggle('on', syncOn);
      if (syncOn && window.getDrumsBpm) {
        applySynthBpm(window.getDrumsBpm(), true);
      }
    };

    // Управление ручкой BPM (перетаскивание вверх/вниз)
    let drag = false, startY = 0, startBpm = sBpm;
    bBox.onmousedown = e => { drag = true; startY = e.clientY; startBpm = sBpm; };
    bBox.ontouchstart = e => { e.preventDefault(); drag = true; startY = e.touches[0].clientY; startBpm = sBpm; };
    bBox.ondblclick = () => applySynthBpm(120);
    window.addEventListener('mousemove', e => {
      if (!drag) return;
      applySynthBpm(startBpm + (startY - e.clientY) * 0.6);
    });
    window.addEventListener('touchmove', e => {
      if (!drag || !e.touches[0]) return;
      applySynthBpm(startBpm + (startY - e.touches[0].clientY) * 0.6);
    });
    window.addEventListener('mouseup', () => drag = false);
    window.addEventListener('touchend', () => drag = false);

    // Показ/скрытие плашки при переключении Текстура / Ритм
    const mTex = document.getElementById('mTex');
    const mRhy = document.getElementById('mRhy');
    const updVis = () => {
      const isRhy = mRhy && mRhy.classList.contains('on');
      bpmRow.style.display = isRhy ? 'flex' : 'none';
      if (isRhy) applySynthBpm(sBpm);
    };
    if (mTex) mTex.addEventListener('click', () => setTimeout(updVis, 0));
    if (mRhy) mRhy.addEventListener('click', () => setTimeout(updVis, 0));
    updVis();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
