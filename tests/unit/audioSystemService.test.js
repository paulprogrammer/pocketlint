const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const AudioSystemService = require('../../src/services/audioSystemService');

describe('AudioSystemService', () => {
  let mockShell;
  let mockParser;
  let service;

  beforeEach(() => {
    mockShell = {
      exec: jest.fn(),
      spawn: jest.fn()
    };
    mockParser = {
      parseModules: jest.fn(),
      parseSinks: jest.fn(),
      parseSources: jest.fn(),
      parseIdsToUnload: jest.fn()
    };
    service = new AudioSystemService(mockShell, mockParser);
  });

  describe('findLoadedModules', () => {
    it('should exec pactl list modules short and return parsed results', async () => {
      mockShell.exec.mockResolvedValue({ stdout: 'module_stdout' });
      mockParser.parseModules.mockReturnValue({ isSplitEnabled: true });

      const res = await service.findLoadedModules();
      expect(mockShell.exec).toHaveBeenCalledWith('pactl list modules short');
      expect(mockParser.parseModules).toHaveBeenCalledWith('module_stdout');
      expect(res).toEqual({ isSplitEnabled: true });
    });

    it('should fallback to isSplitEnabled: false on shell error', async () => {
      mockShell.exec.mockRejectedValue(new Error('pactl command failed'));

      const res = await service.findLoadedModules();
      expect(res).toEqual({ isSplitEnabled: false });
    });
  });

  describe('listSinks', () => {
    it('should exec pactl list sinks and return parsed sinks', async () => {
      mockShell.exec.mockResolvedValue({ stdout: 'sinks_stdout' });
      mockParser.parseSinks.mockReturnValue([{ name: 'sink1' }]);

      const res = await service.listSinks();
      expect(mockShell.exec).toHaveBeenCalledWith('pactl list sinks');
      expect(mockParser.parseSinks).toHaveBeenCalledWith('sinks_stdout');
      expect(res).toEqual([{ name: 'sink1' }]);
    });
  });

  describe('teardownLoopback', () => {
    it('should unload modules returned by parseIdsToUnload in reverse order', async () => {
      mockShell.exec.mockResolvedValue({ stdout: 'modules_stdout' });
      mockParser.parseIdsToUnload.mockReturnValue(['10', '11']);

      await service.teardownLoopback();

      expect(mockShell.exec).toHaveBeenCalledWith('pactl list modules short');
      expect(mockParser.parseIdsToUnload).toHaveBeenCalledWith('modules_stdout');
      expect(mockShell.exec).toHaveBeenNthCalledWith(2, 'pactl unload-module 11');
      expect(mockShell.exec).toHaveBeenNthCalledWith(3, 'pactl unload-module 10');
    });
  });

  describe('setupLoopback', () => {
    it('should setup the null sinks and loopback routes sequentially', async () => {
      mockShell.exec.mockResolvedValue({ stdout: '' });
      mockParser.parseIdsToUnload.mockReturnValue([]);

      await service.setupLoopback('my-sink', 'my-source');

      // Verify teardown is called first
      expect(mockShell.exec).toHaveBeenNthCalledWith(1, 'pactl list modules short');
      // Verify null sinks/loopbacks are created
      expect(mockShell.exec).toHaveBeenNthCalledWith(2, 'pactl load-module module-null-sink sink_name=PocketLoopback sink_properties=device.description="PocketLoopback"');
      expect(mockShell.exec).toHaveBeenNthCalledWith(3, 'pactl load-module module-loopback source=PocketLoopback.monitor sink="my-sink" latency_msec=20 adjust_time=0');
      expect(mockShell.exec).toHaveBeenNthCalledWith(4, 'pactl load-module module-null-sink sink_name=PocketRecordMix sink_properties=device.description="PocketRecordMix"');
      expect(mockShell.exec).toHaveBeenNthCalledWith(5, 'pactl load-module module-loopback source=PocketLoopback.monitor sink=PocketRecordMix latency_msec=20 adjust_time=0 channel_map=left');
      expect(mockShell.exec).toHaveBeenNthCalledWith(6, 'pactl load-module module-loopback source="my-source" sink=PocketRecordMix latency_msec=20 adjust_time=0 channel_map=right');
    });
  });

  describe('recording operations', () => {
    let recorder;
    let encoder;

    beforeEach(() => {
      recorder = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: jest.fn() });
      encoder = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stderr: new PassThrough() });
      encoder.stdin.bytesWritten = 4096;
      mockShell.spawn.mockImplementation((cmd) => (cmd === 'ffmpeg' ? encoder : recorder));
      jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('should pipe pw-record into a mono Opus encoder', async () => {
      await service.startRecording('out.ogg', 'Paul');

      const [, recorderArgs] = mockShell.spawn.mock.calls.find(([cmd]) => cmd === 'pw-record');
      expect(recorderArgs).toEqual(expect.arrayContaining(['--target=PocketRecordMix', '--raw', '-']));

      const [, encoderArgs] = mockShell.spawn.mock.calls.find(([cmd]) => cmd === 'ffmpeg');
      expect(encoderArgs).toEqual(expect.arrayContaining(['pipe:0', 'libopus', '-flush_packets', 'title=Paul']));
      expect(encoderArgs[encoderArgs.length - 1]).toBe('out.ogg');

      recorder.stdout.write('pcm');
      await new Promise(setImmediate);
      expect(encoder.stdin.read().toString()).toBe('pcm');
      expect(service.isRecording()).toBe(true);
      await expect(service.startRecording('other.ogg')).rejects.toThrow('already in progress');
    });

    it('should resolve stopRecording only after the encoder has finalized the file', async () => {
      await service.startRecording('out.ogg');
      let stopped = false;
      const stop = service.stopRecording().then(() => { stopped = true; });

      expect(recorder.kill).toHaveBeenCalledWith('SIGINT');
      await new Promise(setImmediate);
      expect(stopped).toBe(false);

      encoder.emit('close', 0);
      await stop;
      expect(service.isRecording()).toBe(false);
    });

    it('should hold an encoder failure until stop, then report it', async () => {
      await service.startRecording('out.ogg');
      encoder.stderr.write('No space left on device');
      await new Promise(setImmediate);
      encoder.emit('close', 1);

      expect(service.isRecording()).toBe(true);
      await expect(service.stopRecording()).rejects.toThrow('No space left on device');
      expect(service.isRecording()).toBe(false);
    });

    it('should report a missing ffmpeg binary', async () => {
      await service.startRecording('out.ogg');
      encoder.emit('error', new Error('spawn ffmpeg ENOENT'));
      await expect(service.stopRecording()).rejects.toThrow('ffmpeg failed to start');
    });

    it('should report a missing pw-record binary', async () => {
      await service.startRecording('out.ogg');
      recorder.emit('error', new Error('spawn pw-record ENOENT'));
      expect(encoder.stdin.writableEnded).toBe(true);
      encoder.emit('close', 0);
      await expect(service.stopRecording()).rejects.toThrow('pw-record failed to start');
    });

    it('should fail when no audio was captured', async () => {
      await service.startRecording('out.ogg');
      encoder.stdin.bytesWritten = 0;
      encoder.emit('close', 0);
      await expect(service.stopRecording()).rejects.toThrow('No audio was captured');
    });
  });

  describe('playback operations', () => {
    it('should spawn pw-play with correct arguments', async () => {
      const mockProcess = {
        on: jest.fn(),
        kill: jest.fn()
      };
      mockShell.spawn.mockReturnValue(mockProcess);
      const onExit = jest.fn();

      await service.playRecording('audio.mp3', 'my-sink', onExit);

      expect(mockShell.spawn).toHaveBeenCalledWith('pw-play', ['--target=my-sink', 'audio.mp3']);
      expect(mockProcess.on).toHaveBeenCalledWith('exit', expect.any(Function));
      expect(service.isPlaying()).toBe(true);
      
      // Simulate exit
      const exitCallback = mockProcess.on.mock.calls.find(call => call[0] === 'exit')[1];
      exitCallback();

      expect(service.isPlaying()).toBe(false);
      expect(onExit).toHaveBeenCalled();
    });

    it('should kill the playback process when stopPlayback is called', async () => {
      const mockProcess = {
        on: jest.fn(),
        kill: jest.fn()
      };
      mockShell.spawn.mockReturnValue(mockProcess);

      await service.playRecording('audio.mp3', 'my-sink');
      await service.stopPlayback();

      expect(mockProcess.kill).toHaveBeenCalled();
    });
  });

  describe('playTestTone', () => {
    it('should run ffmpeg and pw-play to play a beep sound', async () => {
      mockShell.exec.mockResolvedValue({ stdout: '' });

      await service.playTestTone('temp.wav');

      expect(mockShell.exec).toHaveBeenNthCalledWith(1, 'ffmpeg -y -f lavfi -i "sine=frequency=800:duration=1" "temp.wav"');
      expect(mockShell.exec).toHaveBeenNthCalledWith(2, 'pw-play --target=PocketLoopback "temp.wav"');
    });
  });
});
