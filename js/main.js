import { FaceTracker } from "./facetracker.js";
import * as Board from "./leaderboard.js";

// ---------------------------------------------------------------------------
// Tuning knobs — safe to tweak live for the event. Goal: everyone scores.
// ---------------------------------------------------------------------------
const CFG = {
  gravity: 820,         // px/s^2 pulling the bird down (gentle float)
  flapThrust: 2100,     // upward accel while mouth is open
  mouthOpenAt: 0.20,    // jawOpen score that counts as "open" (easy trigger)
  tiltPower: 420,       // head tilt nudge — assist only, mouth is the real control
  tiltDeadzone: 0.09,   // ignore tiny head movements so steering isn't twitchy
  maxVel: 430,          // clamp so it never feels twitchy
  birdX: 0.26,          // bird horizontal position (fraction of width)
  birdR: 28,            // bird radius (px, base)
  hitFrac: 0.68,        // collision radius = birdR * this (forgiving)
  gapFrac: 0.56,        // pipe gap height as fraction of screen height (wide)
  pipeW: 92,            // pipe width px
  scroll0: 130,         // starting scroll speed px/s (slow)
  scrollRamp: 3.5,      // scroll speed added per point scored
  scrollMax: 220,
  spawnEvery: 2.4,      // seconds between pipes (lots of breathing room)
  attractFlapToStart: 0.40, // open this wide on attract to begin
  gameOverHold: 1.1,    // seconds before leaderboard shows
  boardHold: 8.0,       // seconds leaderboard stays up, then back to attract
};

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
const canvas = document.getElementById("stage");
const ctx = canvas.getContext("2d");
const video = document.getElementById("cam");
const bootOverlay = document.getElementById("bootOverlay");
const bootMsg = document.getElementById("bootMsg");
const nameOverlay = document.getElementById("nameOverlay");
const nameInput = document.getElementById("nameInput");

let W = 0, H = 0, DPR = 1;
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.floor(W * DPR);
  canvas.height = Math.floor(H * DPR);
}
window.addEventListener("resize", resize);
resize();

const tracker = new FaceTracker(video);

async function boot() {
  try {
    bootMsg.textContent = "Asking for camera…";
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, facingMode: "user" },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();

    bootMsg.textContent = "Loading face model…";
    await tracker.init();

    bootOverlay.classList.add("hidden");
    setState(S.ATTRACT);
    requestAnimationFrame(loop);
  } catch (err) {
    bootMsg.textContent = "Camera failed: " + err.message;
    console.error(err);
  }
}

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------
const S = {
  ATTRACT: "attract",
  NAME: "name",
  COUNTDOWN: "countdown",
  PLAY: "play",
  GAMEOVER: "gameover",
  BOARD: "board",
};
let state = S.ATTRACT;
let stateT = 0; // seconds in current state

function setState(next) {
  state = next;
  stateT = 0;

  nameOverlay.classList.toggle("hidden", next !== S.NAME);
  if (next === S.NAME) {
    nameInput.value = "";
    setTimeout(() => nameInput.focus(), 30);
  }
  if (next === S.COUNTDOWN) {
    tracker.calibrate(); // "looking straight" baseline for head tilt
    resetGame();
  }
  if (next === S.GAMEOVER) capturePhoto();
}

// ---------------------------------------------------------------------------
// Game world
// ---------------------------------------------------------------------------
let bird, pipes, score, scroll, spawnTimer, shake, confetti, lastPhoto;
let submitResult = null;
let playerName = "";

function resetGame() {
  bird = { y: H * 0.5, v: 0, wing: 0 };
  pipes = [];
  score = 0;
  scroll = CFG.scroll0;
  spawnTimer = 0.4;
  shake = 0;
  confetti = [];
  submitResult = null;
}

function spawnPipe() {
  const gap = H * CFG.gapFrac;
  const margin = 70;
  const center = margin + gap / 2 + Math.random() * (H - gap - margin * 2);
  pipes.push({ x: W + CFG.pipeW, gapY: center, gap, passed: false, hue: Math.random() * 360 });
}

function updatePlay(dt) {
  // --- bird physics ---
  bird.v += CFG.gravity * dt;
  if (tracker.mouthOpen > CFG.mouthOpenAt) {
    const power = (tracker.mouthOpen - CFG.mouthOpenAt) / (1 - CFG.mouthOpenAt);
    bird.v -= CFG.flapThrust * (0.4 + 0.6 * power) * dt;
    bird.wing = 1; // flap animation on
  } else {
    bird.wing *= 0.85;
  }
  // head tilt fine-steer (assist only). Deadzone kills twitchy micro-movements.
  const tilt = tracker.tilt;
  if (Math.abs(tilt) > CFG.tiltDeadzone) {
    bird.v += -tilt * CFG.tiltPower * dt;
  }
  bird.v = Math.max(-CFG.maxVel, Math.min(CFG.maxVel, bird.v));
  bird.y += bird.v * dt;

  // --- pipes ---
  scroll = Math.min(CFG.scrollMax, CFG.scroll0 + score * CFG.scrollRamp);
  spawnTimer -= dt;
  if (spawnTimer <= 0) { spawnPipe(); spawnTimer = CFG.spawnEvery; }
  const bx = W * CFG.birdX;
  for (const p of pipes) {
    p.x -= scroll * dt;
    if (!p.passed && p.x + CFG.pipeW < bx) {
      p.passed = true;
      score++;
      if (score > 0 && score % 5 === 0) burstConfetti();
    }
  }
  pipes = pipes.filter((p) => p.x + CFG.pipeW > -10);

  // --- collision (forgiving radius) ---
  const r = CFG.birdR * CFG.hitFrac;
  if (bird.y - r < 0 || bird.y + r > H) return gameOver();
  for (const p of pipes) {
    const inX = bx + r > p.x && bx - r < p.x + CFG.pipeW;
    if (!inX) continue;
    const topB = p.gapY - p.gap / 2;
    const botB = p.gapY + p.gap / 2;
    if (bird.y - r < topB || bird.y + r > botB) return gameOver();
  }

  updateConfetti(dt);
}

function gameOver() {
  shake = 16;
  setState(S.GAMEOVER);
}

// ---------------------------------------------------------------------------
// Confetti (new-milestone juice)
// ---------------------------------------------------------------------------
function burstConfetti() {
  for (let i = 0; i < 40; i++) {
    confetti.push({
      x: W * CFG.birdX, y: bird.y,
      vx: (Math.random() - 0.5) * 400,
      vy: (Math.random() - 1) * 400,
      hue: Math.random() * 360, life: 1,
    });
  }
}
function updateConfetti(dt) {
  for (const c of confetti) {
    c.vy += 900 * dt; c.x += c.vx * dt; c.y += c.vy * dt; c.life -= dt * 0.7;
  }
  confetti = confetti.filter((c) => c.life > 0);
}

// ---------------------------------------------------------------------------
// Webcam snapshot at game over
// ---------------------------------------------------------------------------
function capturePhoto() {
  try {
    const c = document.createElement("canvas");
    c.width = 240; c.height = 240;
    const cx = c.getContext("2d");
    // center-crop the 4:3 feed to a square, mirrored to match what they saw
    const vw = video.videoWidth, vh = video.videoHeight;
    const s = Math.min(vw, vh);
    cx.translate(c.width, 0); cx.scale(-1, 1);
    cx.drawImage(video, (vw - s) / 2, (vh - s) / 2, s, s, 0, 0, c.width, c.height);
    lastPhoto = c.toDataURL("image/jpeg", 0.7);
  } catch {
    lastPhoto = null;
  }
}

// ---------------------------------------------------------------------------
// Photo cache so leaderboard doesn't decode data URLs every frame
// ---------------------------------------------------------------------------
const imgCache = new Map();
function getImg(dataUrl) {
  if (!dataUrl) return null;
  if (imgCache.has(dataUrl)) return imgCache.get(dataUrl);
  const im = new Image();
  im.src = dataUrl;
  imgCache.set(dataUrl, im);
  return im;
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
let prev = performance.now();
function loop(now) {
  const dt = Math.min(0.033, (now - prev) / 1000);
  prev = now;
  stateT += dt;

  tracker.update(now);

  // state transitions driven by time / input
  if (state === S.ATTRACT) {
    // Zero-instruction start: open your mouth (as the screen says) to begin.
    if (tracker.faceFound && tracker.mouthOpen > CFG.attractFlapToStart) setState(S.NAME);
  } else if (state === S.COUNTDOWN) {
    if (stateT >= 3) setState(S.PLAY);
  } else if (state === S.PLAY) {
    updatePlay(dt);
  } else if (state === S.GAMEOVER) {
    if (stateT >= CFG.gameOverHold && !submitResult) {
      submitResult = Board.submit({ name: playerName, score, photo: lastPhoto });
      setState(S.BOARD);
    }
  } else if (state === S.BOARD) {
    if (stateT >= CFG.boardHold) setState(S.ATTRACT);
  }

  render();
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function render() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  if (shake > 0) {
    ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    shake *= 0.9; if (shake < 0.4) shake = 0;
  }
  drawSky();

  if (state === S.ATTRACT) drawAttract();
  else if (state === S.NAME) { drawSky(); drawCamPanel(W / 2, H * 0.68, 260); }
  else if (state === S.COUNTDOWN) drawCountdown();
  else if (state === S.PLAY) drawPlay();
  else if (state === S.GAMEOVER) drawPlay(true);
  else if (state === S.BOARD) drawBoard();
}

function drawSky() {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "#7fd7ff");
  g.addColorStop(0.6, "#bdeaff");
  g.addColorStop(1, "#d8f8e0");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // rolling hills
  ctx.fillStyle = "rgba(120,220,170,0.55)";
  const t = performance.now() / 3000;
  ctx.beginPath();
  ctx.moveTo(0, H);
  for (let x = 0; x <= W; x += 40) {
    ctx.lineTo(x, H - 90 - Math.sin(x * 0.006 + t) * 30);
  }
  ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
}

// ---- Bird drawn from canvas paths (simple sprite) ----
function drawBird(x, y, vy = 0, wing = 0) {
  const r = CFG.birdR;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.max(-0.5, Math.min(0.9, vy / 700)));
  // body
  ctx.fillStyle = "#ffd23f";
  ctx.strokeStyle = "#e8a600";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(0, 0, r, r * 0.86, 0, 0, Math.PI * 2);
  ctx.fill(); ctx.stroke();
  // belly
  ctx.fillStyle = "#fff2b0";
  ctx.beginPath();
  ctx.ellipse(2, 6, r * 0.6, r * 0.5, 0, 0, Math.PI * 2);
  ctx.fill();
  // wing (flaps with mouth)
  ctx.fillStyle = "#ffb703";
  ctx.beginPath();
  const wy = -4 + Math.sin(performance.now() / 60) * 6 * (0.3 + wing);
  ctx.ellipse(-6, wy, r * 0.55, r * 0.34, -0.5 + wing * 0.6, 0, Math.PI * 2);
  ctx.fill();
  // eye
  ctx.fillStyle = "#fff";
  ctx.beginPath(); ctx.arc(r * 0.5, -r * 0.35, r * 0.34, 0, 7); ctx.fill();
  ctx.fillStyle = "#1b2a4a";
  ctx.beginPath(); ctx.arc(r * 0.6, -r * 0.35, r * 0.16, 0, 7); ctx.fill();
  // beak — opens with the player's mouth
  const beak = 4 + tracker.mouthOpen * 16;
  ctx.fillStyle = "#ff7b00";
  ctx.beginPath();
  ctx.moveTo(r * 0.9, -2);
  ctx.lineTo(r * 1.5, -beak / 2);
  ctx.lineTo(r * 1.5, beak / 2);
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

function drawPipe(p) {
  const topH = p.gapY - p.gap / 2;
  const botY = p.gapY + p.gap / 2;
  const col = `hsl(${p.hue}, 70%, 55%)`;
  const dark = `hsl(${p.hue}, 70%, 42%)`;
  const cap = 22;
  const rr = (x, y, w, h) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.fill(); };
  ctx.fillStyle = col;
  rr(p.x, 0, CFG.pipeW, topH - cap);
  rr(p.x, botY + cap, CFG.pipeW, H - botY - cap);
  ctx.fillStyle = dark;
  rr(p.x - 8, topH - cap, CFG.pipeW + 16, cap);
  rr(p.x - 8, botY, CFG.pipeW + 16, cap);
}

function drawPlay(frozen = false) {
  for (const p of pipes) drawPipe(p);
  // confetti
  for (const c of confetti) {
    ctx.globalAlpha = Math.max(0, c.life);
    ctx.fillStyle = `hsl(${c.hue},90%,60%)`;
    ctx.fillRect(c.x, c.y, 8, 8);
  }
  ctx.globalAlpha = 1;
  drawBird(W * CFG.birdX, bird.y, bird.v, bird.wing);

  // score, huge and centered up top
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "rgba(0,0,0,0.28)";
  ctx.lineWidth = 8;
  ctx.font = "900 96px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.strokeText(score, W / 2, 118);
  ctx.fillText(score, W / 2, 118);

  // small live cam so players see themselves controlling it
  drawCamPanel(W - 150, 150, 130);

  // Keep the direction on screen for the first few seconds of a run
  if (state === S.PLAY && stateT < 5) {
    ctx.globalAlpha = Math.min(1, (5 - stateT) / 1.5);
    bigText("OPEN MOUTH = FLY UP", H - 54, Math.min(36, W * 0.04), "#fff");
    ctx.globalAlpha = 1;
  }

  if (frozen) {
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(0, 0, W, H);
    bigText("SPLAT!", H * 0.4, 92, "#fff");
    bigText("SCORE " + score, H * 0.4 + 90, 56, "#ffd23f");
  }
}

// ---- Live mirrored camera panel with face outline ----
function drawCamPanel(cx, cy, size) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return;
  const s = Math.min(vw, vh);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
  ctx.strokeStyle = tracker.faceFound ? "#3ddc84" : "#ff5470";
  ctx.lineWidth = 6; ctx.stroke();
  ctx.clip();
  ctx.translate(cx + size / 2, cy - size / 2);
  ctx.scale(-1, 1); // mirror
  ctx.drawImage(video, (vw - s) / 2, (vh - s) / 2, s, s, 0, 0, size, size);
  // lips landmarks tinted by mouth openness
  if (tracker.landmarks) {
    ctx.fillStyle = `rgba(255,${80 + tracker.mouthOpen * 120},120,0.9)`;
    for (const i of LIPS) {
      const lm = tracker.landmarks[i];
      ctx.beginPath();
      ctx.arc(lm.x * size, lm.y * size, 2.5, 0, 7);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawAttract() {
  const cx = W / 2;
  bigText("FLAPPY FACE", H * 0.15, Math.min(110, W * 0.12), "#fff");

  // Preview bird reacts to THEIR real mouth right now — teaches the control
  // before they even start. Open mouth -> bird visibly lifts.
  const lift = Math.min(1, tracker.mouthOpen / 0.5) * 80;
  const by = H * 0.35 - lift + Math.sin(performance.now() / 400) * 10;
  drawBird(cx, by, -lift * 5);

  // Clear, well-spaced directions
  bigText("OPEN MOUTH  =  FLY UP", H * 0.55, Math.min(52, W * 0.055), "#1b2a4a");
  bigText("TILT HEAD  =  STEER", H * 0.62, Math.min(38, W * 0.042), "#2b6cb0");

  // Live mouth meter so they can watch the control respond
  drawMouthMeter(cx, H * 0.68);

  // Pulsing start prompt
  const a = 0.45 + 0.55 * Math.abs(Math.sin(performance.now() / 380));
  ctx.globalAlpha = a;
  bigText("OPEN WIDE TO START!", H * 0.77, Math.min(40, W * 0.045), "#e8590c");
  ctx.globalAlpha = 1;

  drawCamPanel(cx, H * 0.90, 118);
}

// Live bar that fills as the player opens their mouth. Makes the control obvious.
function drawMouthMeter(cx, y) {
  const w = Math.min(360, W * 0.42), h = 24, x = cx - w / 2;
  ctx.fillStyle = "#1b2a4a";
  ctx.font = "800 16px system-ui";
  ctx.textAlign = "center";
  ctx.fillText("YOUR MOUTH", cx, y - 10);
  ctx.fillStyle = "rgba(255,255,255,0.65)";
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 12); ctx.fill();
  const fill = Math.min(1, tracker.mouthOpen / 0.5);
  ctx.fillStyle = fill > 0.75 ? "#3ddc84" : "#ffb703";
  ctx.beginPath(); ctx.roundRect(x, y, Math.max(h, w * fill), h, 12); ctx.fill();
}

function drawCountdown() {
  drawPlay(); // show the field behind
  const n = 3 - Math.floor(stateT);
  const frac = 1 - (stateT % 1);
  ctx.save();
  ctx.globalAlpha = frac;
  bigText(n > 0 ? n : "GO!", H * 0.42, 200, "#fff");
  ctx.restore();
}

function drawBoard() {
  bigText("HIGH SCORES", H * 0.11, Math.min(84, W * 0.09), "#fff");
  const list = submitResult ? submitResult.list : Board.load();
  const myRank = submitResult ? submitResult.rank : -1;

  const rowH = Math.min(84, (H * 0.72) / Math.max(list.length, 6));
  const startY = H * 0.2;
  const boardW = Math.min(760, W * 0.8);
  const x0 = (W - boardW) / 2;

  list.forEach((e, i) => {
    const y = startY + i * (rowH + 8);
    const mine = i + 1 === myRank;
    // row card
    ctx.fillStyle = mine ? "rgba(255,210,63,0.95)" : "rgba(255,255,255,0.9)";
    ctx.beginPath(); ctx.roundRect(x0, y, boardW, rowH, 16); ctx.fill();
    if (mine) {
      ctx.strokeStyle = "#ff7b00"; ctx.lineWidth = 5; ctx.stroke();
    }
    // rank
    ctx.fillStyle = "#1b2a4a";
    ctx.font = `900 ${rowH * 0.5}px system-ui`;
    ctx.textAlign = "left";
    ctx.fillText("#" + (i + 1), x0 + 18, y + rowH * 0.66);
    // photo
    const im = getImg(e.photo);
    const ph = rowH - 14;
    if (im && im.complete && im.naturalWidth) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x0 + 110 + ph / 2, y + rowH / 2, ph / 2, 0, 7);
      ctx.clip();
      ctx.drawImage(im, x0 + 110, y + 7, ph, ph);
      ctx.restore();
    }
    // name
    ctx.fillStyle = "#1b2a4a";
    ctx.font = `800 ${rowH * 0.42}px system-ui`;
    ctx.fillText((e.name || "PLAYER").toUpperCase(), x0 + 130 + ph, y + rowH * 0.62);
    // score
    ctx.textAlign = "right";
    ctx.font = `900 ${rowH * 0.55}px system-ui`;
    ctx.fillStyle = "#ff7b00";
    ctx.fillText(e.score, x0 + boardW - 22, y + rowH * 0.66);
    ctx.textAlign = "left";
  });

  if (list.length === 0) {
    bigText("be the first!", H * 0.5, 40, "#fff");
  }
}

function bigText(txt, y, size, fill) {
  ctx.fillStyle = fill;
  ctx.strokeStyle = "rgba(0,0,0,0.22)";
  ctx.lineWidth = size * 0.08;
  ctx.font = `900 ${size}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  ctx.strokeText(txt, W / 2, y);
  ctx.fillText(txt, W / 2, y);
}

// MediaPipe lip landmark indices (outer + inner) for the little mouth overlay.
const LIPS = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 78, 95, 88,
  178, 87, 14, 317, 402, 318, 324, 308, 13, 82, 312, 311, 310, 415, 308];

// ---------------------------------------------------------------------------
// Name input + hotkeys
// ---------------------------------------------------------------------------
nameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && state === S.NAME) {
    playerName = (nameInput.value.trim() || "PLAYER").toUpperCase();
    setState(S.COUNTDOWN);
  }
});
window.addEventListener("keydown", (e) => {
  if (e.key === "r" && (state === S.BOARD || state === S.ATTRACT)) {
    Board.clear();
    imgCache.clear();
  }
  // Fullscreen toggle for the kiosk
  if (e.key === "f") {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen();
    else document.exitFullscreen();
  }
});

boot();
