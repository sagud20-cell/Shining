(() => {
  let rawSrc = null, rawOn = false, sBpm = 120, isRhyMode = false;

  function boot() {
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
          rawSrc.connect(st.lim);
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

    // 2. Компактная плашка BPM + SYNC под переключателем Текстура / Ритм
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

      // Управление фазовым захватом синтезатора при включении SYNC
      window.onDrumsSyncChange = (isSync, drumsPlaying) => {
        if (window._shiningSetClockLock) {
          window._shiningSetClockLock(isSync && drumsPlaying);
        }
        if (isSync && window.getDrumsBpm) {
          applySynthBpm(window.getDrumsBpm(), true);
        }
      };

      // Прием 16-х долей от драм-машины для запуска гранул строго в ритм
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
