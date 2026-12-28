const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const shell = require('../../src/utils/shell');
const AudioSystemService = require('../../src/services/audioSystemService');

const SECONDS = 4;

// Magnitude of one frequency in PCM audio (Goertzel algorithm)
function magnitude(samples, frequency, sampleRate) {
  const coeff = 2 * Math.cos((2 * Math.PI * frequency) / sampleRate);
  let q1 = 0;
  let q2 = 0;
  for (const sample of samples) {
    const q0 = coeff * q1 - q2 + sample;
    q2 = q1;
    q1 = q0;
  }
  return Math.sqrt(Math.max(0, q1 * q1 + q2 * q2 - coeff * q1 * q2)) / (samples.length / 2);
}

describe('Live encoding (real FFmpeg, synthetic capture)', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketlint-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('should mix a loud remote and a quiet local speaker into a complete mono Opus file', async () => {
    const output = path.join(dir, 'out.ogg');
    // Stand in for pw-record: 440Hz on the left, a much quieter 880Hz on the right.
    let captured;
    const fakeShell = {
      spawn: (cmd, args, options) => {
        if (cmd !== 'pw-record') return shell.spawn(cmd, args, options);
        const capture = shell.spawn('ffmpeg', [
          '-v', 'error', '-f', 'lavfi', '-i',
          `aevalsrc=0.5*sin(2*PI*440*t)|0.02*sin(2*PI*880*t):s=48000:d=${SECONDS}`,
          '-f', 's16le', '-'
        ], options);
        captured = new Promise((resolve) => capture.on('close', resolve));
        return capture;
      }
    };
    const service = new AudioSystemService(fakeShell, {});

    await service.startRecording(output, 'Tester');
    await captured;
    await service.stopRecording();

    const probe = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'stream=codec_name,channels', '-of', 'json', output
    ]));
    expect(probe.streams[0]).toMatchObject({ codec_name: 'opus', channels: 1 });

    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 's16le', '-'], { maxBuffer: 1 << 24 });
    expect(pcm.length / 2 / 48000).toBeCloseTo(SECONDS, 1);

    const middle = [];
    for (let i = 96000; i < 96000 + 4800; i++) middle.push(pcm.readInt16LE(i * 2) / 32768);
    const remote = magnitude(middle, 440, 48000);
    const local = magnitude(middle, 880, 48000);
    expect(remote).toBeGreaterThan(0.01);
    // The input levels differ by 25x. Leveling must bring the local speaker within 4x.
    expect(local).toBeGreaterThan(remote / 4);
  });
});
