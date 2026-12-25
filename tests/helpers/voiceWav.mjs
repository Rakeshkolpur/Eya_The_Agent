// Spoken test clips made on this PC with the Windows voice (SAPI), and put on a timeline: a pretend microphone for the real app
// (Chromium: --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<file>%noloop). Nothing is recorded from the room.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const RATE = 16_000;

/** The samples of a 16 kHz mono 16-bit WAV file. */
export function readWav(path) {
  const data = readFileSync(path);
  let at = 12;
  while (at + 8 <= data.length) {
    const id = data.toString('ascii', at, at + 4);
    const size = data.readUInt32LE(at + 4);
    if (id === 'data') {
      const pcm = data.subarray(at + 8, Math.min(data.length, at + 8 + size));
      const out = new Float32Array(pcm.length >> 1);
      for (let i = 0; i < out.length; i++) out[i] = pcm.readInt16LE(i * 2) / 32768;
      return out;
    }
    at += 8 + size + (size & 1);
  }
  throw new Error('no sound in ' + path);
}

export function writeWav(path, samples, rate = RATE) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + samples.length * 2, 4); out.write('WAVE', 8); out.write('fmt ', 12);
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  writeFileSync(path, out);
}

/** Each sentence spoken by the Windows voice, as samples at 16 kHz. `voice` picks another installed voice (a "video" that is not the person). */
export function speak(sentences, { voice = null, rate = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'eya-say-'));
  try {
    const jobs = sentences.map((text, i) => ({ text, file: join(dir, `${i}.wav`) }));
    const script = `Add-Type -AssemblyName System.Speech
$jobs = ConvertFrom-Json @'
${JSON.stringify(jobs)}
'@
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(${RATE}, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
${voice === null ? '' : `try { $s.SelectVoice('${voice.replaceAll("'", "''")}') } catch {}`}
$s.Rate = ${rate}
foreach ($j in $jobs) { $s.SetOutputToWaveFile($j.file, $format); $s.Speak($j.text); $s.SetOutputToNull() }
$s.Dispose()`;
    const file = join(dir, 'say.ps1');
    writeFileSync(file, '﻿' + script);
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { stdio: 'pipe' });
    return jobs.map((j) => readWav(j.file));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A timeline of `seconds` with clips at given seconds (added together where they overlap). */
export function timeline(seconds, placed) {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (const { at, clip, gain = 1 } of placed) {
    const from = Math.round(at * RATE);
    for (let i = 0; i < clip.length && from + i < out.length; i++) out[from + i] += clip[i] * gain;
  }
  return out;
}
