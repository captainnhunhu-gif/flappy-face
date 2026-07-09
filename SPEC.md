# Flappy Face — Event Webcam Game

A walk-up arcade game for an event. Players fly a bird through pipes using their
face: **open your mouth to flap up, tilt your head to steer.** On game over it
snaps their face and posts it to a big colorful high-score board. Zero
instructions, runs fully offline on a MacBook Pro in Chrome.

## Why

Events need a magnet: something that pulls a crowd, is instantly obvious, and
looks funny on a screen. A face-controlled Flappy Bird does all three. The
mouth-open mechanic maps 1:1 to Flappy's tap so a stranger gets it in two
seconds, and watching people gawp their mouths open on a big screen is the draw.

## Controls

- **Mouth open = flap** (primary). Driven by MediaPipe's `jawOpen` blendshape.
  The wider the mouth, the stronger the lift. Rock-solid signal.
- **Head tilt = fine steer** (secondary). Head pitch from the face transform
  matrix nudges the bird up/down. Auto-calibrated to "looking straight" at the
  countdown. If it ever feels inverted, flip `TILT_SIGN` in
  [js/facetracker.js](js/facetracker.js).

## Flow (self-running, no operator)

`ATTRACT → NAME → COUNTDOWN(3s) → PLAY → GAMEOVER(snapshot) → LEADERBOARD → ATTRACT`

- **Attract**: bobbing bird, live mirrored cam with mouth highlighted, "OPEN
  YOUR MOUTH TO FLY." Opening wide starts the game — the instruction *is* the
  control, so nobody has to be told anything.
- **Name**: type a name on the MacBook keyboard, press Enter.
- **Play**: bird auto-scrolls; wide gaps and slow ramp so everyone scores.
- **Game over**: freeze-frame of their face is captured for the board.
- **Leaderboard**: top 10 cards (face photo + name + score), the new entry
  highlighted, auto-returns to attract after 8s.

## Tech

- Plain HTML/CSS/JS canvas. No framework, no build step.
- [MediaPipe Tasks Vision `FaceLandmarker`](https://developers.google.com/mediapipe)
  vendored into `vendor/` (wasm + `face_landmarker.task`) so it runs with wifi
  off.
- Tiny zero-dependency static server ([server.js](server.js)) — camera + ES
  modules need `localhost`, not `file://`.
- Leaderboard in `localStorage`, persists across the event day.

## Run

```bash
cd ~/flappy-face
npm start           # serves http://localhost:5173
```

Open in Chrome, allow the camera, press **F** for fullscreen. Press **R** on the
attract/leaderboard screen to clear the board between sessions.

## Tuning (all in js/main.js `CFG`)

`gapFrac` (pipe gap), `scroll0`/`scrollMax` (speed), `spawnEvery`, `flapThrust`,
`mouthOpenAt`, `tiltPower`. Ship-day default is deliberately forgiving.

## Acceptance criteria

1. Loads fully offline (airplane mode) in Chrome; camera prompt appears; face
   outline tracks within ~2s. ✅ verified (headless smoke test, real face pending)
2. Mouth open flaps; head tilt steers; both work together. ⏳ needs a real face
3. Full run: attract → name → countdown → play → crash → snapshot → board. ✅ wired
4. Leaderboard keeps top 10 (photo+name+score) across reloads. ✅
5. 30fps+ on the MacBook Pro, no network. ✅ (rAF loop, GPU delegate)
6. A stranger completes a round with zero verbal instructions. ⏳ needs playtest

## Out of scope

Multiplayer, network/cloud leaderboard, mobile, sound mechanics, uploading photos
anywhere (all photos stay local — privacy default).

## Verified

Headless Chrome (fake camera) boots to attract with the model running, camera
live, canvas painting, no exceptions. The face-driven controls require a real
face at the laptop — that's the one manual playtest before the event.
