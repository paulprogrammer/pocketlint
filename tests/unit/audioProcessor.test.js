const AudioProcessor = require('../../src/services/audioProcessor');

describe('AudioProcessor', () => {
  let mockShell;
  let mockFs;
  let processor;

  beforeEach(() => {
    mockShell = {
      execWithCallback: jest.fn(),
      execFileWithCallback: jest.fn()
    };
    mockFs = {
      existsSync: jest.fn(),
      unlinkSync: jest.fn()
    };
    processor = new AudioProcessor(mockShell, mockFs);
  });

  describe('analyzeLoudness', () => {
    it('should run ffmpeg with pan filter for mixed channels and parse output JSON', async () => {
      const mockStderr = `
Some ffmpeg startup messages
[Parsed_loudnorm_2 @ 0x7f270000d9c0]
{
        "input_i" : "-15.2",
        "input_tp" : "-1.1",
        "input_lra" : "10.0",
        "input_thresh" : "-25.0",
        "normalization_type" : "dynamic",
        "target_offset" : "0.5"
}
Output message
`;
      mockShell.execWithCallback.mockImplementation((cmd, cb) => {
        cb(null, '', mockStderr);
      });

      const res = await processor.analyzeLoudness('temp.wav');
      expect(mockShell.execWithCallback).toHaveBeenCalledTimes(1);
      expect(mockShell.execWithCallback.mock.calls[0][0]).toContain('pan=mono|c0=0.5*c0+0.5*c1');
      expect(res).toEqual({
        input_i: '-15.2',
        input_tp: '-1.1',
        input_lra: '10.0',
        input_thresh: '-25.0',
        normalization_type: 'dynamic',
        target_offset: '0.5'
      });
    });

    it('should support analyzing left and right channels specifically', async () => {
      mockShell.execWithCallback.mockImplementation((cmd, cb) => {
        cb(null, '', '{}');
      });

      await processor.analyzeLoudness('temp.wav', 'left');
      expect(mockShell.execWithCallback.mock.calls[0][0]).toContain('pan=mono|c0=c0');

      await processor.analyzeLoudness('temp.wav', 'right');
      expect(mockShell.execWithCallback.mock.calls[1][0]).toContain('pan=mono|c0=c1');
    });

    it('should return default stats if parsing fails', async () => {
      mockShell.execWithCallback.mockImplementation((cmd, cb) => {
        cb(new Error('command failed'), '', 'invalid output');
      });

      const res = await processor.analyzeLoudness('temp.wav');
      expect(res).toEqual({
        input_i: '-24.0',
        input_tp: '-2.0',
        input_lra: '5.0',
        input_thresh: '-35.0',
        target_offset: '0.0'
      });
    });
  });

  describe('normalizeAndTagRecording', () => {
    it('should render a stereo Ogg/Opus file with per-channel normalization and delete temporary wav', async () => {
      let loudnessCount = 0;
      mockShell.execWithCallback.mockImplementation((cmd, cb) => {
        loudnessCount++;
        // 1st call = left/remote channel, 2nd call = right/local channel
        const stats = loudnessCount === 1
          ? '{ "input_i": "-12.0", "input_tp": "-1.0", "input_lra": "8.0", "input_thresh": "-22.0", "target_offset": "2.0" }'
          : '{ "input_i": "-14.0", "input_tp": "-1.5", "input_lra": "9.0", "input_thresh": "-24.0", "target_offset": "1.0" }';
        cb(null, '', stats);
      });

      mockShell.execFileWithCallback.mockImplementation((file, args, cb) => {
        cb(null, 'stdout', 'stderr');
      });

      mockFs.existsSync.mockReturnValue(true);

      await processor.normalizeAndTagRecording('temp.wav', 'final.ogg', 'Paul Williams');

      // Only two analysis passes now: one per channel (no mixed pass).
      expect(mockShell.execWithCallback).toHaveBeenCalledTimes(2);
      expect(mockShell.execFileWithCallback).toHaveBeenCalledTimes(1);

      const [file, args] = mockShell.execFileWithCallback.mock.calls[0];
      expect(file).toBe('ffmpeg');
      expect(args).toContain('temp.wav');
      expect(args).toContain('final.ogg');
      expect(args).toContain('title=Paul Williams');
      // Encodes with Opus in an Ogg container, not MP3.
      expect(args).toContain('libopus');
      expect(args).not.toContain('libmp3lame');

      const filterComplexIdx = args.indexOf('-filter_complex');
      expect(filterComplexIdx).not.toBe(-1);
      const filterComplex = args[filterComplexIdx + 1];
      // Channels are kept separate (no downmix) and recombined to stereo.
      expect(filterComplex).not.toContain('pan=mono|c0=0.5*c0+0.5*c1');
      expect(filterComplex).toContain('pan=mono|c0=c0');
      expect(filterComplex).toContain('pan=mono|c0=c1');
      expect(filterComplex).toContain('join=inputs=2:channel_layout=stereo');
      expect(filterComplex).toContain('afftdn');
      // Each channel normalized independently with its own measured stats.
      expect(filterComplex).toContain('measured_I=-12.0:measured_TP=-1.0:measured_LRA=8.0:measured_thresh=-22.0:offset=2.0');
      expect(filterComplex).toContain('measured_I=-14.0:measured_TP=-1.5:measured_LRA=9.0:measured_thresh=-24.0:offset=1.0');

      expect(mockFs.existsSync).toHaveBeenCalledWith('final.ogg');
      expect(mockFs.existsSync).toHaveBeenCalledWith('temp.wav');
      expect(mockFs.unlinkSync).toHaveBeenCalledWith('temp.wav');
    });

    it('should skip loudness normalization only for the silent channel', async () => {
      let loudnessCount = 0;
      mockShell.execWithCallback.mockImplementation((cmd, cb) => {
        loudnessCount++;
        // Left/remote is silent (-50.0 LUFS), Right/local is active (-14.0 LUFS)
        const stats = loudnessCount === 1
          ? '{ "input_i": "-50.0", "input_tp": "-8.0", "input_lra": "1.0", "input_thresh": "-60.0", "target_offset": "0.0" }'
          : '{ "input_i": "-14.0", "input_tp": "-1.5", "input_lra": "9.0", "input_thresh": "-24.0", "target_offset": "1.0" }';
        cb(null, '', stats);
      });

      mockShell.execFileWithCallback.mockImplementation((file, args, cb) => {
        cb(null, 'stdout', 'stderr');
      });

      mockFs.existsSync.mockReturnValue(true);

      await processor.normalizeAndTagRecording('temp.wav', 'final.ogg', 'Paul Williams');

      expect(mockShell.execWithCallback).toHaveBeenCalledTimes(2);
      expect(mockShell.execFileWithCallback).toHaveBeenCalledTimes(1);

      const [file, args] = mockShell.execFileWithCallback.mock.calls[0];
      expect(file).toBe('ffmpeg');
      expect(args).toContain('final.ogg');
      expect(args).toContain('libopus');

      const filterComplexIdx = args.indexOf('-filter_complex');
      expect(filterComplexIdx).not.toBe(-1);
      const filterComplex = args[filterComplexIdx + 1];
      expect(filterComplex).toContain('afftdn');
      expect(filterComplex).toContain('join=inputs=2:channel_layout=stereo');
      // The active (right) channel is still loudness-normalized...
      expect(filterComplex).toContain('measured_I=-14.0:measured_TP=-1.5:measured_LRA=9.0:measured_thresh=-24.0:offset=1.0');
      // ...but the silent (left) channel is not.
      expect(filterComplex).not.toContain('measured_I=-50.0');
    });

    it('should treat a fully silent (-inf LUFS) channel as silent and never feed -inf/inf into loudnorm', async () => {
      let loudnessCount = 0;
      mockShell.execWithCallback.mockImplementation((cmd, cb) => {
        loudnessCount++;
        // Left/remote is digital silence: ffmpeg reports -inf/inf, which parseFloat -> NaN.
        // Right/local is active.
        const stats = loudnessCount === 1
          ? '{ "input_i": "-inf", "input_tp": "-inf", "input_lra": "0.00", "input_thresh": "-70.00", "target_offset": "inf" }'
          : '{ "input_i": "-26.93", "input_tp": "-6.56", "input_lra": "13.60", "input_thresh": "-39.14", "target_offset": "2.27" }';
        cb(null, '', stats);
      });

      mockShell.execFileWithCallback.mockImplementation((file, args, cb) => {
        cb(null, 'stdout', 'stderr');
      });

      mockFs.existsSync.mockReturnValue(true);

      await processor.normalizeAndTagRecording('temp.wav', 'final.ogg', 'Paul Williams');

      const [, args] = mockShell.execFileWithCallback.mock.calls[0];
      const filterComplex = args[args.indexOf('-filter_complex') + 1];
      // The silent channel must NOT push non-finite measurements into loudnorm.
      expect(filterComplex).not.toContain('measured_I=-inf');
      expect(filterComplex).not.toContain('measured_TP=-inf');
      expect(filterComplex).not.toContain('offset=inf');
      // The active channel is still normalized with its finite stats.
      expect(filterComplex).toContain('measured_I=-26.93:measured_TP=-6.56:measured_LRA=13.60:measured_thresh=-39.14:offset=2.27');
    });
  });
});
