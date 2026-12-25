#!/usr/bin/env node
/**
 * Synthesizes a 100% royalty-free, studio-warm ambient lo-fi SaaS soundtrack
 * (Fmaj9 -> G6 -> Em7 -> Am9 at 108 BPM) with Fender-style electric piano,
 * warm sub-bass, stereo ping-pong plucks, and soft muted percussion.
 *
 * Usage: node generate-music.mjs <durationSec> <outWavPath>
 */
import fs from "node:fs";

const durationSec = Number(process.argv[2] || 56);
const outPath = process.argv[3] || "soundtrack.wav";

const SAMPLE_RATE = 44100;
const totalSamples = Math.ceil(durationSec * SAMPLE_RATE);
const left = new Float32Array(totalSamples);
const right = new Float32Array(totalSamples);

const BPM = 108;
const BEAT_SEC = 60 / BPM;
const BAR_SEC = BEAT_SEC * 4;

// MIDI note number to frequency (Hz)
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);

// Uplifting modern product demo progression: Fmaj9 -> G6 -> Em7 -> Am9
const PROGRESSION = [
  { bass: 41, chord: [53, 57, 60, 64, 67], arp: [64, 67, 72, 69, 67, 64, 69, 72] }, // Fmaj9
  { bass: 43, chord: [55, 59, 62, 64, 69], arp: [62, 67, 71, 69, 67, 64, 69, 71] }, // G6
  { bass: 40, chord: [52, 55, 59, 62, 67], arp: [62, 64, 67, 71, 67, 64, 62, 67] }, // Em7
  { bass: 45, chord: [52, 57, 60, 64, 67], arp: [64, 67, 72, 71, 69, 67, 64, 69] }, // Am9
];

function addRhodesNote(startSec, durSec, midi, gain, pan = 0) {
  const startIdx = Math.floor(startSec * SAMPLE_RATE);
  const len = Math.floor(durSec * SAMPLE_RATE);
  const f = mtof(midi);
  const wL = 2 * Math.PI * (f - 0.18);
  const wR = 2 * Math.PI * (f + 0.18);
  const gL = gain * Math.cos(((pan + 1) * Math.PI) / 4);
  const gR = gain * Math.sin(((pan + 1) * Math.PI) / 4);

  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx < 0 || idx >= totalSamples) continue;
    const t = i / SAMPLE_RATE;
    const attack = t < 0.018 ? t / 0.018 : 1;
    const release = t > durSec - 0.12 ? Math.max(0, (durSec - t) / 0.12) : 1;
    const env = attack * release * Math.exp(-t * 0.72);
    const tine = Math.exp(-t * 16) * 0.14;
    const sigL =
      (Math.sin(wL * t) + 0.18 * Math.sin(2 * wL * t) + tine * Math.sin(4 * wL * t)) * env;
    const sigR =
      (Math.sin(wR * t) + 0.18 * Math.sin(2 * wR * t) + tine * Math.sin(4 * wR * t)) * env;
    left[idx] += sigL * gL;
    right[idx] += sigR * gR;
  }
}

function addSubBass(startSec, durSec, midi, gain) {
  const startIdx = Math.floor(startSec * SAMPLE_RATE);
  const len = Math.floor(durSec * SAMPLE_RATE);
  const f = mtof(midi);
  const w = 2 * Math.PI * f;
  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx < 0 || idx >= totalSamples) continue;
    const t = i / SAMPLE_RATE;
    const attack = t < 0.03 ? t / 0.03 : 1;
    const release = t > durSec - 0.1 ? Math.max(0, (durSec - t) / 0.1) : 1;
    const env = attack * release * Math.exp(-t * 0.45);
    const sig = (Math.sin(w * t) + 0.12 * Math.sin(2 * w * t)) * env * gain;
    left[idx] += sig;
    right[idx] += sig;
  }
}

function addPluck(startSec, midi, gain, pan = 0) {
  const startIdx = Math.floor(startSec * SAMPLE_RATE);
  const len = Math.floor(0.55 * SAMPLE_RATE);
  const f = mtof(midi);
  const w = 2 * Math.PI * f;
  const gL = gain * Math.cos(((pan + 1) * Math.PI) / 4);
  const gR = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx < 0 || idx >= totalSamples) continue;
    const t = i / SAMPLE_RATE;
    const attack = t < 0.006 ? t / 0.006 : 1;
    const env = attack * Math.exp(-t * 6.5);
    const sig = (Math.sin(w * t) + 0.16 * Math.sin(2 * w * t) * Math.exp(-t * 14)) * env;
    left[idx] += sig * gL;
    right[idx] += sig * gR;
  }
}

function addSoftKick(startSec, gain) {
  const startIdx = Math.floor(startSec * SAMPLE_RATE);
  const len = Math.floor(0.18 * SAMPLE_RATE);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx < 0 || idx >= totalSamples) continue;
    const t = i / SAMPLE_RATE;
    const freq = 46 + 72 * Math.exp(-t * 36);
    phase += (2 * Math.PI * freq) / SAMPLE_RATE;
    const env = Math.min(1, t / 0.004) * Math.exp(-t * 18);
    const sig = Math.sin(phase) * env * gain;
    left[idx] += sig;
    right[idx] += sig;
  }
}

// Deterministic PRNG for clean repeatable soft percussion
let rngState = 133742;
const rand = () => {
  rngState = (rngState * 1664525 + 1013904223) >>> 0;
  return (rngState / 0xffffffff) * 2 - 1;
};

function addSoftSnap(startSec, gain, pan = 0.08) {
  const startIdx = Math.floor(startSec * SAMPLE_RATE);
  const len = Math.floor(0.065 * SAMPLE_RATE);
  const gL = gain * Math.cos(((pan + 1) * Math.PI) / 4);
  const gR = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  let lp = 0;
  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx < 0 || idx >= totalSamples) continue;
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t * 55);
    lp = lp * 0.65 + rand() * 0.35;
    const wood = Math.sin(2 * Math.PI * 390 * t) * Math.exp(-t * 70) * 0.45;
    const sig = (lp * 0.55 + wood) * env;
    left[idx] += sig * gL;
    right[idx] += sig * gR;
  }
}

function addSoftHat(startSec, gain, pan = -0.15) {
  const startIdx = Math.floor(startSec * SAMPLE_RATE);
  const len = Math.floor(0.032 * SAMPLE_RATE);
  const gL = gain * Math.cos(((pan + 1) * Math.PI) / 4);
  const gR = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  let prev = 0;
  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx < 0 || idx >= totalSamples) continue;
    const t = i / SAMPLE_RATE;
    const white = rand();
    const hp = white - prev * 0.88;
    prev = white;
    const env = Math.exp(-t * 95);
    const sig = hp * env;
    left[idx] += sig * gL;
    right[idx] += sig * gR;
  }
}

const totalBars = Math.ceil(durationSec / BAR_SEC);

for (let bar = 0; bar < totalBars; bar++) {
  const barStart = bar * BAR_SEC;
  const spec = PROGRESSION[bar % PROGRESSION.length];
  const grooveIn = bar >= 1; // Gentle intro bar of pure Rhodes, then beat enters on bar 2!

  // Warm Rhodes sustained chord (slightly strummed for human feel)
  spec.chord.forEach((midi, idx) => {
    const strum = idx * 0.016;
    const pan = -0.25 + (idx / (spec.chord.length - 1)) * 0.5;
    addRhodesNote(barStart + strum, BAR_SEC * 0.96, midi, 0.085, pan);
  });

  // Gentle re-voicing push on beat 3.5 for forward motion
  if (grooveIn) {
    spec.chord.slice(1, 4).forEach((midi, idx) => {
      addRhodesNote(
        barStart + BEAT_SEC * 2.5 + idx * 0.012,
        BEAT_SEC * 1.4,
        midi,
        0.042,
        0.12 - idx * 0.12,
      );
    });
  }

  // Smooth sub-bass on beat 1 and beat 3
  addSubBass(barStart, BEAT_SEC * 2.1, spec.bass, 0.14);
  addSubBass(barStart + BEAT_SEC * 2.5, BEAT_SEC * 1.4, spec.bass, 0.1);

  // Delicate melodic marimba/Rhodes pluck pattern
  if (grooveIn) {
    const pattern = [0, 1.5, 2, 3, 3.5];
    pattern.forEach((beatPos, i) => {
      const midi = spec.arp[(i + bar) % spec.arp.length];
      const pan = i % 2 === 0 ? -0.35 : 0.35;
      addPluck(barStart + beatPos * BEAT_SEC, midi, 0.045, pan);
    });

    // Subtle lo-fi pulse percussion
    addSoftKick(barStart + BEAT_SEC * 0, 0.15);
    addSoftKick(barStart + BEAT_SEC * 2, 0.12);
    addSoftKick(barStart + BEAT_SEC * 2.5, 0.08);
    addSoftSnap(barStart + BEAT_SEC * 1, 0.048, 0.12);
    addSoftSnap(barStart + BEAT_SEC * 3, 0.052, -0.1);

    for (let eighth = 0; eighth < 8; eighth++) {
      const accent = eighth % 2 === 0 ? 0.018 : 0.011;
      addSoftHat(barStart + eighth * (BEAT_SEC / 2), accent, eighth % 2 === 0 ? -0.2 : 0.2);
    }
  }
}

// Stereo ping-pong warm delay (3/8 beat L, 3/4 beat R) for lush studio depth
const delayL = Math.floor(BEAT_SEC * 0.75 * SAMPLE_RATE);
const delayR = Math.floor(BEAT_SEC * 1.125 * SAMPLE_RATE);
for (let i = Math.max(delayL, delayR); i < totalSamples; i++) {
  left[i] += right[i - delayL] * 0.19;
  right[i] += left[i - delayR] * 0.16;
}

// Gentle 1-pole warmth low-pass (~5.2kHz) + fade-in (1.2s) & fade-out (2.8s) + soft clip
const alpha = 0.42;
let prevL = 0;
let prevR = 0;
const fadeInSamples = Math.floor(1.2 * SAMPLE_RATE);
const fadeOutSamples = Math.floor(2.8 * SAMPLE_RATE);

for (let i = 0; i < totalSamples; i++) {
  prevL = prevL + alpha * (left[i] - prevL);
  prevR = prevR + alpha * (right[i] - prevR);

  let env = 1;
  if (i < fadeInSamples) {
    env = i / fadeInSamples;
  } else if (i > totalSamples - fadeOutSamples) {
    env = Math.max(0, (totalSamples - i) / fadeOutSamples);
  }

  left[i] = Math.tanh(prevL * env * 1.25) * 0.82;
  right[i] = Math.tanh(prevR * env * 1.25) * 0.82;
}

// Write 16-bit PCM Stereo WAV
const dataBytes = totalSamples * 4;
const buf = Buffer.alloc(44 + dataBytes);
buf.write("RIFF", 0);
buf.writeUInt32LE(36 + dataBytes, 4);
buf.write("WAVE", 8);
buf.write("fmt ", 12);
buf.writeUInt32LE(16, 16); // PCM chunk size
buf.writeUInt16LE(1, 20); // PCM format
buf.writeUInt16LE(2, 22); // Stereo
buf.writeUInt32LE(SAMPLE_RATE, 24);
buf.writeUInt32LE(SAMPLE_RATE * 4, 28); // byte rate
buf.writeUInt16LE(4, 32); // block align
buf.writeUInt16LE(16, 34); // bits per sample
buf.write("data", 36);
buf.writeUInt32LE(dataBytes, 40);

let offset = 44;
for (let i = 0; i < totalSamples; i++) {
  const sL = Math.max(-1, Math.min(1, left[i]));
  const sR = Math.max(-1, Math.min(1, right[i]));
  buf.writeInt16LE(Math.round(sL * 32767), offset);
  buf.writeInt16LE(Math.round(sR * 32767), offset + 2);
  offset += 4;
}

fs.writeFileSync(outPath, buf);
console.log(
  `Generated ${durationSec.toFixed(1)}s stereo soundtrack -> ${outPath} (${(buf.length / 1024 / 1024).toFixed(2)} MB)`,
);
