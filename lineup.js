/* Lineup-only page: studio.html?lineup  (or lineup.html)
   Loads the finished poster from lineup/project.json + lineup/audio.wav, hides the whole editor, and shows
   only the lineup words and an Export button. Everything else in the poster stays exactly as it was. */
const LS = 'logo3d.studio.', MARK = 'logo3d.lineup.built';
const LABELS = {'Lineup top': 'Lineup · top', 'Lineup bottom': 'Lineup · bottom', '1.01': 'Date · 1', '2.01': 'Date · 2'};

function idbOpen(){ return new Promise((res, rej) => { const r = indexedDB.open('logo3d-studio', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
const idbReq = rq => new Promise((res, rej) => { rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });

/* runs BEFORE studio.js: puts the poster into the browser's storage, where the editor looks for it */
export async function boot(force){
  const p = await (await fetch('lineup/project.json', {cache: 'no-cache'})).json();
  const keep = !force && localStorage.getItem(MARK) === String(p.built) && localStorage.getItem(LS + 'layers');
  if (!keep){                                                       // first visit, a new poster version, or "start again"
    Object.keys(localStorage).filter(k => k.startsWith(LS)).forEach(k => localStorage.removeItem(k));
    Object.entries(p.keys).forEach(([k, v]) => localStorage.setItem(k, v));
    localStorage.setItem(MARK, String(p.built));
  }
  // The music is fetched from the page's own folder every time (not kept in IndexedDB): Safari can fail to read a stored file back when exporting.
  window.__bgAudioUrl = 'lineup/audio.wav';
  window.__movChunk = 50; window.__movPreset = 'veryfast';       // smaller parts and a faster encoder setting: Safari encodes on the page itself and must not run out of memory or look frozen
  try { const db = await idbOpen(); await idbReq(db.transaction('files', 'readwrite').objectStore('files').delete('bgaudio')); db.close(); } catch (e) {}
}

/* runs AFTER studio.js has built the page */
export function ui(){
  const $ = id => document.getElementById(id), A = window.__app;
  // nothing in the poster may be changed except the words: no clicks on the picture, no dropped files, no shortcuts
  const typing = e => e.target && e.target.closest && e.target.closest('#lineupPanel');
  ['keydown', 'keyup', 'paste', 'cut', 'drop', 'dragover', 'dragenter'].forEach(t => addEventListener(t, e => { if (typing(e)) return; e.stopImmediatePropagation(); if (t === 'drop' || t === 'dragover') e.preventDefault(); }, true));

  const panel = $('lineupPanel'), rows = $('luRows'), seek = $('luSeek'), play = $('luPlay'), exp = $('luExport'), note = $('luNote');
  const waitReady = async () => { for (let i = 0; i < 400 && !(document.body.dataset.screen === 'editor' && A && A.layers.length); i++) await new Promise(r => setTimeout(r, 100)); };
  (async () => {
    await waitReady();
    A.layers.filter(L => typeof L.txt === 'string').forEach(L => {
      const row = document.createElement('label'), ta = document.createElement('textarea'); let t;
      row.innerHTML = `<span>${LABELS[L.name] || L.name}</span>`; ta.value = L.txt; ta.rows = Math.max(2, L.txt.split('\n').length); ta.spellcheck = false;
      const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; };
      ta.addEventListener('input', () => { fit(); clearTimeout(t); t = setTimeout(async () => { await A.setLayerText(L, ta.value); A.saveLayers(); }, 250); });
      row.append(ta); rows.append(row); fit();
    });
    const T = +(JSON.parse(localStorage.getItem(LS + 'emptylen') || '0')) || 22.8; seek.max = T; A.seek(Math.min(20, T)); seek.value = A.tlNow;
    panel.classList.add('ready');
  })();
  seek.oninput = () => A.seek(+seek.value);
  play.onclick = () => $('tlPlayBtn').click();
  (function tick(){ if (document.activeElement !== seek) seek.value = A.tlNow || 0; play.textContent = $('tlPlayBtn').textContent === '▶' ? '▶ Play' : '❚❚ Pause'; exp.disabled = $('eMov').disabled; document.body.classList.toggle('exporting', $('eMov').disabled); requestAnimationFrame(tick); })();
  exp.onclick = () => { if ($('tlPlayBtn').textContent !== '▶') $('tlPlayBtn').click(); $('xMov').click(); };
  new MutationObserver(() => { note.textContent = $('status').textContent; }).observe($('status'), {childList: true, characterData: true, subtree: true});
  $('luReset').onclick = async () => { if (!confirm('Put the original words back?')) return; await boot(true); location.reload(); };
}
