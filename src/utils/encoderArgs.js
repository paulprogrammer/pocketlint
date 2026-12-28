const SAMPLE_RATE = 48000;
const CHANNELS = 2;

// pw-record writes headerless PCM to stdout in exactly the format FFmpeg is told to expect.
function buildRecorderArgs() {
  return [
    '--target=PocketRecordMix',
    '--properties=stream.capture.sink=true',
    '--raw',
    '--format=s16',
    `--rate=${SAMPLE_RATE}`,
    `--channels=${CHANNELS}`,
    '-'
  ];
}

// Left is system audio, right is the microphone. Each side is leveled before the
// mono mix so a quiet microphone is not buried under the remote speakers.
function buildEncoderArgs(outputPath, title) {
  const level = 'afftdn,loudnorm=I=-16:TP=-1.5:LRA=11';
  const filter =
    `[0:a]pan=mono|c0=c0,${level}[remote];` +
    `[0:a]pan=mono|c0=c1,${level}[local];` +
    '[remote][local]amix=inputs=2:normalize=0,alimiter=limit=0.84:level=0[out]';

  return [
    '-hide_banner', '-nostats', '-loglevel', 'error', '-y',
    '-f', 's16le', '-ar', String(SAMPLE_RATE), '-ac', String(CHANNELS), '-i', 'pipe:0',
    '-filter_complex', filter,
    '-map', '[out]',
    '-metadata', `title=${title || 'Local Speaker'}`,
    '-ar', String(SAMPLE_RATE), '-ac', '1',
    '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip',
    // Write each Ogg page as it is produced, so a crash costs seconds of audio.
    '-flush_packets', '1',
    '-f', 'ogg', outputPath
  ];
}

module.exports = { buildRecorderArgs, buildEncoderArgs };
