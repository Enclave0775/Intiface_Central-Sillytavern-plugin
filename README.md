# Intiface Central for SillyTavern

This is an extension for SillyTavern that connects to [Intiface Central](https://intiface.com/) over the Buttplug protocol, so you can control compatible devices manually, with AI function calling, or with a separate chat-analysis assistant.

> [!IMPORTANT]
> Choose **Character tool calling** or **Subagent chat analysis** in the extension settings. Tool calling needs a compatible Chat Completion provider and SillyTavern's function calling enabled. Chat analysis instead makes additional requests through the currently configured generation API; it does not require the character model to call tools.

This repository is an English translation and Buttplug library update derived from [Enclave0775's original Intiface Central SillyTavern plugin](https://github.com/Enclave0775/Intiface_Central-Sillytavern-plugin). The user-facing text, documentation, and world-info assets have been translated into English, and the integration has been updated for the current Buttplug JS client API.

The original implementation and authorship belong to **Enclave0775**. Translation, maintenance, and library updates in this repository are maintained by **atheistengineer**.

## ⚠️ Safety Warning

**This extension lets an AI model drive a device that is attached to your body.** Please read this section before you connect anything.

### What the model can control

While the extension is connected, the text in the chat is treated as device commands — that includes the model's replies, your own messages, character cards, lorebooks, regex scripts, and anything pasted or quoted into the chat. Anything that can write text into the chat can therefore also drive your device. Five device functions are supported:

*   **Vibrate** — 0–100% intensity, on one or two motors, plus scripted vibration patterns.
*   **Oscillate** — 0–100% intensity, plus scripted patterns.
*   **Constrict** — 0–100% intensity, plus scripted patterns.
*   **Rotate** — 0–100% rotation speed, clockwise by default (a pattern can pass `"clockwise": false` to reverse it).
*   **Linear (stroking)** — position 0–100% and stroke duration/speed, including speed ramps and looping multi-segment patterns.

Which of these a device actually has is decided by the device itself, not by this extension: the extension uses whatever Intiface Central / Buttplug reports for that device and hides the controls the device does not expose (unless *Developer Mode* is on). Buttplug itself supports 750+ pieces of hardware from brands such as Lovense, Kiiroo, The Handy, We-Vibe, Satisfyer, Vorze, Magic Motion and OSR-2/SR-6 — the full list, including which functions each device exposes, is the [IOSTIndex](https://iostindex.com/). The extension cannot scan, pair or power on hardware by itself — it can only send commands to devices you have already connected in Intiface Central.

### Risks

*   Commands run immediately, with no confirmation prompt, and are queued and repeated while **Loop Patterns** is enabled — a device can start, change intensity, or keep running longer than you intended, including while you are away from the screen.
*   Intensity and timing come from text, not from you: a prompt injection, an unexpected generation, or a pasted/quoted message can produce a value you did not ask for (up to the configured maximum, 100% by default).
*   Devices differ a lot in how they behave at a given intensity — start with the applicable maximum intensity settings low.
*   This software is provided as-is, without warranty of any kind. You use it at your own risk.

### How to stop the device immediately

1.  Press **Stop All** in the control panel — one click zeroes every connected device, cancels running patterns, queued commands and the reading animation, and unchecks **Loop Patterns**. The connection stays open, so the next chat message works normally.
2.  Press **Stop Vibrate** / **Stop Oscillate** / **Stop Constrict** / **Stop Rotate** / **Stop Stroking** on the device card. These also pause the playlist/queue — press **Resume** to continue or **Restart** to start over. **Stop Stroking** only cancels the next stroke, so a stroker stops where it currently is.
3.  Press **Disconnect** in the control panel — it sends *Stop All Devices* to Intiface, clears the command queue and stops every queued and looping command.
4.  In Intiface Central, stop the engine (it ends the server session and stops all device output), or use the sliders / stop controls in its Devices tab.
5.  Use the physical power button on the device, or take it off / unplug it.

### Recommended habits

*   Set a **Safety Timer** (auto-disconnect after N minutes) and press **Start Timer** every session — when it runs out the extension disconnects and stops everything.
*   Keep **Max Vibrate 1 / 2**, **Max Oscillate**, **Max Constrict** and **Max Rotate** in *Settings* below 100%.
*   Uncheck **Loop Patterns** when you leave, and disconnect before switching chats or characters.

## Features

*   **Connect to Intiface Central:** Easily connect to your toys via the Buttplug protocol, powered by Intiface.
*   **Manual Control:** Sliders and input fields control vibration, oscillation, constriction, rotation, linear position, and movement duration when supported.
*   **Function Calling Control (default):** The character uses the native `intiface_device_control` tool to connect, scan for hardware, request vibration, oscillation, constriction, rotation, linear movement, patterns, or an immediate stop. The tool is advertised to compatible agents even before a connection exists.
*   **Subagent Chat Analysis:** A separate generation reviews recent user and character messages and selects a finite pattern for the connected device, stops it, or does nothing. Edit the subagent's instructions in the extension settings. The character tool and automatic legacy text-command playback are disabled in this mode; manual controls and explicit playlist playback remain available.
*   **Legacy Chat-Driven Control:** As a compatibility fallback, the extension can scan chat messages for text commands. This mode remains useful for manual scripted playback, but it should not be the primary way to teach a model device control.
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
4.  Copy this URL into the input field: https://github.com/atheistengineer/Intiface_Central-Sillytavern-plugin
5.  Click "Install just for me" or "Install for all users".

## How to Use

1.  **Start Intiface Central:** Launch Intiface Central and start the server. This opens a WebSocket server at `ws://127.0.0.1:12345`, which the extension connects to.
2.  **Open SillyTavern:** Navigate to your SillyTavern instance.
3.  **Connect the Extension:**
    *   Open SillyTavern's **Extensions** settings and expand **Intiface Central**.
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
5.  **Choose AI control mode:** Select **Character tool calling** (default) or **Subagent chat analysis**. Changing modes stops connected device output and clears active patterns.
    *   For chat analysis, connect and discover a device first. Edit **Subagent instructions** to guide the separate assistant, or restore the default instructions. After each completed user or character message, it sends up to the latest six non-system messages (up to the last 2,000 characters each), the instructions, the Intiface tool's current parameter schema, and the device's supported operations to the currently configured generation API. The schema is a reference; analysis responses are limited to the finite commands described below. The shorter context can reduce latency, but speed still depends on the configured provider and model. This incurs extra requests and may send chat content to your API provider. It does not automatically analyze existing messages on load, system messages, or a new chat's initial greeting.
    *   Analysis can choose no change (`OK`), stop, or a finite vibration, oscillation, constriction, rotation, or linear pattern lasting at most one minute. It is instructed to vary intensity-step durations between 0.5 and 5 seconds; interval sequences repeat on each loop. Starting a new analysis pattern stops previous device output first. Device limits and argument validation still apply. In-flight results are discarded if superseded, stopped, disconnected, or the chat/mode changes.
    *   **Analysis response tokens** defaults to 50,000, overriding SillyTavern's response length for analysis requests. Set it to 0 to use SillyTavern's response-length setting instead. Increase it if your model needs extra tokens for reasoning and returns no final response.
    *   To troubleshoot, enable **Record analysis diagnostics**. The panel shows up to ten requests, the exact instructions and chat context sent, model responses, elapsed times, errors, skipped/discarded reasons, and command processing. On SillyTavern versions exposing raw responses, it also shows available provider finish reason and token usage; a refusal or filtered response is not executed. **Analyze latest now** starts a fresh analysis and may move the device. Diagnostic text can contain private chat content; it stays in page memory and is cleared when disabled, on chat change, or on reload. Command processing does not confirm physical device movement.
    *   For character tool calling:
    *   In **AI Response Configuration**, enable **Enable function calling**.
    *   Use a Chat Completion provider and a model with tool/function-calling support. Text Completion and models without tool support cannot use the Intiface tool.
    *   Run `/tools-list` in chat to confirm that `intiface_device_control` is registered. If it is missing, reload after enabling the extension or check the browser console for an import/initialization error.
6.  **Control Your Device:**
    *   **Manual Control:** Drag the sliders for the supported device outputs.
    *   **Function Calling (primary):** Ask naturally for device behavior. The model calls `intiface_device_control`; it can `connect` using the address configured in the extension (or an explicit `server_address`), `scan` for hardware, and then control discovered capabilities.
    *   **Legacy Chat Control (fallback):** Send a message containing a documented text command. Prefer function calling for model-generated device control.

In character tool mode, the tool is advertised even before the Intiface connection or device discovery succeeds. Agents can call `connect` and `scan` at any time; movement operations check the connection, discovered device, hardware capabilities, argument ranges, and configured safety limits when invoked. SillyTavern's configured tool recursion limit still applies. If a model only has access to `GenerateImage` or reports no Intiface tool, function calling is not usable yet: verify the mode, setting, provider/model, extension load, and `/tools-list` output before relying on natural-language device control.

The Constrict slider appears only when Intiface reports a `Constrict` output for the connected device. If it is absent after reconnecting, check the device's reported features in Intiface Central; a hardware capability that Intiface does not expose cannot be controlled by this extension.

## Chat Command Formats

The extension supports multiple commands, including `VIBRATE`, `OSCILLATE`, `CONSTRICT`, `ROTATE`, `LINEAR`, `LINEAR_SPEED`, and `LINEAR_PATTERN`.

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

### Constrict Command

Use `"CONSTRICT": 30` for an immediate intensity, or
`"CONSTRICT": {"pattern": [10, 30], "interval": 1000, "loop": 3}` for a pattern.
The function tool uses the `constrict` operation with the same `intensity` or pattern fields.
All paths respect **Max Constrict**.

### Rotate Command

To control rotation, your message must contain a `"ROTATE"` key. The value can be a number between 0 and 100, or an object for pattern-based rotation. Rotation is clockwise unless the object sets `"clockwise": false`.

**Example (Single Value):**

`"ROTATE": 80`

**Example (Pattern):**

`"ROTATE": {"pattern": [20, 40, 20, 40, 30, 100], "interval": [2000, 3000], "loop": 3, "clockwise": false}`

### Pattern Interpolation

`VIBRATE`, `OSCILLATE`, `CONSTRICT` and `ROTATE` patterns, and the matching function tool operations, accept an optional `interpolate` key:

*   `"none"` (default): jump to each level and hold it.
*   `"linear"`: ramp in a straight line.
*   `"smooth"`: follow a cubic spline through the pattern levels. The pattern is treated as a cycle, so the curve flows from the last point into the first without a corner, and uneven intervals are accounted for. The curve can swing past the pattern levels (for example, rising above 80 between two 80s, or moving during a flat stretch), but stays between 0 and the intensity limit.

`"VIBRATE": {"pattern": [20, 80], "interval": 2000, "loop": 3, "interpolate": "smooth"}`

Each step starts at its own level and reaches the next step's level by the end of its interval, so the total duration does not change. The last step ramps back to the first while the pattern is looping; on the final loop it holds its level and then stops. With `linear` or `smooth`, consecutive points with the same output value are combined into one hold, including repeats across steps and loops, so no duplicate command is sent. Updates are sent at most every 100 ms, so steps shorter than 200 ms are not ramped. Intensity limits and per-motor levels still apply.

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

## Attribution

*   Original project: [Enclave0775/Intiface_Central-Sillytavern-plugin](https://github.com/Enclave0775/Intiface_Central-Sillytavern-plugin)
*   Original author: **Enclave0775**
*   This version: English translation, dependency modernization, and ongoing maintenance by **atheistengineer**

### Third-party code

The extension loads the browser build of [Buttplug JS](https://github.com/buttplugio/buttplug-js) from jsDelivr. The exact version is managed by npm and recorded in `package-lock.json`.

*   Library: Buttplug JS (npm package `buttplug`) **v5.0.2**, file `dist/web/buttplug.js`
*   Source: https://github.com/buttplugio/buttplug-js · https://www.npmjs.com/package/buttplug
*   License: BSD 3-Clause, © Nonpolynomial Labs LLC.
*   Update: run `npm run buttplug:update`, which installs the latest release and updates the CDN version in `script.js`.

