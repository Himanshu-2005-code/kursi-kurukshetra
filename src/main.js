import { Input, Pad, isTouchDevice } from './input.js';
import { audio } from './audio.js';
import { ROSTER, altLook } from './roster.js';
import { STAGES, StageRenderer, W, H, GROUND } from './stages.js';
import { drawFighter, drawPortrait, idlePose, POSES, mkPose, setRenderScale, setQuality, getQuality } from './rig.js';
import { Fight } from './fight.js';
import { CPU, Dummy } from './ai.js';

const canvas = document.getElementById('game');
const g = canvas.getContext('2d');
const $ = (s) => document.querySelector(s);
const input = new Input();
input.bindTouch(document.getElementById('touch'));
const touch = isTouchDevice();
// Render at higher resolution for crisp characters (a bit lower on phones to keep 60fps).
const RS = touch ? 1.25 : 1.5;
canvas.width = 1280 * RS; canvas.height = 720 * RS;
setRenderScale(RS);

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const state = {
  screen: 'title',
  mode: 'cpu',
  p1: 0, p2: 1, picking: 0, tab: 'neta',
  stage: store.get('kk-stage', 0),
  level: store.get('kk-level', 'normal'),
  gfx: store.get('kk-gfx', '3d'),
  dummy: store.get('kk-dummy', 'stand'),
  arc: null, curStage: 0,
  scene3d: null, loading3d: false,
  bossUnlocked: store.get('kk-boss', false),
  fight: null, paused: false, cpus: null, pads: null,
  t: 0,
};

const backdrop = { stage: new StageRenderer('rally') };

// ---------- screens ----------
function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + id));
  state.screen = id;
  document.getElementById('touch').classList.toggle('on', touch && id === 'fight');
}
function showModal(id, on) { document.getElementById('screen-' + id).classList.toggle('active', on); }

document.addEventListener('click', (e) => {
  audio.unlock();
  const a = e.target.closest('[data-action]')?.dataset.action;
  if (!a) { if (state.screen === 'title' && !e.target.closest('.title-menu') && !e.target.closest('.screen.modal')) goSelect('cpu'); return; }
  audio.play('select');
  switch (a) {
    case 'vs-cpu': goSelect('cpu'); break;
    case 'vs-2p': goSelect('2p'); break;
    case 'arcade': goSelect('arcade'); break;
    case 'training': goSelect('training'); break;
    case 'camp-fight': showModal('campaign', false); startFight(); break;
    case 'next-stop': showModal('results', false); showCampaign(); break;
    case 'continue': showModal('results', false); state.arc.continues++; state.arc.score = Math.floor(state.arc.score * 0.75); startFight(); break;
    case 'train-toggle': { const b = $('#train-body'); b.hidden = !b.hidden; $('.train-toggle').textContent = b.hidden ? 'MOVES ▸' : 'MOVES ▾'; break; }
    case 'how': showModal('how', true); break;
    case 'rankings': openRankings(); break;
    case 'close-rankings': showModal('rankings', false); break;
    case 'close-how': showModal('how', false); break;
    case 'back': show('title'); break;
    case 'fight': if (state.mode === 'arcade') newCampaign(); else startFight(); break;
    case 'pause': pause(true); break;
    case 'resume': pause(false); break;
    case 'toggle-sound': audio.setMuted(!audio.muted); syncToggles(); break;
    case 'toggle-voice': audio.setVoice(!audio.voiceOn); syncToggles(); break;
    case 'quit': quitToSelect(); break;
    case 'rematch': showModal('results', false); startFight(); break;
  }
});

function syncToggles() {
  $('#btn-sound').textContent = 'SOUND: ' + (audio.muted ? 'OFF' : 'ON');
  $('#btn-voice').textContent = 'VOICE LINES: ' + (audio.voiceOn ? 'ON' : 'OFF');
}
syncToggles();

function goSelect(mode) {
  audio.unlock();
  if (touch && document.documentElement.requestFullscreen && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
  state.mode = mode;
  input.twoPlayer = mode === '2p';
  state.picking = 0;
  $('#select-mode').textContent = { cpu: '1P vs CPU', '2p': '1P vs 2P · LOCAL', arcade: 'CAMPAIGN · PICK YOUR NETA', training: 'TRAINING' }[mode];
  $('#preview-p2 .pv-tag').textContent = { cpu: 'CPU', '2p': 'P2', arcade: 'RIVALS', training: 'DUMMY' }[mode];
  $('#preview-p2').style.visibility = mode === 'arcade' ? 'hidden' : '';
  $('#opt-cpu-wrap').style.display = mode === 'cpu' ? '' : 'none';
  $('#opt-dummy-wrap').style.display = mode === 'training' ? '' : 'none';
  $('#btn-fight').textContent = mode === 'arcade' ? 'START ›' : mode === 'training' ? 'PRACTISE' : 'FIGHT!';
  buildSelect();
  show('select');
}

function available(i) { return !ROSTER[i].boss || state.bossUnlocked; }

function buildSelect() {
  const grid = $('#roster-grid');
  grid.innerHTML = '';
  ROSTER.forEach((c, i) => {
    if ((c.group || 'neta') !== state.tab) return;
    const cell = document.createElement('div');
    cell.dataset.i = i;
    cell.className = 'cell' + (available(i) ? '' : ' locked');
    const cv = document.createElement('canvas'); cv.width = 160; cv.height = 160;
    const cg = cv.getContext('2d');
    const bg = cg.createRadialGradient(80, 70, 10, 80, 80, 110); bg.addColorStop(0, c.color + '88'); bg.addColorStop(1, '#120804');
    cg.fillStyle = bg; cg.fillRect(0, 0, 160, 160);
    drawPortrait(cg, c.look, 74, 62, 150, {});
    cell.appendChild(cv);
    const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = c.boss && !state.bossUnlocked ? 'BOSS · ???' : c.name; cell.appendChild(nm);
    cell.addEventListener('click', (e) => {
      e.stopPropagation(); audio.unlock();
      if (!available(i)) { audio.play('block'); flashHint('Win any match in VS CPU to unlock the boss.'); return; }
      audio.play('select');
      if (state.mode === 'arcade') state.p1 = i;
      else if (state.picking === 0) { state.p1 = i; state.picking = 1; } else { state.p2 = i; state.picking = 0; }
      refreshSelect();
    });
    grid.appendChild(cell);
  });
  const seg = (el, items, cur, onPick) => {
    el.innerHTML = '';
    items.forEach(([v, label]) => {
      const b = document.createElement('button'); b.textContent = label; b.className = v === cur ? 'on' : '';
      b.addEventListener('click', (e) => { e.stopPropagation(); audio.play('select'); onPick(v); });
      el.appendChild(b);
    });
  };
  seg($('#roster-tabs'), [['neta', 'NETAS'], ['filmy', 'FILMY']], state.tab, (v) => { state.tab = v; buildSelect(); });
  seg($('#opt-stage'), STAGES.map((s, i) => [i, s.name]), state.stage, (v) => { state.stage = v; store.set('kk-stage', v); buildSelect(); });
  seg($('#opt-gfx'), [['3d', '3D (BETA)'], ['2d', '2D']], state.gfx, (v) => { state.gfx = v; store.set('kk-gfx', v); buildSelect(); });
  const dummies = [['stand', 'STAND'], ['crouch', 'CROUCH'], ['block', 'BLOCK'], ['cpu', 'FIGHT BACK']];
  seg($('#opt-dummy'), dummies, state.dummy, (v) => { state.dummy = v; store.set('kk-dummy', v); buildSelect(); });
  seg($('#opt-cpu'), [['easy', 'EASY'], ['normal', 'NORMAL'], ['hard', 'HARD']], state.level, (v) => { state.level = v; store.set('kk-level', v); buildSelect(); });
  backdrop.stage = new StageRenderer(STAGES[state.stage].id);
  refreshSelect();
}

let hintTimer;
function flashHint(t) { const h = $('#select-hint'); const old = h.dataset.orig || h.textContent; h.dataset.orig = old; h.textContent = t; h.style.opacity = 1; clearTimeout(hintTimer); hintTimer = setTimeout(() => { h.textContent = old; h.style.opacity = ''; }, 2200); }

function refreshSelect() {
  document.querySelectorAll('.cell').forEach((c) => {
    const i = Number(c.dataset.i);
    c.classList.toggle('p1', i === state.p1); c.classList.toggle('p2', i === state.p2);
    c.querySelectorAll('.badge').forEach((b) => b.remove());
    if (i === state.p1) { const b = document.createElement('div'); b.className = 'badge b1'; b.textContent = 'P1'; c.appendChild(b); }
    if (i === state.p2 && state.mode !== 'arcade') { const b = document.createElement('div'); b.className = 'badge b2'; b.textContent = { cpu: 'CPU', '2p': 'P2', training: 'DUMMY' }[state.mode]; c.appendChild(b); }
  });
  [['#preview-p1', state.p1], ['#preview-p2', state.p2]].forEach(([sel, i]) => {
    const c = ROSTER[i];
    $(sel + ' .pv-name').textContent = c.name;
    $(sel + ' .pv-title').textContent = c.title;
    $(sel + ' .pv-quote').textContent = '"' + c.lines.intro[0] + '"';
    $(sel + ' .pv-name').style.color = c.color;
  });
}

function drawPreviews() {
  [['#preview-p1', state.p1, 1], ['#preview-p2', state.p2, -1]].forEach(([sel, i, facing]) => {
    const cv = $(sel + ' canvas'); const cg = cv.getContext('2d');
    cg.clearRect(0, 0, cv.width, cv.height);
    const c = ROSTER[i];
    const look = state.p1 === state.p2 && sel === '#preview-p2' ? altLook(c.look) : c.look;
    cg.fillStyle = 'rgba(0,0,0,.35)'; cg.beginPath(); cg.ellipse(180, 372, 90, 14, 0, 0, 7); cg.fill();
    drawFighter(cg, look, idlePose(state.t), 180, 370, facing, { scale: 1.38 });
  });
}

// ---------- keyboard ----------
input.onKey((code) => {
  audio.unlock();
  if (code === 'KeyM') audio.toggleMusic();
  if (code === 'KeyN') { audio.setMuted(!audio.muted); syncToggles(); }
  if (code === 'KeyV') { audio.setVoice(!audio.voiceOn); syncToggles(); }
  if (state.screen === 'title' && (code === 'Enter' || code === 'Space')) goSelect('cpu');
  else if (state.screen === 'select') {
    const n = ROSTER.length;
    const step = (cur, d) => { let v = cur; do { v = (v + d + n) % n; } while (!available(v)); return v; };
    // Keep the grid on the tab of the fighter just chosen, so the highlight is always visible.
    const pickFor = (who, d) => {
      state[who] = step(state[who], d); audio.play('select');
      const group = ROSTER[state[who]].group || 'neta';
      if (group !== state.tab) { state.tab = group; buildSelect(); } else refreshSelect();
    };
    if (code === 'ArrowLeft' || code === 'KeyA') pickFor('p1', -1);
    if (code === 'ArrowRight' || code === 'KeyD') pickFor('p1', 1);
    if (code === 'ArrowUp' || code === 'KeyW') pickFor('p2', -1);
    if (code === 'ArrowDown' || code === 'KeyS') pickFor('p2', 1);
    if (code === 'KeyT') { state.stage = (state.stage + 1) % STAGES.length; store.set('kk-stage', state.stage); buildSelect(); }
    if (code === 'Digit1' || code === 'Digit2' || code === 'Digit3') { state.level = ['easy', 'normal', 'hard'][+code.slice(-1) - 1]; store.set('kk-level', state.level); buildSelect(); }
    if (code === 'Enter') startFight();
    if (code === 'Escape') show('title');
  } else if (state.screen === 'fight') {
    if (code === 'Escape' || code === 'KeyP') pause(!state.paused);
    if (state.fight?.phase === 'intro' && (code === 'Enter' || code === 'KeyJ' || code === 'Space')) state.fight.skipIntro();
  }
});

// ---------- fight ----------
function startFight() {
  audio.unlock();
  audio.play('confirm');
  const arc = state.mode === 'arcade' ? state.arc : null;
  const p2 = arc ? ROSTER.findIndex((c) => c.id === arc.ladder[arc.i]) : state.p2;
  const c1 = ROSTER[state.p1], c2 = ROSTER[p2];
  const looks = [c1.look, state.p1 === p2 ? altLook(c2.look) : c2.look];
  state.curStage = arc ? arc.stages[arc.i] : state.stage;
  state.pads = [new Pad(), new Pad()];
  const opp = arc ? new CPU(LADDER_LEVELS[arc.i]) : state.mode === 'cpu' ? new CPU(state.level) : state.mode === 'training' ? new Dummy(state.dummy) : null;
  state.cpus = [null, opp];
  state.fight = new Fight({
    chars: [c1, c2], looks, pads: state.pads, stage: STAGES[state.curStage].id,
    cpu: state.cpus, onEnd: onMatchEnd, training: state.mode === 'training',
  });
  setupTraining(c1);
  state.fight.touchLayout = touch;
  state.paused = false;
  showModal('pause', false); showModal('results', false);
  show('fight');
  audio.startMusic(STAGES[state.curStage].music);
  drop3d();
  if (state.gfx === '3d') start3d(state.fight);
}

// ---------- 3D (beta) ----------
const canvas3d = document.getElementById('game3d');
let three = null;
function drop3d() {
  if (state.scene3d) { try { state.scene3d.dispose(); } catch {} }
  state.scene3d = null; state.loading3d = false;
  canvas3d.hidden = true;
  if (state.fight) state.fight.mode3d = false;
}
async function start3d(fight) {
  state.loading3d = true;
  const box = $('#loading3d'), bar = $('#loading3d-bar');
  box.hidden = false; bar.style.width = '5%';
  try {
    three = three || await import('./three3d.js');
    await three.loadModel((p) => { bar.style.width = Math.round(10 + p * 85) + '%'; });
    if (state.fight !== fight) return; // the player left while it loaded
    state.scene3d = new three.Scene3D(canvas3d, fight, RS);
    fight.mode3d = true;
    canvas3d.hidden = false;
  } catch (e) {
    console.error(e);
    state.gfx = '2d';
    flashToast('3D could not load on this device, so the game is using 2D graphics.');
  } finally {
    state.loading3d = false; box.hidden = true;
  }
}
function flashToast(t) {
  const el = $('#toast'); el.textContent = t; el.hidden = false;
  clearTimeout(flashToast.tm); flashToast.tm = setTimeout(() => { el.hidden = true; }, 4000);
}

// Leaving the tab or app mid-fight (a call, a notification) pauses the game,
// so nobody loses a round while they're away.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.screen === 'fight' && !state.paused) pause(true);
});

function pause(on) {
  if (state.screen !== 'fight' || !state.fight || state.fight.phase === 'over') return;
  state.paused = on;
  showModal('pause', on);
  if (on) audio.stopMusic(); else audio.startMusic(STAGES[state.curStage].music);
}

function quitToSelect() {
  drop3d();
  showModal('campaign', false);
  $('#train-panel').hidden = true;
  state.fight = null; state.paused = false;
  showModal('pause', false); showModal('results', false);
  audio.stopMusic();
  if (window.speechSynthesis) speechSynthesis.cancel();
  buildSelect(); show('select');
}

// ---------- campaign ----------
const LADDER_LEVELS = ['easy', 'easy', 'normal', 'normal', 'normal', 'hard', 'hard'];
function newCampaign() {
  const me = ROSTER[state.p1].id;
  const pool = ROSTER.filter((c) => !c.boss && c.id !== me).map((c) => c.id);
  for (let i = pool.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const ladder = pool.slice(0, 6);
  ladder.push(me === 'highcommand' ? pool[6] : 'highcommand'); // the final stop is the boss
  const stages = ladder.map((_, i) => (i === 6 ? 0 : i % STAGES.length));
  state.arc = { ladder, stages, i: 0, score: 0, continues: 0 };
  showCampaign();
}

function showCampaign() {
  const a = state.arc;
  $('#camp-score').textContent = a.score.toLocaleString('en-IN');
  $('#camp-best').textContent = store.get('kk-best-campaign', 0).toLocaleString('en-IN');
  const trail = $('#camp-trail'); trail.innerHTML = '';
  a.ladder.forEach((id, i) => {
    const c = ROSTER.find((x) => x.id === id);
    const st = document.createElement('div');
    st.className = 'stop ' + (i < a.i ? 'done' : i === a.i ? 'now' : 'locked');
    const cv = document.createElement('canvas'); cv.width = cv.height = 120;
    drawPortrait(cv.getContext('2d'), c.look, 56, 52, 110, { facing: -1 });
    st.appendChild(cv);
    if (i < a.i) { const t = document.createElement('div'); t.className = 'tick'; t.textContent = '✓'; st.appendChild(t); }
    const nm = document.createElement('div'); nm.textContent = i <= a.i ? c.name : i === 6 ? 'FINAL BOSS' : '???'; st.appendChild(nm);
    const lv = document.createElement('div'); lv.className = 'lvl'; lv.textContent = `STOP ${i + 1}`; st.appendChild(lv);
    trail.appendChild(st);
  });
  const c = ROSTER.find((x) => x.id === a.ladder[a.i]);
  const pc = $('#camp-portrait'), pg = pc.getContext('2d');
  pg.clearRect(0, 0, pc.width, pc.height);
  drawPortrait(pg, c.look, 104, 70, 200, { facing: -1 });
  $('#camp-stop').textContent = a.i === 6 ? 'FINAL STOP · THE BOSS' : `STOP ${a.i + 1} OF 7`;
  $('#camp-name').textContent = c.name;
  $('#camp-name').style.color = c.color;
  $('#camp-meta').textContent = `${STAGES[a.stages[a.i]].name} · CPU ${LADDER_LEVELS[a.i].toUpperCase()}`;
  $('#camp-quote').textContent = `"${pick(c.lines.intro)}"`;
  showModal('campaign', true);
}

// ---------- training ----------
function setupTraining(c) {
  const panel = $('#train-panel');
  panel.hidden = state.mode !== 'training';
  if (panel.hidden) return;
  if (touch) { $('#train-body').hidden = true; $('.train-toggle').textContent = 'MOVES ▸'; }
  const box = $('#train-dummy'); box.innerHTML = '';
  [['stand', 'STAND'], ['crouch', 'CROUCH'], ['block', 'BLOCK'], ['cpu', 'FIGHT BACK']].forEach(([v, label]) => {
    const b = document.createElement('button'); b.textContent = label; b.className = v === state.dummy ? 'on' : '';
    b.addEventListener('click', (e) => {
      e.stopPropagation(); state.dummy = v; store.set('kk-dummy', v);
      state.cpus[1]?.setMode?.(v);
      box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    });
    box.appendChild(b);
  });
  const sp = c.specials;
  const row = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
  $('#train-moves').innerHTML = `
    <h4>${c.name} · SPECIALS</h4><table>
    ${sp.fwdP ? row('↓↘→ P', sp.fwdP.name) : ''}${sp.fwdK ? row('↓↘→ K', sp.fwdK.name) : ''}${sp.downP ? row('↓↙← P', sp.downP.name) : ''}
    ${row('SUPER', c.super.name + ' (L / Space, full meter)')}</table>
    <h4>COMMAND MOVES</h4><table>
    ${row('↓ K', 'Sweep')}${row('↓ P', 'Low jab')}${row('→ P', 'Overhead')}${row('← K', 'Spin heel')}${row('I', 'Grab')}</table>
    <h4>COMBOS</h4><table>${row('P P P', 'Three-hit string')}${row('P P K', 'Knockdown kick')}${row('P K K', 'High kick finish')}${row('↓P ↓K', 'Low string')}</table>
    <h4>TECHNIQUES</h4><table>${row('→ →', 'Dash, then P or K')}${row('← ←', 'Backdash')}${row('tap →', 'Parry, just before a hit')}${row('I', 'Throw break, when grabbed')}</table>`;
}

const pick = (a) => a[(Math.random() * a.length) | 0];
function onMatchEnd(res) {
  audio.stopMusic();
  const youWon = res.winner && res.winner.side === 0;
  if ((state.mode === 'cpu' || state.mode === 'arcade') && youWon && !state.bossUnlocked) { state.bossUnlocked = true; store.set('kk-boss', true); }
  const arc = state.mode === 'arcade' ? state.arc : null;
  let campaignWon = false, gained = 0;
  if (arc && youWon) {
    const w = res.winner, combo = res.stats.maxCombo[0];
    gained = Math.round((1000 + (w.hp / w.maxHp) * 1000 + (res.stats.perfect ? 2000 : 0) + combo * 50) * (1 + arc.i * 0.25));
    arc.score += gained; arc.i++;
    if (arc.i >= arc.ladder.length) {
      campaignWon = true;
      if (arc.score > store.get('kk-best-campaign', 0)) store.set('kk-best-campaign', arc.score);
    }
  }
  $('#btn-rematch').hidden = !!arc;
  $('#btn-next').hidden = !(arc && youWon && !campaignWon);
  $('#btn-continue').hidden = !(arc && !youWon);
  const W_ = res.winner?.char.name || 'NOBODY';
  const L_ = res.loser?.char.name || 'EVERYBODY';
  const stage = STAGES.find((s) => s.id === res.stage);
  const heads = res.winner ? [
    `${W_} wins by landslide; ${L_} blames EVMs, weather and planetary positions`,
    `${L_} calls crushing defeat a "moral victory"`,
    `Shock result: ${W_} retains seat, chai stall reports record sales`,
    `${L_} demands re-fight; party spokesperson "unavailable for comment"`,
    `"Historic!" says ${W_}, for the fourth time this week`,
  ] : ['Hung verdict! Both netas claim victory, book separate resorts'];
  let head = pick(heads);
  if (res.stats.perfect) head = `${W_} wins unopposed; ${L_}'s deposit forfeited`;
  if (res.stats.timeout && res.winner) head = `Time runs out! Exit poll declares ${W_} winner on technicality`;
  if (res.stage === 'gully' && Math.random() < 0.4 && res.winner) head = `Stray cow halts traffic as ${W_} flattens ${L_} at pothole junction`;
  if (campaignWon) head = `${W_} sworn in! Takes the chair after a seven-stop campaign`;
  $('#res-head').textContent = head;
  postResult({
    winner: res.winner?.char.id ?? null, loser: res.loser?.char.id ?? null,
    mode: state.mode, level: state.mode === 'cpu' ? state.level : arc ? LADDER_LEVELS[Math.min(arc.i, 6)] : '', stage: res.stage,
    rounds: res.fighters[0].wins + res.fighters[1].wins, maxCombo: Math.max(...res.stats.maxCombo),
    perfect: res.stats.perfect, playerWon: state.mode === 'cpu' || arc ? youWon : null, headline: head,
  });
  const combo = res.winner ? res.stats.maxCombo[res.winner.side] : 0;
  const supers = res.stats.supers[0] + res.stats.supers[1];
  $('#res-body').innerHTML = `
    <p><b>${stage.name.toUpperCase()} —</b> In proceedings that observers described as "exactly what we expected, but louder", ${W_} got the better of ${L_} in a ${res.fighters[0].wins + res.fighters[1].wins}-round contest.</p>
    <p>The longest combo of the evening ran to <b>${combo} hits</b>, and ${supers ? `<b>${supers}</b> super move${supers > 1 ? 's were' : ' was'} unleashed` : 'no super moves were used, disappointing the crowd'}. A committee has been formed to study the results; it will report back in 2047.</p>
    <p>${pick(['The opposition has demanded an inquiry.', 'Exit polls, as usual, were wrong.', 'A stray cow was later seen eating a campaign poster.', 'Free chai was promised; it did not arrive.'])} ${pick(['Sources say the mic is still on.', 'Both sides thanked the voters, the media, and nobody else.', 'Prime-time debates are expected to last six hours.'])}</p>`;
  $('#res-win').textContent = campaignWon ? `CAMPAIGN WON · ${arc.score.toLocaleString('en-IN')} PTS`
    : arc ? (youWon ? `STOP CLEARED · +${gained.toLocaleString('en-IN')} PTS` : 'DEFEATED · CONTINUE COSTS 25% OF YOUR SCORE')
    : res.winner ? (state.mode === 'cpu' ? (youWon ? 'YOU WIN!' : 'YOU LOSE!') : `${res.winner.side === 0 ? 'P1' : 'P2'} WINS!`) : 'DRAW';
  $('#res-quote').textContent = res.winner ? `${res.winner.char.name}: "${pick(res.winner.char.lines.win)}"` : '';
  setTimeout(() => showModal('results', true), 400);
}

// ---------- online results (Turso via the server) ----------
// The static/offline build has no server; these calls then fail quietly.
function postResult(body) {
  try {
    fetch('/api/matches', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
  } catch {}
}

async function openRankings() {
  showModal('rankings', true);
  const sub = $('#rank-sub'), table = $('#rank-table'), news = $('#rank-news');
  sub.textContent = 'Counting votes…'; table.innerHTML = ''; news.innerHTML = '';
  try {
    const r = await fetch('/api/leaderboard', { cache: 'no-store' });
    if (!r.ok) throw new Error();
    const data = await r.json();
    sub.textContent = data.total ? `${data.total} match${data.total === 1 ? '' : 'es'} counted across all players` : 'No matches counted yet. Win one and top the table.';
    const byId = Object.fromEntries(ROSTER.map((c) => [c.id, c]));
    const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    table.innerHTML = '<tr><th>#</th><th>NETA</th><th>WINS</th><th>LOSSES</th><th>WIN %</th><th>BEST COMBO</th></tr>' +
      data.rows.map((row, i) => {
        const c = byId[row.id]; if (!c) return '';
        const played = row.wins + row.losses;
        const pct = played ? Math.round((row.wins / played) * 100) + '%' : '–';
        return `<tr><td class="pos">${i + 1}</td><td><span class="swatch" style="background:${c.color}"></span>${esc(c.name)}</td><td>${row.wins}</td><td>${row.losses}</td><td>${pct}</td><td>${row.bestCombo || '–'}</td></tr>`;
      }).join('');
    news.innerHTML = data.recent.map((n) => `<div>${esc(n.headline)}</div>`).join('');
  } catch {
    sub.textContent = 'Rankings are available on the online version of the game.';
  }
}

// ---------- loop ----------
let last = performance.now(), acc = 0;
const STEP = 1000 / 60;
function frame(now) {
  acc += Math.min(100, now - last); last = now;
  while (acc >= STEP) { tick(); acc -= STEP; }
  render();
  requestAnimationFrame(frame);
}

function tick() {
  state.t++;
  const f = state.fight;
  if (state.screen === 'fight' && f && !state.paused && !state.loading3d && f.phase !== 'over') {
    for (let i = 0; i < 2; i++) {
      const cpu = state.cpus[i];
      let v;
      if (cpu) { cpu.think(f, f.f[i], f.f[1 - i]); v = cpu.out; } else v = input.read(i);
      state.pads[i].update(v);
    }
    if (f.phase === 'intro' && state.pads[0].pressed('punch')) f.skipIntro();
    f.update();
    const sb = document.querySelector('.tb.s');
    if (sb) sb.classList.toggle('ready', f.f[0].meter >= 1000);
  }
}

// Adaptive quality: if drawing a fight frame is consistently slow on this
// device, step the character lighting down so the game stays smooth.
const perf = { ema: 0, slow: 0 };
function render() {
  g.setTransform(RS, 0, 0, RS, 0, 0);
  if (state.screen === 'fight' && state.fight) {
    const t0 = performance.now();
    if (state.scene3d) {
      // 3D world underneath, 2D HUD and effects on a transparent layer on top
      g.clearRect(0, 0, W, H);
      state.scene3d.render();
    }
    state.fight.draw(g);
    const dt = performance.now() - t0;
    perf.ema = perf.ema ? perf.ema * 0.95 + dt * 0.05 : dt;
    if (perf.ema > 13 && getQuality() > 0) {
      if (++perf.slow > 90) { setQuality(getQuality() - 1); perf.slow = 0; perf.ema = 0; }
    } else perf.slow = Math.max(0, perf.slow - 1);
    return;
  }
  // attract backdrop for menus
  backdrop.stage.draw(g, 0, 0, 0.3);
  if (state.screen === 'title') {
    const pool = ROSTER.filter((c) => !c.boss), k = Math.floor(state.t / 300);
    const a = pool[k % pool.length], b = pool[(k + 5) % pool.length];
    g.fillStyle = 'rgba(0,0,0,.3)'; g.beginPath(); g.ellipse(330, GROUND + 2, 80, 12, 0, 0, 7); g.ellipse(950, GROUND + 2, 80, 12, 0, 0, 7); g.fill();
    const ph = state.t % 300;
    const pa = ph > 150 && ph < 175 ? POSES.jab : idlePose(state.t);
    const pb = ph > 200 && ph < 225 ? POSES.kick : idlePose(state.t + 30);
    drawFighter(g, a.look, pa, 330, GROUND, 1, { scale: 1.15 });
    drawFighter(g, b.look, pb, 950, GROUND, -1, { scale: 1.15 });
  }
  if (state.screen === 'select') { g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, 0, W, H); drawPreviews(); }
}
requestAnimationFrame(frame);

// show controls hint on touch devices
if (touch) document.querySelector('.press').textContent = 'TAP TO START';

// Expose for quick debugging in the console.
// Film grain texture, generated once (desktop only: phones keep the frame rate).
(() => {
  if (touch) return;
  try {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const x = c.getContext('2d'); const img = x.createImageData(256, 256);
    for (let i = 0; i < img.data.length; i += 4) { const v = Math.random() * 255; img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255; }
    x.putImageData(img, 0, 0);
    const el = document.createElement('div'); el.className = 'grain'; el.style.backgroundImage = `url(${c.toDataURL()})`;
    document.getElementById('app').appendChild(el);
  } catch {}
})();

window.__kk = state;
window.__kkQuality = getQuality;
