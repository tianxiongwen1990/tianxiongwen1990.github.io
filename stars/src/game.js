(() => {
  'use strict';
  const Core = window.OSLCore;
  const RAW = window.OSL_LEVELS;
  const TOTAL = RAW.length;
  const KEY = 'one-stroke-light-v2';
  const SVGNS = 'http://www.w3.org/2000/svg';
  const CELL = 100;
  const $ = (id) => document.getElementById(id);
  const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- save ----------
  const save = (() => { try { return Core.normalizeSave(JSON.parse(localStorage.getItem(KEY))); } catch (e) { return Core.newSave(); } })();
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(save)); } catch (e) { toast('进度暂时无法保存'); } }

  // ---------- audio & haptics ----------
  const AC = window.AudioContext || window.webkitAudioContext;
  const audio = OSLAudio.create(() => (AC ? new AC() : null));
  audio.setSfx(save.settings.sfx); audio.setMusic(save.settings.music);
  function buzz(pattern) { if (save.settings.vibrate && navigator.vibrate) { try { navigator.vibrate(pattern); } catch (e) { /* ignore */ } } }
  const unlockAudio = () => audio.unlock();
  window.addEventListener('pointerdown', unlockAudio, { capture: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) audio.suspend(); else audio.resume(); });

  // ---------- state ----------
  const state = {
    screen: 'menu', level: 0, L: null, path: [], dragging: false, pointer: null, won: false,
    hintsUsed: 0, ghost: [], startedAt: 0, elapsed: 0, chapter: 0, toastTimer: 0, lastStuck: 0,
  };
  const screens = { menu: $('menuScreen'), levels: $('levelScreen'), game: $('gameScreen') };
  const chapterOf = (i) => RAW[i].c || 0;
  const chapterIndex = (i) => i - RAW.findIndex((lv) => (lv.c || 0) === chapterOf(i));
  const title = (i) => Core.TITLES[i % Core.TITLES.length];

  function show(name) {
    state.screen = name;
    Object.entries(screens).forEach(([k, el]) => el.classList.toggle('hidden', k !== name));
    $('backButton').classList.toggle('invisible', name === 'menu');
    document.body.dataset.screen = name;
    if (name === 'menu') renderMenu();
    if (name === 'levels') renderLevels();
  }
  function toast(text, kind) {
    const el = $('toast'); el.textContent = text; el.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => { el.className = 'toast'; }, 1900);
  }
  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }

  // ---------- menu ----------
  function renderMenu() {
    const t = Core.totals(save, TOTAL);
    $('statStars').textContent = t.stars; $('statCleared').textContent = t.cleared; $('statHints').textContent = save.hints;
    const next = Core.firstUnsolved(save, TOTAL);
    const all = t.cleared >= TOTAL;
    $('playLabel').textContent = all ? '重温星图' : t.cleared ? '继续旅程' : '开始旅程';
    $('playSub').textContent = `${Core.CHAPTERS[chapterOf(next)].name} · ${Core.pad2(chapterIndex(next))}`;
  }

  // ---------- level select ----------
  function renderLevels() {
    const tabs = $('chapterTabs'); tabs.innerHTML = '';
    Core.CHAPTERS.forEach((ch, c) => {
      const st = Core.chapterStats(save, RAW, c);
      const b = document.createElement('button');
      b.className = 'chapter-tab' + (c === state.chapter ? ' active' : '') + (st.unlocked ? '' : ' locked');
      b.style.setProperty('--ch', ch.color);
      b.setAttribute('role', 'tab');
      b.innerHTML = `<b>${ch.name}</b><small>${st.unlocked ? `${st.cleared}/${st.count}` : '未解锁'}</small>`;
      b.addEventListener('click', () => { audio.tap(); state.chapter = c; renderLevels(); });
      tabs.append(b);
    });
    const ch = Core.CHAPTERS[state.chapter], st = Core.chapterStats(save, RAW, state.chapter);
    $('levelScreen').style.setProperty('--ch', ch.color);
    $('chapterEn').textContent = `CHAPTER ${state.chapter + 1} · ${ch.en}`;
    $('chapterName').textContent = ch.name; $('chapterDesc').textContent = ch.desc;
    $('chapterStars').textContent = st.stars; $('chapterStars').nextElementSibling.textContent = `/ ${st.count * 3} ★`;
    $('chapterBar').style.width = `${(st.cleared / st.count) * 100}%`;
    const grid = $('levelGrid'); grid.innerHTML = '';
    const next = Core.firstUnsolved(save, TOTAL);
    RAW.forEach((lv, i) => {
      if ((lv.c || 0) !== state.chapter) return;
      const unlocked = Core.isUnlocked(save, i), rec = save.levels[i];
      const b = document.createElement('button');
      b.className = 'level-card' + (rec && rec.stars ? ' complete' : '') + (unlocked ? '' : ' locked') + (i === next && unlocked && !(rec && rec.stars) ? ' current' : '');
      const stars = rec && rec.stars ? rec.stars : 0;
      b.innerHTML = unlocked
        ? `<span class="number">${Core.pad2(chapterIndex(i))}</span><span class="mini-stars">${[0, 1, 2].map((k) => `<i class="${k < stars ? 'on' : ''}">★</i>`).join('')}</span>`
        : '<svg viewBox="0 0 24 24" class="lock"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
      b.setAttribute('aria-label', `星图 ${i + 1}${unlocked ? '' : ' 未解锁'}`);
      b.addEventListener('click', () => {
        if (!unlocked) { toast('点亮前一张星图后解锁'); audio.bad(); return; }
        audio.tap(); startLevel(i);
      });
      grid.append(b);
    });
  }

  // ---------- board ----------
  const board = $('board');
  let els = null; // cached svg nodes for the current level
  const pt = (i) => ({ x: (i % state.L.w) * CELL + CELL / 2, y: Math.floor(i / state.L.w) * CELL + CELL / 2 });
  function el(tag, attrs, parent) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function buildBoard() {
    const L = state.L, color = Core.CHAPTERS[L.chapter].color;
    board.innerHTML = '';
    const pad = 14;
    board.setAttribute('viewBox', `${-pad} ${-pad} ${L.w * CELL + pad * 2} ${L.h * CELL + pad * 2}`);
    board.style.setProperty('--ch', color);
    const defs = el('defs', {}, board);
    defs.innerHTML = `<linearGradient id="pathGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${L.w * CELL}" y2="${L.h * CELL}"><stop offset="0" stop-color="${color}"/><stop offset="1" stop-color="#c3b5ff"/></linearGradient>
      <radialGradient id="nodeLit"><stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="#e6fffb"/><stop offset="1" stop-color="${color}"/></radialGradient>
      <filter id="blur8" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="8"/></filter>
      <filter id="blur4" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="4"/></filter>`;
    const gEdges = el('g', { class: 'edges' }, board);
    Core.gridPairs(L).forEach(([a, b, wall]) => {
      const A = pt(a), B = pt(b);
      if (!wall) { el('line', { class: 'edge', x1: A.x, y1: A.y, x2: B.x, y2: B.y }, gEdges); return; }
      const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2, dx = (B.x - A.x) / CELL, dy = (B.y - A.y) / CELL;
      el('line', { class: 'edge broken', x1: A.x, y1: A.y, x2: mx - dx * 14, y2: my - dy * 14 }, gEdges);
      el('line', { class: 'edge broken', x1: mx + dx * 14, y1: my + dy * 14, x2: B.x, y2: B.y }, gEdges);
      el('path', { class: 'wall-x', d: `M${mx - 6} ${my - 6} L${mx + 6} ${my + 6} M${mx + 6} ${my - 6} L${mx - 6} ${my + 6}` }, gEdges);
    });
    // empty sky markers keep the grid readable
    const gHoles = el('g', { class: 'holes' }, board);
    for (let i = 0; i < L.n; i++) if (!L.present[i]) { const p = pt(i); el('circle', { cx: p.x, cy: p.y, r: 2.2, class: 'hole' }, gHoles); }
    const glow = el('polyline', { class: 'path-glow', points: '' }, board);
    const line = el('polyline', { class: 'path-line', points: '' }, board);
    const core = el('polyline', { class: 'path-core', points: '' }, board);
    const rubber = el('line', { class: 'rubber', x1: 0, y1: 0, x2: 0, y2: 0 }, board);
    const ghost = el('polyline', { class: 'ghost', points: '' }, board);
    const gNodes = el('g', { class: 'nodes' }, board);
    const nodes = [];
    for (let i = 0; i < L.n; i++) {
      if (!L.present[i]) { nodes.push(null); continue; }
      const p = pt(i), g = el('g', { class: 'node', transform: `translate(${p.x} ${p.y})` }, gNodes);
      el('circle', { class: 'halo', r: 26 }, g);
      if (i === L.start) el('circle', { class: 'start-ring', r: 21 }, g);
      if (i === L.end) { el('circle', { class: 'end-ring', r: 22 }, g); el('circle', { class: 'end-ring inner', r: 16 }, g); }
      el('circle', { class: 'dot', r: 10 }, g);
      el('circle', { class: 'spark', r: 3.4 }, g);
      nodes.push(g);
    }
    const fx = el('g', { class: 'fx' }, board);
    const hand = el('g', { class: 'hand hidden' }, board);
    el('circle', { r: 17, class: 'hand-ring' }, hand); el('circle', { r: 8, class: 'hand-dot' }, hand);
    els = { glow, line, core, rubber, ghost, nodes, fx, hand };
  }
  function points(list) { return list.map((i) => { const p = pt(i); return p.x + ',' + p.y; }).join(' '); }
  function updateBoard() {
    const L = state.L, lit = new Set(state.path), head = state.path[state.path.length - 1];
    const pts = points(state.path);
    els.glow.setAttribute('points', pts); els.line.setAttribute('points', pts); els.core.setAttribute('points', pts);
    els.nodes.forEach((g, i) => {
      if (!g) return;
      g.classList.toggle('lit', lit.has(i));
      g.classList.toggle('head', i === head && !state.won);
      g.classList.toggle('is-start', i === L.start);
      g.classList.toggle('is-end', i === L.end);
      g.classList.toggle('waiting', !state.path.length && i === L.start);
    });
    // rubber band from head to finger
    if (state.dragging && state.pointer && state.path.length && !state.won) {
      const p = pt(head);
      els.rubber.setAttribute('x1', p.x); els.rubber.setAttribute('y1', p.y);
      els.rubber.setAttribute('x2', state.pointer.x); els.rubber.setAttribute('y2', state.pointer.y);
      els.rubber.classList.add('on');
    } else els.rubber.classList.remove('on');
    // hint ghost
    if (state.ghost.length) {
      const g = state.path.length ? [head].concat(state.ghost) : state.ghost;
      els.ghost.setAttribute('points', points(g)); els.ghost.classList.add('on');
    } else els.ghost.classList.remove('on');
    els.nodes.forEach((g, i) => { if (g) g.classList.toggle('hinted', state.ghost.indexOf(i) >= 0); });
    // HUD
    $('progressBar').style.width = `${(state.path.length / L.count) * 100}%`;
    $('undoButton').disabled = !state.path.length || state.won;
    $('resetButton').disabled = !state.path.length || state.won;
    $('hintBadge').textContent = save.hints;
    $('hintButton').classList.toggle('empty', save.hints <= 0);
    renderInstruction();
  }
  function renderInstruction() {
    const L = state.L, ins = $('instruction');
    let html;
    if (state.won) html = '<strong>夜空亮了</strong>';
    else if (!state.path.length) html = `按住<span class="mini-dot"></span>起点，一笔点亮 <strong>${L.count}</strong> 颗星`;
    else if (L.end >= 0) html = `已点亮 <strong>${state.path.length}</strong> / ${L.count} · 最后停在<span class="mini-dot gold"></span>归宿星`;
    else html = `已点亮 <strong>${state.path.length}</strong> / ${L.count} 颗星`;
    ins.innerHTML = html;
  }
  function burst(i, big) {
    if (reduceMotion) return;
    const p = pt(i);
    const r = el('circle', { class: 'burst' + (big ? ' big' : ''), cx: p.x, cy: p.y, r: 12 }, els.fx);
    setTimeout(() => r.remove(), 650);
  }

  // ---------- level flow ----------
  function startLevel(i) {
    state.level = i; state.L = Core.decode(RAW[i], i); state.path = []; state.won = false; state.hintsUsed = 0;
    state.ghost = []; state.startedAt = 0; state.elapsed = 0; state.dragging = false; state.chapter = chapterOf(i);
    closeModal('winModal');
    show('game');
    const ch = Core.CHAPTERS[state.L.chapter];
    $('gameScreen').style.setProperty('--ch', ch.color);
    $('chapterLabel').textContent = `${ch.name} · ${Core.pad2(chapterIndex(i))}`;
    $('levelTitle').textContent = title(i);
    $('levelCounter').textContent = `${String(i + 1).padStart(2, '0')} / ${TOTAL}`;
    $('prevLevel').disabled = i === 0;
    $('nextLevel').disabled = i >= TOTAL - 1 || !Core.isUnlocked(save, i + 1);
    $('timer').textContent = '0:00';
    buildBoard(); updateBoard();
    const intro = Core.INTROS[i];
    if (intro && !save.seenIntro[i]) showIntro(i); else maybeTutorial();
  }
  function showIntro(i) {
    const intro = Core.INTROS[i];
    $('introTitle').textContent = intro.title;
    $('introTitle').style.color = Core.CHAPTERS[RAW[i].c || 0].color;
    $('introLines').innerHTML = intro.lines.map((l) => `<li>${l}</li>`).join('');
    $('introDemo').innerHTML = introDemo(i);
    openModal('introModal');
    $('introOk').onclick = () => { save.seenIntro[i] = 1; persist(); closeModal('introModal'); audio.tap(); maybeTutorial(); };
  }
  function introDemo(i) {
    const c = Core.CHAPTERS[RAW[i].c || 0].color;
    const base = `<svg viewBox="0 0 220 90"><g stroke="#33476a" stroke-width="2"><line x1="30" y1="45" x2="190" y2="45"/></g>`;
    if (i === 20) return base + `<polyline points="30,45 70,45" class="demo-line" style="stroke:${c}"/><circle cx="30" cy="45" r="8" fill="${c}"/><circle cx="70" cy="45" r="8" fill="${c}"/><circle cx="110" cy="45" r="2.5" fill="#55657e"/><circle cx="150" cy="45" r="8" class="demo-dim"/><circle cx="190" cy="45" r="8" class="demo-dim"/><text x="110" y="78" text-anchor="middle">缺口不用点亮</text></svg>`;
    if (i === 40) return base + `<polyline points="30,45 190,45" class="demo-line" style="stroke:${c}"/>${[30, 70, 110, 150].map((x) => `<circle cx="${x}" cy="45" r="8" fill="${c}"/>`).join('')}<circle cx="190" cy="45" r="17" fill="none" stroke="#ffd38a" stroke-width="2.5"/><circle cx="190" cy="45" r="8" fill="#ffd38a"/><text x="190" y="82" text-anchor="middle">终点</text></svg>`;
    if (i === 60) return `<svg viewBox="0 0 220 90"><line x1="30" y1="45" x2="96" y2="45" class="demo-broken"/><line x1="124" y1="45" x2="190" y2="45" class="demo-broken"/><path d="M104 37 L116 53 M116 37 L104 53" stroke="#ff9fbf" stroke-width="3" stroke-linecap="round"/><circle cx="30" cy="45" r="8" fill="${c}"/><circle cx="190" cy="45" r="8" class="demo-dim"/><text x="110" y="82" text-anchor="middle">此路不通</text></svg>`;
    if (i === 80) return `<svg viewBox="0 0 220 90">${[30, 70, 110, 150, 190].map((x, k) => `<circle cx="${x}" cy="45" r="${k === 2 ? 2.5 : 8}" fill="${k === 2 ? '#55657e' : k === 4 ? '#ffd38a' : c}"/>`).join('')}<text x="110" y="82" text-anchor="middle">规则交织</text></svg>`;
    return `<svg viewBox="0 0 220 90" class="demo-anim"><g stroke="#33476a" stroke-width="2"><line x1="40" y1="30" x2="180" y2="30"/><line x1="40" y1="30" x2="40" y2="70"/><line x1="110" y1="30" x2="110" y2="70"/><line x1="180" y1="30" x2="180" y2="70"/><line x1="40" y1="70" x2="180" y2="70"/></g><polyline points="40,30 110,30 180,30 180,70 110,70 40,70" class="demo-trace" style="stroke:${c}"/>${[[40, 30], [110, 30], [180, 30], [180, 70], [110, 70], [40, 70]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="8" fill="${c}"/>`).join('')}</svg>`;
  }
  // first level: animated finger tracing the opening moves until the player starts
  let tutTimer = 0;
  function maybeTutorial() {
    clearInterval(tutTimer);
    els.hand.classList.add('hidden');
    if (state.level !== 0 || Core.isCleared(save, 0)) return;
    const route = state.L.sol.slice(0, 4);
    let k = 0;
    const step = () => {
      if (state.path.length || state.screen !== 'game' || state.level !== 0) { els.hand.classList.add('hidden'); clearInterval(tutTimer); return; }
      els.hand.classList.remove('hidden');
      const p = pt(route[k % (route.length + 1) === route.length ? route.length - 1 : k % (route.length + 1)]);
      els.hand.setAttribute('transform', `translate(${p.x} ${p.y})`);
      els.hand.classList.toggle('press', k % (route.length + 1) !== route.length);
      k++;
    };
    step(); tutTimer = setInterval(step, 620);
  }

  function tick() {
    if (state.screen === 'game' && state.startedAt && !state.won) {
      $('timer').textContent = Core.fmtTime(Date.now() - state.startedAt);
    }
  }
  setInterval(tick, 500);

  function extend(j) {
    const L = state.L;
    state.path.push(j);
    if (!state.startedAt) state.startedAt = Date.now();
    if (state.ghost.length) { if (state.ghost[0] === j) state.ghost.shift(); else state.ghost = []; }
    audio.step(state.path.length); buzz(6); burst(j);
    if (Core.isComplete(L, state.path)) { win(); return; }
    if (state.path.length === L.count && L.end >= 0) { toast('最后一笔要停在归宿星上', 'warn'); audio.bad(); buzz(30); return; }
    const seen = new Array(L.n).fill(false); state.path.forEach((p) => { seen[p] = true; });
    if (!Core.freeMoves(L, state.path, seen).length && Date.now() - state.lastStuck > 1500) {
      state.lastStuck = Date.now();
      toast('走进死角了 · 拖回去或点撤销', 'warn'); audio.bad(); buzz([20, 40, 20]);
      const g = els.nodes[j]; if (g) { g.classList.remove('shake'); void g.getBBox(); g.classList.add('shake'); }
    }
  }
  function retract(toLength) {
    if (state.path.length <= toLength) return;
    state.path.length = toLength;
    state.ghost = [];
    audio.back(); buzz(3);
  }
  function handleNode(j, fromDown) {
    const L = state.L, path = state.path;
    if (j < 0 || state.won) return;
    if (!path.length) {
      if (j !== L.start) { if (fromDown) { toast('从发光的起点开始'); audio.bad(); flashStart(); } return; }
      path.push(j); if (!state.startedAt) state.startedAt = Date.now();
      if (state.ghost[0] === j) state.ghost.shift();
      audio.step(1); buzz(6); burst(j); updateBoard(); return;
    }
    const head = path[path.length - 1];
    if (j === head) return;
    const at = path.indexOf(j);
    if (at >= 0) {
      // dragging back over the trail (or tapping a lit star) rewinds to it
      if (fromDown || at === path.length - 2) { retract(at + 1); updateBoard(); }
      return;
    }
    if (Core.isNeighbor(L, head, j)) { extend(j); updateBoard(); return; }
    if (fromDown) { audio.bad(); if (Core.isWall(L, head, j)) toast('断桥无法通行'); }
  }
  function flashStart() {
    const g = els.nodes[state.L.start]; if (!g) return;
    g.classList.remove('shake'); void g.getBBox(); g.classList.add('shake');
  }

  // ---------- input ----------
  function boardPoint(ev) {
    const m = board.getScreenCTM(); if (!m) return null;
    const p = board.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY;
    return p.matrixTransform(m.inverse());
  }
  function nodeAt(p, radius) {
    const L = state.L;
    const x = Math.floor(p.x / CELL), y = Math.floor(p.y / CELL);
    if (x < 0 || y < 0 || x >= L.w || y >= L.h) return -1;
    const i = y * L.w + x;
    if (!L.present[i]) return -1;
    const c = pt(i), dx = p.x - c.x, dy = p.y - c.y;
    return dx * dx + dy * dy <= (CELL * radius) * (CELL * radius) ? i : -1;
  }
  board.addEventListener('pointerdown', (ev) => {
    if (state.won || !state.L) return;
    ev.preventDefault();
    try { board.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    const p = boardPoint(ev); if (!p) return;
    state.dragging = true; state.pointer = p; state.lastP = p;
    handleNode(nodeAt(p, 0.48), true);
    updateBoard();
  });
  board.addEventListener('pointermove', (ev) => {
    if (!state.dragging || state.won) return;
    const p = boardPoint(ev); if (!p) return;
    // sample the segment so quick swipes never skip a star
    const last = state.lastP || p, dist = Math.hypot(p.x - last.x, p.y - last.y), steps = Math.max(1, Math.ceil(dist / (CELL * 0.2)));
    for (let s = 1; s <= steps; s++) {
      const q = { x: last.x + ((p.x - last.x) * s) / steps, y: last.y + ((p.y - last.y) * s) / steps };
      handleNode(nodeAt(q, 0.4), false);
      if (state.won) break;
    }
    state.lastP = p; state.pointer = p;
    updateBoard();
  });
  const endDrag = () => { if (!state.dragging) return; state.dragging = false; state.pointer = null; if (state.L && !state.won) updateBoard(); };
  board.addEventListener('pointerup', endDrag);
  board.addEventListener('pointercancel', endDrag);
  board.addEventListener('lostpointercapture', endDrag);

  // ---------- win ----------
  function win() {
    state.won = true; state.dragging = false; state.ghost = [];
    const time = Date.now() - (state.startedAt || Date.now());
    const res = Core.recordWin(save, state.level, { hintsUsed: state.hintsUsed, time });
    persist();
    updateBoard();
    audio.win(); buzz([12, 50, 12, 50, 30]);
    const svgRoot = board;
    svgRoot.classList.remove('celebrate'); void svgRoot.getBBox(); svgRoot.classList.add('celebrate');
    state.path.forEach((i, k) => { const g = els.nodes[i]; if (g) g.style.setProperty('--d', `${k * 28}ms`); });
    if (!reduceMotion) setTimeout(() => particles(), 120);
    setTimeout(() => showWin(res, time), reduceMotion ? 200 : 1050);
  }
  function particles() {
    const L = state.L, cx = (L.w * CELL) / 2, cy = (L.h * CELL) / 2;
    for (let k = 0; k < 26; k++) {
      const a = (k / 26) * Math.PI * 2 + Math.random() * 0.3, d = 140 + Math.random() * 160;
      const c = el('circle', { class: 'particle', cx, cy, r: 2 + Math.random() * 3.5 }, els.fx);
      c.style.setProperty('--tx', `${Math.cos(a) * d}px`); c.style.setProperty('--ty', `${Math.sin(a) * d}px`);
      c.style.animationDelay = `${Math.random() * 120}ms`;
      if (k % 3 === 0) c.classList.add('alt');
      setTimeout(() => c.remove(), 1500);
    }
  }
  function showWin(res, time) {
    if (state.screen !== 'game') return;
    const rec = save.levels[state.level];
    $('winTitle').textContent = res.stars === 3 ? '夜空亮了。' : res.stars === 2 ? '光找到了路。' : '星图已点亮。';
    $('winEyebrow').textContent = `${Core.CHAPTERS[state.L.chapter].name} · ${Core.pad2(chapterIndex(state.level))} · ${title(state.level)}`;
    $('winTime').textContent = Core.fmtTime(time);
    $('winHints').textContent = state.hintsUsed;
    $('winBest').textContent = rec && rec.time ? Core.fmtTime(rec.time) : '—';
    const stars = $('winStars').children;
    [...stars].forEach((s, k) => { s.className = 'star'; setTimeout(() => { if (k < res.stars) { s.className = 'star on'; audio.star(k); buzz(8); } }, 300 + k * 260); });
    const reward = res.hintReward ? '✦ 获得 1 个提示' : res.firstClear ? `再点亮 ${res.untilReward} 张新星图可获得提示` : res.newBest ? '刷新了最佳用时' : '';
    $('winReward').textContent = reward; $('winReward').classList.toggle('gain', !!res.hintReward);
    const last = state.level >= TOTAL - 1;
    const chapterEnd = !last && chapterOf(state.level + 1) !== chapterOf(state.level);
    $('continueButton').firstElementChild.textContent = last ? '回到星图' : chapterEnd ? `前往「${Core.CHAPTERS[chapterOf(state.level + 1)].name}」` : '下一片星空';
    openModal('winModal');
    $('nextLevel').disabled = last;
  }

  // ---------- controls ----------
  function onHint() {
    if (state.won) return;
    if (save.hints <= 0) { toast(`提示用完了 · 每点亮 ${Core.HINT_EVERY} 张新星图获得 1 个`); audio.bad(); return; }
    const before = state.path.length;
    const h = Core.hint(state.L, state.path, 3);
    save.hints--; state.hintsUsed++; persist();
    if (h.keep < before) { state.path.length = h.keep; toast(h.keep ? `这条路走不通，已退回第 ${h.keep} 颗星` : '从起点重新开始吧'); }
    else toast(state.hintsUsed === 1 ? '沿着虚线继续 · 本关最多 2 星' : '沿着虚线继续');
    state.ghost = h.next.slice();
    audio.hint(); buzz(10);
    updateBoard();
  }
  $('hintButton').addEventListener('click', onHint);
  $('undoButton').addEventListener('click', () => { if (state.path.length && !state.won) { retract(state.path.length - 1); updateBoard(); } });
  $('resetButton').addEventListener('click', () => { if (state.path.length && !state.won) { retract(0); state.startedAt = 0; $('timer').textContent = '0:00'; updateBoard(); } });
  $('prevLevel').addEventListener('click', () => { if (state.level > 0) { audio.tap(); startLevel(state.level - 1); } });
  $('nextLevel').addEventListener('click', () => { if (state.level < TOTAL - 1 && Core.isUnlocked(save, state.level + 1)) { audio.tap(); startLevel(state.level + 1); } });
  $('replayButton').addEventListener('click', () => { audio.tap(); startLevel(state.level); });
  $('mapButton').addEventListener('click', () => { audio.tap(); closeModal('winModal'); show('levels'); });
  $('continueButton').addEventListener('click', () => {
    audio.tap(); closeModal('winModal');
    if (state.level < TOTAL - 1) startLevel(state.level + 1); else show('levels');
  });
  $('playButton').addEventListener('click', () => { audio.tap(); startLevel(Core.firstUnsolved(save, TOTAL)); });
  $('levelsButton').addEventListener('click', () => { audio.tap(); state.chapter = chapterOf(Core.firstUnsolved(save, TOTAL)); show('levels'); });
  $('backButton').addEventListener('click', () => {
    audio.tap();
    if (state.screen === 'game') { clearInterval(tutTimer); show('levels'); } else show('menu');
  });
  // settings
  function renderToggles() {
    document.querySelectorAll('.toggle').forEach((t) => t.classList.toggle('on', !!save.settings[t.dataset.key]));
  }
  document.querySelectorAll('.toggle').forEach((t) => t.addEventListener('click', () => {
    const k = t.dataset.key; save.settings[k] = !save.settings[k]; persist(); renderToggles();
    audio.setSfx(save.settings.sfx); audio.setMusic(save.settings.music);
    if (k === 'vibrate') buzz(15);
    audio.tap();
  }));
  $('settingsButton').addEventListener('click', () => { renderToggles(); openModal('settingsModal'); });
  $('closeSettings').addEventListener('click', () => closeModal('settingsModal'));
  $('settingsPrivacy').addEventListener('click', () => { closeModal('settingsModal'); openModal('privacyModal'); });
  $('privacyButton').addEventListener('click', () => openModal('privacyModal'));
  $('closePrivacy').addEventListener('click', () => closeModal('privacyModal'));
  $('resetProgress').addEventListener('click', () => { closeModal('settingsModal'); openModal('confirmModal'); });
  $('confirmNo').addEventListener('click', () => closeModal('confirmModal'));
  $('confirmYes').addEventListener('click', () => {
    const settings = save.settings;
    Object.keys(save).forEach((k) => delete save[k]);
    Object.assign(save, Core.newSave(), { settings });
    persist(); closeModal('confirmModal'); show('menu'); toast('进度已清空');
  });
  document.querySelectorAll('.modal-backdrop').forEach((m) => m.addEventListener('click', (ev) => {
    if (ev.target === m && (m.id === 'settingsModal' || m.id === 'privacyModal' || m.id === 'confirmModal')) closeModal(m.id);
  }));
  document.addEventListener('keydown', (ev) => {
    if (state.screen !== 'game') return;
    if ((ev.key === 'z' && (ev.ctrlKey || ev.metaKey)) || ev.key === 'Backspace') $('undoButton').click();
  });

  // ---------- starry background ----------
  (function sky() {
    const cv = $('sky'), cx = cv.getContext('2d');
    let W = 0, H = 0, stars = [], shoot = null, last = 0;
    function resize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      W = window.innerWidth; H = window.innerHeight;
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      cx.setTransform(dpr, 0, 0, dpr, 0, 0);
      let seed = 7;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      stars = Array.from({ length: Math.round((W * H) / 5200) }, () => ({ x: rnd() * W, y: rnd() * H, r: rnd() < 0.12 ? 1.5 : 0.5 + rnd() * 0.8, p: rnd() * 6.28, s: 0.6 + rnd() * 1.6, c: rnd() < 0.3 ? '179,160,255' : rnd() < 0.5 ? '134,231,224' : '230,238,255' }));
      draw(0);
    }
    function draw(t) {
      cx.clearRect(0, 0, W, H);
      for (const s of stars) {
        const a = reduceMotion ? 0.55 : 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * 0.001 * s.s + s.p));
        cx.fillStyle = `rgba(${s.c},${a.toFixed(3)})`;
        cx.beginPath(); cx.arc(s.x, s.y, s.r, 0, 6.283); cx.fill();
      }
      if (shoot) {
        const k = (t - shoot.t) / 900;
        if (k > 1) shoot = null;
        else {
          const x = shoot.x + shoot.dx * k * 260, y = shoot.y + shoot.dy * k * 260;
          const g = cx.createLinearGradient(x, y, x - shoot.dx * 90, y - shoot.dy * 90);
          g.addColorStop(0, `rgba(230,250,255,${0.8 * (1 - k)})`); g.addColorStop(1, 'rgba(230,250,255,0)');
          cx.strokeStyle = g; cx.lineWidth = 1.4; cx.beginPath(); cx.moveTo(x, y); cx.lineTo(x - shoot.dx * 90, y - shoot.dy * 90); cx.stroke();
        }
      }
    }
    function loop(t) {
      requestAnimationFrame(loop);
      audio.update();
      if (document.hidden || reduceMotion || t - last < 33) return;
      last = t;
      if (!shoot && Math.random() < 0.0025) shoot = { t, x: Math.random() * W * 0.8 + W * 0.2, y: Math.random() * H * 0.35, dx: -0.86, dy: 0.5 };
      draw(t);
    }
    window.addEventListener('resize', resize);
    resize(); requestAnimationFrame(loop);
  })();

  show('menu');
  // expose a tiny debug hook for automated tests
  window.__osl = { state, save, Core, startLevel, solve: () => state.L.sol.slice() };
})();
