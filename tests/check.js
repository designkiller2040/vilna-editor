// Walks through the app and records what is on screen, so two versions can be compared.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const $ = id => document.getElementById(id);
const PROPS = ['display','position','z-index','color','background-color','background-image','font-size','font-weight','font-family','line-height','text-align','margin','padding','border','border-radius','outline','box-shadow','opacity','grid-template-columns','gap','filter','mix-blend-mode','cursor','transform'];
function snapshot(){
  const out = [];
  const walk = (el, path) => {
    const seen = {};
    for (const c of el.children){
      if (['SCRIPT','STYLE'].includes(c.tagName)) continue;
      const base = c.tagName.toLowerCase() + (c.id ? '#' + c.id : (typeof c.className === 'string' && c.className ? '.' + c.className.trim().split(/\s+/)[0] : ''));
      seen[base] = (seen[base] || 0) + 1;
      const p = path + '>' + base + ':' + seen[base];
      const st = getComputedStyle(c);
      if (st.display === 'none') continue;
      const r = c.getBoundingClientRect();
      if ((r.width || r.height) && c.id !== 'status'){
        const own = [...c.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join('');
        out.push([p, [r.x, r.y, r.width, r.height].map(Math.round).join(','), c.id === 'status' ? '' : own, c.value !== undefined && c.tagName !== 'BUTTON' ? String(c.value) : '', PROPS.map(k => st.getPropertyValue(k).replace(/url\("(data|blob):[^"]*"\)/g, 'url($1)')).join('|')]);
      }
      if (c.tagName !== 'svg') walk(c, p);
    }
  };
  walk(document.body, 'body');
  return out;
}
const down = (el, extra) => el.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, button: 0, clientX: 300, clientY: 300, ...extra}));
const up = () => window.dispatchEvent(new PointerEvent('pointerup', {clientX: 300, clientY: 300}));
const away = () => down(document.querySelector('main'));
export async function run(label){
  let seed = 1; Math.random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const states = {}, errors = [];
  addEventListener('error', e => errors.push(e.message)); addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
  const t0 = Date.now(); while (document.body.dataset.screen !== 'editor' && Date.now() - t0 < 30000) await sleep(500);
  await sleep(5000);
  const step = async (name, fn) => { try { await fn(); await sleep(1500); states[name] = snapshot(); } catch (e) { errors.push(name + ': ' + e.message); } };
  await step('load', () => {});
  await step('home', away);
  await step('effect', () => $('hFx').click());
  await step('back', () => $('fxBack').click());
  await step('library', () => $('h3d').click());
  await step('shape', () => { down(document.querySelector('#tlObjects .obar')); up(); });
  await step('material', () => document.querySelectorAll('#mats .matbox')[1].click());
  await step('morelights', () => $('moreLights').click());
  await step('clipmenu', () => { away(); down(document.querySelector('#tlBar .mclip')); up(); });
  await step('textform', () => $('ctxText').click());
  await step('addtext', () => { $('ctxValue').value = 'CHECK'; $('ctxForm').requestSubmit(); });
  await step('undo', () => $('tlUndo').click());
  await step('redo', () => $('tlRedo').click());
  await step('undo2', () => $('tlUndo').click());
  await step('layer', () => { away(); const t = document.querySelector('#tlTitles .ttile, #tlFront .ttile'); down(t); up(); });
  await step('blur', () => { $('ctxBlur').value = 30; $('ctxBlur').dispatchEvent(new Event('input', {bubbles: true})); });
  await step('blend', () => { $('ctxBlend').value = 'screen'; $('ctxBlend').dispatchEvent(new Event('change', {bubbles: true})); $('ctxBlend').dispatchEvent(new Event('input', {bubbles: true})); });
  await step('home2', away);
  await step('wide', () => document.querySelector('#home .ropt[data-r="21:9"]').click());
  await step('square', () => document.querySelector('#home .ropt[data-r="1:1"]').click());
  await step('reel', () => document.querySelector('#home .ropt[data-r="9:16"]').click());
  await step('reload-dialog', () => dispatchEvent(new KeyboardEvent('keydown', {key: 'F5'})));
  await step('cancel', () => $('askCancel').click());
  window.__states = states;
  // exports: the files land in the test folder
  window.__app.seek(1.5); await sleep(800);
  $('ePng').click(); await sleep(3000);
  $('gifSize').value = '320'; $('xGif').click(); await sleep(1500);
  const g0 = Date.now(); while ($('eGif').disabled && Date.now() - g0 < 120000) await sleep(1000);
  await fetch('/api/export', {method: 'PUT', headers: {'X-Filename': label + '.json'}, body: JSON.stringify({states, errors, saved: Object.keys(localStorage).filter(k => k.startsWith('logo3d.studio.')).sort()})});
  window.__done = {errors, states: Object.keys(states).length};
}
