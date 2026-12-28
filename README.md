# PocketLint

PocketLint is an Electron-based desktop application for Linux that manages an audio logical Y-split using PipeWire's virtual loopback devices. It allows you to record system audio while simultaneously routing it to physical outputs (e.g., speakers or headphones). The app encodes the meeting to a mono Ogg/Opus file while it records, then uploads the audio to HeyPocketAI via their public API for transcription and processing.

## Features

- **PipeWire Logical Y-Split Management**: Dynamically creates a virtual null sink (`PocketLoopback`) and loops its monitor output back to your choice of physical playback devices using PipeWire's Pulse compatibility layer.
- **Audio Output Verification**: Includes a "Test Output Sound" function to generate and play a 1-second synthesized tone through the loopback device to confirm physical audio routing before recording.
- **Live Encoder**: Pipes `pw-record` directly into FFmpeg, which denoises (`afftdn`) and levels (`loudnorm`) the system and microphone streams independently, mixes them to mono, and writes 32 kbps Ogg/Opus during the meeting. The file is ready to upload as soon as recording stops, and a crash loses only the last few seconds.
- **Pocket AI Upload Pipeline**: Connects with the HeyPocketAI API to request pre-signed S3 upload URLs and uploads the completed Ogg/Opus recording.
- **Local Persistence & Retry Queue**: Stores all recordings locally in `~/.config/pocketlint` until they are successfully uploaded. Displays status indicators (`Recording`, `Ready to sync`, `Syncing...`, `Synced`, `Failed`) and allows manual retry for failed uploads.

## Prerequisites

Ensure the following tools are installed on your Linux system:
- **PipeWire** (with `pipewire-pulse` compatibility)
- **pactl** (PulseAudio client controller)
- **pw-record** / **pw-play** (native PipeWire capture and playback tools)
- **ffmpeg** (used for generating test tones, noise reduction, loudness normalization, and Ogg/Opus encoding; requires `libopus` support)

On Fedora/RHEL:
```bash
sudo dnf install pipewire-utils pulseaudio-utils ffmpeg
```

On Ubuntu/Debian:
```bash
sudo apt install pipewire-utils pulseaudio-utils ffmpeg
```

## Getting Started

1. Clone the repository and navigate to the project directory:
   ```bash
   cd pocketlint
   ```
2. Install the Node.js dependencies:
   ```bash
   pnpm install
   ```
3. Start the application:
   ```bash
   pnpm start
   ```

## Meeting App Setup

To record calls and meetings successfully without creating audio feedback loops or echo:
* **Speaker / Output**: In Zoom, Google Meet, Slack, or other meeting apps, select **`PocketLoopback`** as the speaker output.
* **Microphone / Input**: Select your **Physical Microphone** (do not select `PocketRecordMix` to avoid echo).

## Local Storage Layout

The application saves configuration, the upload queue, and audio files in the Electron application user data folder:
- **Config file**: `~/.config/pocketlint/config.json`
- **Metadata Database**: `~/.config/pocketlint/queue.json`
- **Audio Files**: `~/.config/pocketlint/recordings/` (saved as mono `.ogg` Opus files, written during recording)
