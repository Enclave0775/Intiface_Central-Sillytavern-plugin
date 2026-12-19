# Intiface Central for SillyTavern

[中文版](README_zh.md)

This is an extension for SillyTavern that connects to [Intiface Central](https://intiface.com/) over the Buttplug protocol, so you can control compatible devices manually or from the chat.

## ⚠️ Safety Warning

**This extension lets an AI model drive a device that is attached to your body.** Please read this section before you connect anything.

### What the model can control

While the extension is connected, the text in the chat is treated as device commands — that includes the model's replies, your own messages, character cards, lorebooks, regex scripts, and anything pasted or quoted into the chat. Anything that can write text into the chat can therefore also drive your device. Four device functions are supported:

*   **Vibrate** — 0–100% intensity, on one or two motors, plus scripted vibration patterns.
*   **Oscillate** — 0–100% intensity, plus scripted patterns.
*   **Rotate** — 0–100% rotation speed, clockwise by default (a pattern can pass `"clockwise": false` to reverse it).
*   **Linear (stroking)** — position 0–100% and stroke duration/speed, including speed ramps and looping multi-segment patterns.

Which of these a device actually has is decided by the device itself, not by this extension: the extension uses whatever Intiface Central / Buttplug reports for that device and hides the controls the device does not expose (unless *Developer Mode* is on). Buttplug itself supports 750+ pieces of hardware from brands such as Lovense, Kiiroo, The Handy, We-Vibe, Satisfyer, Vorze, Magic Motion and OSR-2/SR-6 — the full list, including which functions each device exposes, is the [IOSTIndex](https://iostindex.com/). The extension cannot scan, pair or power on hardware by itself — it can only send commands to devices you have already connected in Intiface Central.

### Risks

*   Commands run immediately, with no confirmation prompt, and are queued and repeated while **Loop Patterns** is enabled — a device can start, change intensity, or keep running longer than you intended, including while you are away from the screen.
*   Intensity and timing come from text, not from you: a prompt injection, an unexpected generation, or a pasted/quoted message can produce a value you did not ask for (up to the configured maximum, 100% by default).
*   Devices differ a lot in how they behave at a given intensity — start with **Max Vibrate 1 / 2** and **Max Oscillate** set low.
*   This software is provided as-is, without warranty of any kind. You use it at your own risk.

### How to stop the device immediately

1.  Press **全部停止 (Stop All)** in the control panel — one click zeroes every connected device, cancels running patterns, queued commands and the reading animation, and unchecks **Loop Patterns**. The connection stays open, so the next chat message works normally.
2.  Press **Stop Vibrate** / **Stop Oscillate** / **Stop Stroking** on a specific device card. On purpose, these also pause the playlist/queue, so stopping mid-playback really stops everything — press **Resume** to continue or **Restart** to start over. **Stop Stroking** only cancels the next stroke, so a stroker stops where it currently is.
3.  Press **Disconnect** in the control panel — it sends *Stop All Devices* to Intiface, clears the command queue and stops every queued and looping command.
4.  In Intiface Central, stop the engine (it ends the server session and stops all device output), or use the sliders / stop controls in its Devices tab.
5.  Use the physical power button on the device, or take it off / unplug it.

### Recommended habits

*   Set a **Safety Timer** (auto-disconnect after N minutes) and press **Start Timer** every session — when it runs out the extension disconnects and stops everything.
*   Keep **Max Vibrate 1 / 2**, **Max Oscillate** and **Max Rotate** in *Settings* below 100%, so no command can exceed the ceiling you chose.
*   Uncheck **Loop Patterns** when you leave, and disconnect before switching chats or characters.

## Features

*   **Connect to Intiface Central:** Easily connect to your toys via the Buttplug protocol, powered by Intiface.
*   **Manual Control:** Simple sliders and input fields in the UI allow you to manually control the vibration intensity, oscillation, rotation, linear position, and movement duration of your connected device.
*   **Chat-Driven Control:** Automate the experience by sending commands directly through the SillyTavern chat. The extension scans the latest message (both AI and User) for specific commands to adjust the device's functions.
*   **Sequential Execution & Reading Pace:** When multiple commands are present in a message, they are executed in sequence. The extension simulates a "reading speed" to delay the execution of subsequent commands based on the distance between them in the text, creating a natural flow synced with the text.
*   **Visual Highlights:**
    *   **Reading Highlight (Yellow):** A "karaoke-style" highlight scans through the text to visualize the simulated reading progress.
    *   **Command Highlight (Pink):** When a command is triggered, it lights up in pink to indicate activation.
    *   *Colors are customizable in settings.*
*   **Playlist & Loop Modes:**
    *   **A-B Segment Playback:** Set a "Start Flag" and an "End Flag (Checkered)" next to messages to play only a specific section of the chat.
    *   **Full Playlist (Default):** Plays through to the end (or the set End Flag) and automatically loops back to the first message (or the Start Flag).
    *   **Last Message Only:** Continuously repeats only the very last message.
*   **Smart UI:** The control panel automatically hides unsupported features (like Linear controls on a Vibrator) unless "Developer Mode" is enabled.

## Installation

1.  Open SillyTavern.
2.  Click the "Extensions" button in the top toolbar.
3.  Click "Install Extension".
4.  Copy this URL into the input field: https://github.com/Enclave0775/Intiface_Central-Sillytavern-plugin
5.  Click "Install just for me" or "Install for all users".

## How to Use

1.  **Start Intiface Central:** Launch Intiface Central and start the server. This opens a WebSocket server at `ws://127.0.0.1:12345`, which the extension connects to.
2.  **Open SillyTavern:** Navigate to your SillyTavern instance.
3.  **Connect the Extension:**
    *   You will see a new electrocardiogram icon in the top-right menu. Click it to open the control panel.
    *   Click the **Connect** button. The status should change to "Connected".
    *   The extension will automatically scan for and list connected devices.
4.  **Settings:**
    *   **Loop Patterns:** Check this to repeat the commands in messages. Unchecking this stops the loop. (Note: Manually pausing a device also unchecks this).
        *   **Full Playlist:** Loops from the active message to the end, then restarts.
        *   **Last Message Only:** Repeats only the final message.
    *   **Loop Interval:** Set the delay (in ms) between loops.
    *   **Reading Speed:** Set the speed (chars/second) for the reading highlight simulation. Default is 20.
    *   **Developer Mode:** Check this to show all control sliders regardless of device capabilities.
    *   **Colors:** Customize the highlight colors for reading and commands.
5.  **Control Your Device:**
    *   **Manual Control:** Drag the sliders to set the vibration, oscillation, and linear position.
    *   **Chat Control:** Send a message in the chat containing specific commands.

## Chat Command Formats

The extension supports multiple commands, including `VIBRATE`, `OSCILLATE`, `ROTATE`, `LINEAR`, `LINEAR_SPEED`, and `LINEAR_PATTERN`.

### Vibrate Command

To control the vibration, your message must contain a `"VIBRATE"` key. The value can be a number between 0 and 100, or an object for pattern-based vibration.

**Example (Single Value):**

`"VIBRATE": 80`

**Example (Pattern):**

To create a vibration pattern, provide an object with a `pattern` array and an `interval` (or array of intervals).
`"VIBRATE": {"pattern": [20, 40, 20, 40, 30, 100], "interval": [1000, 3000]}`

### Oscillate Command

To control the oscillation, your message must contain an `"OSCILLATE"` key.

**Example (Single Value):**

`"OSCILLATE": 80`

**Example (Pattern):**

`"OSCILLATE": {"pattern": [20, 40, 20, 40, 30, 100], "interval": [2000, 3000]}`

### Rotate Command

To control rotation, your message must contain a `"ROTATE"` key. The value can be a number between 0 and 100, or an object for pattern-based rotation. Rotation is clockwise unless the object sets `"clockwise": false`.

**Example (Single Value):**

`"ROTATE": 80`

**Example (Pattern):**

`"ROTATE": {"pattern": [20, 40, 20, 40, 30, 100], "interval": [2000, 3000], "loop": 3, "clockwise": false}`

### Linear Command

To control linear movement.

**Example:**

To move the device from 10% to 90% position over 2 seconds (2000ms):
`"LINEAR": {"start_position": 10, "end_position": 90, "duration": 2000}`

### Linear Speed Gradient Command

To create a smooth, gradual change in speed (a speed ramp).

**Example:**

To move the device between 10% and 90%, and have the speed gradually increase from a 2-second stroke to a 0.5-second stroke over 10 steps:
`"LINEAR_SPEED": {"start_position": 10, "end_position": 90, "start_duration": 2000, "end_duration": 500, "steps": 10}`

### Advanced Linear Pattern Command

To create complex linear movement patterns with variable positions, speeds, and loops.

```json
"LINEAR_PATTERN": {
  "repeat": true,
  "segments": [
    { "start": 10, "end": 90, "durations": [1000, 500], "loop": 3 },
    { "start": 20, "end": 80, "durations": [1200], "loop": 5 }
  ]
}
```

## License

This extension is licensed under the **GNU Affero General Public License v3.0 or later** (AGPL-3.0-or-later). The full text is in the [LICENSE](LICENSE) file.

### Third-party code

`lib/buttplug.js` is an unmodified, minified web build of the [Buttplug JS](https://github.com/buttplugio/buttplug-js) client library:

*   Library: Buttplug JS (npm package `buttplug`) **v3.2.2**, file `dist/web/buttplug.js`
*   Source: https://github.com/buttplugio/buttplug-js · https://www.npmjs.com/package/buttplug
*   License: BSD 3-Clause, © Nonpolynomial Labs LLC. The original header is kept inside the file, together with the headers of the dependencies bundled into it.

