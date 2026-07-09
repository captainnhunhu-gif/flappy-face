// Wraps MediaPipe FaceLandmarker into a simple per-frame signal for the game.
// Everything loads from ./vendor so it runs fully offline at the venue.
import { FaceLandmarker, FilesetResolver } from "../vendor/vision_bundle.mjs";

// If head tilt ever feels inverted (tilt up sinks the bird), flip this to -1.
export const TILT_SIGN = 1;

export class FaceTracker {
  constructor(video) {
    this.video = video;
    this.landmarker = null;
    this.lastVideoTime = -1;

    // Latest smoothed signals the game reads every frame.
    this.mouthOpen = 0;      // 0 (closed) .. 1 (wide open)
    this.pitch = 0;          // radians, raw head pitch
    this.pitchNeutral = 0;   // calibrated "looking straight" baseline
    this.faceFound = false;
    this.landmarks = null;   // normalized 468-pt mesh for drawing the outline
  }

  async init() {
    const fileset = await FilesetResolver.forVisionTasks("./vendor/wasm");
    this.landmarker = await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: "./vendor/face_landmarker.task",
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
  }

  // Snapshot the current pitch as the neutral baseline (call on countdown).
  calibrate() {
    this.pitchNeutral = this.pitch;
  }

  // Steer value the game uses: positive = tilt one way, negative = the other.
  // Auto-calibrated so it reads ~0 when the player looks straight ahead.
  get tilt() {
    return TILT_SIGN * (this.pitch - this.pitchNeutral);
  }

  // Run detection on the current video frame. Cheap to call every rAF.
  update(nowMs) {
    if (!this.landmarker || this.video.readyState < 2) return;
    if (this.video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = this.video.currentTime;

    const res = this.landmarker.detectForVideo(this.video, nowMs);

    if (!res.faceLandmarks || res.faceLandmarks.length === 0) {
      this.faceFound = false;
      // Decay mouth so a lost face doesn't leave the bird stuck flapping.
      this.mouthOpen *= 0.6;
      return;
    }
    this.faceFound = true;
    this.landmarks = res.faceLandmarks[0];

    // --- Mouth open from the jawOpen blendshape (rock-solid signal) ---
    let jaw = 0;
    const shapes = res.faceBlendshapes?.[0]?.categories;
    if (shapes) {
      const c = shapes.find((s) => s.categoryName === "jawOpen");
      if (c) jaw = c.score;
    }
    // Light smoothing so tracking jitter doesn't strobe the flap.
    this.mouthOpen += (jaw - this.mouthOpen) * 0.5;

    // --- Head pitch from the facial transformation matrix (column-major) ---
    const m = res.facialTransformationMatrixes?.[0]?.data;
    if (m) {
      // r21 = m[6], r22 = m[10]; atan2 gives rotation about the X axis (nod).
      const rawPitch = Math.atan2(m[6], m[10]);
      this.pitch += (rawPitch - this.pitch) * 0.4;
    }
  }
}
