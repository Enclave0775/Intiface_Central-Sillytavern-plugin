// SPDX-License-Identifier: AGPL-3.0-or-later

import { renderExtensionTemplateAsync } from "../../../extensions.js"
import { createIntifaceDeviceAction, registerIntifaceDeviceTool, validateIntifaceArguments } from "./tool-calling.js"
import { createAnalysisTraceBuffer, createChatAnalyzer, DEFAULT_ANALYSIS_INSTRUCTIONS, DEFAULT_ANALYSIS_RESPONSE_TOKENS, parseAnalysisResponseLength, resolveAnalysisInstructions } from "./chat-analysis.js"

// @ts-ignore: Hack to suppress IDE errors
const $ = window.$
// @ts-ignore
const { getContext } = window.SillyTavern
const NAME = "intiface-connect"
const extensionName = "Intiface_Central-Sillytavern-plugin"
const BUTTPLUG_CDN_URL = "https://cdn.jsdelivr.net/npm/buttplug@5.0.2/dist/web/buttplug.js"
const D3_CDN_URL = "https://cdn.jsdelivr.net/npm/d3@7.9.2/dist/d3.min.js"

let buttplug
let client
let connector
let device
let intervalId // Kept for other intervals if any, but not for processMessage
let disconnectTimerId = null
let countdownIntervalId = null
let isTimerPaused = false
let remainingTimeOnPause = 0
let disconnectTime = 0

// New variables for streaming support & queue
let executedCommands = new Set()
let lastMessageId = null
let chatObserver = null
let chatAnalyzer = null
let commandQueue = [];
let isProcessingQueue = false;
let lastExecTime = 0;
let lastCommandIndex = 0;

// Variables for playlist and looping
let messagePlaylist = [];
let currentPlaylistIndex = -1;
let customPlaylistStartElement = null;
let currentMessageMatches = [];
let currentMessageElement = null;
let isPatternsPaused = false;
let pauseTime = 0;

// Animation control
let readingAnimationId = null;
let readingAnimationResolver = null;
let isAnimationPaused = false;
let currentAnimationElapsed = 0;
let lastAnimationTimestamp = 0;

function getMaxVibrate(motorIndex) {
  const inputId = motorIndex === 0 ? "#intiface-max-vibrate-1-input" : "#intiface-max-vibrate-2-input"
  const maxValue = Number.parseInt($(inputId).val(), 10)
  return isNaN(maxValue) ? 100 : Math.max(0, Math.min(100, maxValue))
}

function getMaxOscillate() {
  const maxValue = Number.parseInt($("#intiface-max-oscillate-input").val(), 10)
  return isNaN(maxValue) ? 100 : Math.max(0, Math.min(100, maxValue))
}

function applyMaxVibrate(value, motorIndex = 0) {
  const maxVibrate = getMaxVibrate(motorIndex)
  return Math.min(value, maxVibrate)
}

function applyMaxOscillate(value) {
  const maxOscillate = getMaxOscillate()
  return Math.min(value, maxOscillate)
}

function applyMaxConstrict(value) {
  const maxValue = Number.parseInt($("#intiface-max-constrict-input").val(), 10)
  const maximum = isNaN(maxValue) ? 100 : Math.max(0, Math.min(100, maxValue))
  return Math.min(value, maximum)
}

function getMaxRotate() {
  const maxValue = Number.parseInt($("#intiface-max-rotate-input").val(), 10)
  return isNaN(maxValue) ? 100 : Math.max(0, Math.min(100, maxValue))
}

function applyMaxRotate(value) {
  const maxRotate = getMaxRotate()
  return Math.min(value, maxRotate)
}

function getDeviceOutputFeatures(type) {
  if (!device || !device.features) return []
  return Array.from(device.features.values()).filter((feature) => feature.hasOutput(type))
}

function deviceSupportsOutput(type) {
  return Boolean(device && device.hasOutput(type))
}

async function runDevicePercent(type, percent) {
  await device.runOutput(buttplug.DeviceOutput[type].percent(percent))
}

async function runVibrateValues(values, features = getDeviceOutputFeatures(buttplug.OutputType.Vibrate)) {
  if (features.length === 0) {
    await runDevicePercent("Vibrate", values[0] / 100)
    return
  }

  await Promise.all(
    features.map((feature, index) => {
      const value = values[Math.min(index, values.length - 1)] ?? 0
      return feature.runOutput(buttplug.DeviceOutput.Vibrate.percent(value / 100))
    }),
  )
}

async function runRotate(percent, clockwise = true) {
  const features = getDeviceOutputFeatures(buttplug.OutputType.Rotate)
  if (features.length === 0) {
    await runDevicePercent("Rotate", percent)
    return
  }

  await Promise.all(
    features.map((feature) => {
      const output = feature.output(buttplug.OutputType.Rotate)
      const [min, max] = output.valueRange
      if (min < 0) {
        const value = Math.round(clockwise ? max * percent : min * percent)
        return feature.runOutput(buttplug.DeviceOutput.Rotate.value(value))
      }
      return feature.runOutput(buttplug.DeviceOutput.Rotate.percent(percent))
    }),
  )
}

async function runLinear(position, duration) {
  await device.runOutput(buttplug.DeviceOutput.PositionWithDuration.percent(position, duration))
}

// Linear safety limits: positions are always clamped to 0-100, durations to MIN..MAX.
// Note: "loop" counts from chat commands are intentionally NOT capped.
const MIN_LINEAR_DURATION_MS = 100
const MAX_LINEAR_DURATION_MS = 60000

function clampLinearPosition(value) {
  const pos = Number(value)
  if (!Number.isFinite(pos)) return NaN
  return Math.max(0, Math.min(100, pos))
}

function clampLinearDuration(value) {
  const dur = Number(value)
  if (!Number.isFinite(dur)) return MIN_LINEAR_DURATION_MS
  return Math.max(MIN_LINEAR_DURATION_MS, Math.min(MAX_LINEAR_DURATION_MS, Math.round(dur)))
}

function updateStatus(status, isError = false) {
  const statusPanel = $("#intiface-status-panel")
  statusPanel.text(`Status: ${status}`)
  if (isError) {
    statusPanel.removeClass("connected").addClass("disconnected")
  }
}

function updateButtonStates(isConnected) {
  const connectButton = $("#intiface-connect-action-button")
  if (isConnected) {
    connectButton
      .html('<i class="fa-solid fa-power-off"></i> Disconnect')
      .removeClass("connect-button")
      .addClass("disconnect-button")
  } else {
    connectButton
      .html('<i class="fa-solid fa-power-off"></i> Connect')
      .removeClass("disconnect-button")
      .addClass("connect-button")
  }
  $("#intiface-rescan-button").toggle(isConnected)
  $("#intiface-start-timer-button").toggle(isConnected)
  $("#intiface-stop-all-button").toggle(isConnected)
  
  const isStatic = $("#intiface-static-icon-checkbox").is(":checked");
  const shouldFlash = isConnected && !isStatic;
  $("#intiface-connect-button .inline-drawer-icon").toggleClass("flashing-icon", shouldFlash)
}

function initializeClient() {
    client = new buttplug.ButtplugClient("SillyTavern Intiface Client");
    client.addListener("deviceadded", handleDeviceAdded);
    client.addListener("deviceremoved", handleDeviceRemoved);
}

async function connect(serverAddress = null) {
  try {
    if (client?.connected) {
      updateStatus("Already connected.")
      return
    }
    if (!buttplug) {
      throw new Error("Buttplug is still loading. Try again in a moment.")
    }

    const serverIp = String(serverAddress ?? $("#intiface-ip-input").val() ?? "").trim()
    if (!serverIp) {
      throw new Error("Enter an Intiface Central host and port.")
    }
    const serverUrl = `ws://${serverIp}`
    if (serverIp.startsWith("ws://") || serverIp.startsWith("wss://")) {
      connector = new buttplug.ButtplugBrowserWebsocketClientConnector(serverIp)
    } else {
      connector = new buttplug.ButtplugBrowserWebsocketClientConnector(serverUrl)
    }
    $("#intiface-ip-input").val(serverIp)
    localStorage.setItem("intiface-server-ip", serverIp) // Save on connect
    
    // Re-initialize client to ensure fresh state and listeners
    initializeClient();
    
    updateStatus("Connecting...")
    await client.connect(connector)
    updateStatus("Connected")
    // Ensure we scan for devices upon connection
    await client.startScanning();
    $("#intiface-status-panel").removeClass("disconnected").addClass("connected")
    updateButtonStates(true)
    // Observer is already running, no need to start interval
  } catch (e) {
    updateStatus(`Error connecting: ${e.message}`, true)
    throw e
  }
}

function resetQueueState() {
    executedCommands.clear();
    lastCommandIndex = 0;
    lastExecTime = Date.now(); // Set to NOW so first command distance is calculated correctly from start
    commandQueue = [];
    isProcessingQueue = false;
    currentMessageMatches = []; 
    isPatternsPaused = false;
    pauseTime = 0;
    
    messagePlaylist = [];
    currentPlaylistIndex = -1;
    
    updatePlayPauseButtons(false);
    
    // Stop any running animations
    if (readingAnimationResolver) {
        readingAnimationResolver();
        readingAnimationResolver = null;
    }
    if (readingAnimationId) {
        cancelAnimationFrame(readingAnimationId);
        readingAnimationId = null;
    }
    clearHighlights();
}

// Function to toggle pause/play for queues and loops
function togglePauseQueueAndLoops() {
    if (isPatternsPaused) {
        // RESUME
        isPatternsPaused = false;
        isAnimationPaused = false;
        lastAnimationTimestamp = performance.now(); // Reset timestamp for smooth resume

        const timePaused = Date.now() - pauseTime;
        lastExecTime += timePaused; // Adjust the last execution time so delay calculations ignore the pause duration
        
        updatePlayPauseButtons(false);
        updateStatus("Resuming patterns...");
        
        // Kickstart the queue again (if it wasn't stuck waiting inside animateReading)
        if (!isProcessingQueue) {
             processQueue();
        }
    } else {
        // PAUSE
        isPatternsPaused = true;
        isAnimationPaused = true;
        pauseTime = Date.now();
        updatePlayPauseButtons(true);
        // Note: We intentionally do NOT clear commandQueue here so we can resume later!
        
        // We DO NOT cancel the animation frame here anymore! 
        // We let it loop but freeze the progress internally.
        
        // Uncheck the loop checkbox visually and in logic
        if ($('#intiface-loop-pattern-checkbox').is(':checked')) {
            $('#intiface-loop-pattern-checkbox').prop('checked', false).trigger('change');
        }
    }
}

function restartPatterns() {
    // This will clear everything and restart from the beginning
    rescanLastMessage();
}

function updatePlayPauseButtons(isPaused) {
    if (isPaused) {
        $(".intiface-stop-vibrate-btn").hide();
        $(".intiface-stop-oscillate-btn").hide();
        $(".intiface-stop-constrict-btn").hide();
        $(".intiface-stop-rotate-btn").hide();
        $(".intiface-stop-stroker-btn").hide();
        $(".intiface-start-stroker-btn").hide();
        $(".intiface-resume-btn").show();
        $(".intiface-restart-btn").show();
    } else {
        $(".intiface-stop-vibrate-btn").show();
        $(".intiface-stop-oscillate-btn").show();
        $(".intiface-stop-constrict-btn").show();
        $(".intiface-stop-rotate-btn").show();
        $(".intiface-stop-stroker-btn").show();
        $(".intiface-start-stroker-btn").show();
        $(".intiface-resume-btn").hide();
        $(".intiface-restart-btn").hide();
    }
}

async function disconnect() {
  chatAnalyzer?.invalidate("Disconnected.")
  try {
    if (disconnectTimerId) {
      clearTimeout(disconnectTimerId)
      disconnectTimerId = null
    }
    if (countdownIntervalId) {
      clearInterval(countdownIntervalId)
      countdownIntervalId = null
    }
    $("#intiface-countdown-panel").hide().text("")
    $("#intiface-pause-timer-button").hide()
    isTimerPaused = false
    remainingTimeOnPause = 0
    disconnectTime = 0
    await client.disconnect()
    updateStatus("Disconnected")
    $("#intiface-status-panel").removeClass("connected").addClass("disconnected")
    updateButtonStates(false)
    $("#intiface-devices").empty()
    
    stopActions()
    resetQueueState();

  } catch (e) {
    updateStatus(`Error disconnecting: ${e.message}`, true)
  }
}

function stopActions() {
    for (const operation of Object.keys(patternGenerations)) patternGenerations[operation]++
    if (strokerIntervalId) {
        clearInterval(strokerIntervalId)
        strokerIntervalId = null
    }
    isStroking = false
    if (vibrateIntervalId) {
        clearTimeout(vibrateIntervalId)
        vibrateIntervalId = null
        $("#intiface-interval-display").text("Interval: N/A")
    }
    if (oscillateIntervalId) {
        clearTimeout(oscillateIntervalId)
        oscillateIntervalId = null
        $("#intiface-oscillate-interval-display").text("Oscillate Interval: N/A")
    }
    stopConstrictPattern()
    if (rotateIntervalId) {
        clearTimeout(rotateIntervalId)
        rotateIntervalId = null
        $("#intiface-rotate-interval-display").text("Rotate Interval: N/A")
    }
}

/**
 * Emergency stop: zeroes the output of every connected device, cancels the
 * running patterns/animations and the queued commands, and unchecks
 * "Loop Patterns". The connection stays open, so the next chat message (or the
 * Resume button) still works normally.
 */
async function stopAllNow() {
  chatAnalyzer?.invalidate("Stop All was pressed.")
  stopActions()
  resetQueueState()

  if ($("#intiface-loop-pattern-checkbox").is(":checked")) {
    $("#intiface-loop-pattern-checkbox").prop("checked", false).trigger("change")
  }

  // Reset the manual controls, so the UI does not claim the device is still running
  $(".vibrate-slider").val(0)
  $("#oscillate-slider").val(0)
  $("#constrict-slider").val(0)
  $("#rotate-slider").val(0)

  if (client && client.connected) {
    try {
      await client.stopAllDevices()
      updateStatus("Stop All: all devices stopped.")
    } catch (e) {
      updateStatus(`Stop All failed: ${e.message}`, true)
    }
  } else {
    updateStatus("Stop All: not connected.", true)
  }
}

function startTimer() {
  if (!client.connected) {
    updateStatus("Not connected. Cannot start timer.", true)
    return
  }

  const timerMinutes = Number.parseInt($("#intiface-timer-input").val(), 10)
  if (!isNaN(timerMinutes) && timerMinutes > 0) {
    const timerMilliseconds = timerMinutes * 60 * 1000
    updateStatus(`Timer started. Disconnecting in ${timerMinutes} minutes.`)

    isTimerPaused = false
    remainingTimeOnPause = 0
    $("#intiface-pause-timer-button").text("Pause Timer").show()

    disconnectTime = Date.now() + timerMilliseconds

    if (disconnectTimerId) {
      clearTimeout(disconnectTimerId)
    }
    disconnectTimerId = setTimeout(() => {
      console.log("Timer expired. Disconnecting...")
      disconnect()
    }, timerMilliseconds)

    const countdownPanel = $("#intiface-countdown-panel")

    if (countdownIntervalId) {
      clearInterval(countdownIntervalId)
    }

    countdownIntervalId = setInterval(() => {
      const remaining = disconnectTime - Date.now()
      if (remaining <= 0) {
        clearInterval(countdownIntervalId)
        countdownIntervalId = null
        countdownPanel.hide()
        $("#intiface-pause-timer-button").hide()
        return
      }
      const hours = Math.floor((remaining / (1000 * 60 * 60)) % 24)
        .toString()
        .padStart(2, "0")
      const minutes = Math.floor((remaining / 1000 / 60) % 60)
        .toString()
        .padStart(2, "0")
      const seconds = Math.floor((remaining / 1000) % 60)
        .toString()
        .padStart(2, "0")
      countdownPanel.text(`Auto-disconnect in: ${hours}:${minutes}:${seconds}`).show()
    }, 1000)
  } else {
    updateStatus("Please enter a valid time in minutes.", true)
  }
}

function togglePauseTimer() {
  const pauseButton = $("#intiface-pause-timer-button")
  if (isTimerPaused) {
    // Resume
    isTimerPaused = false
    pauseButton.text("Pause Timer")
    updateStatus("Timer resumed.")

    disconnectTime = Date.now() + remainingTimeOnPause

    if (disconnectTimerId) {
      clearTimeout(disconnectTimerId)
    }
    disconnectTimerId = setTimeout(() => {
      console.log("Timer expired. Disconnecting...")
      disconnect()
    }, remainingTimeOnPause)

    if (countdownIntervalId) {
      clearInterval(countdownIntervalId)
    }
    countdownIntervalId = setInterval(() => {
      const remaining = disconnectTime - Date.now()
      if (remaining <= 0) {
        clearInterval(countdownIntervalId)
        countdownIntervalId = null
        $("#intiface-countdown-panel").hide()
        $("#intiface-pause-timer-button").hide()
        return
      }
      const hours = Math.floor((remaining / (1000 * 60 * 60)) % 24)
        .toString()
        .padStart(2, "0")
      const minutes = Math.floor((remaining / 1000 / 60) % 60)
        .toString()
        .padStart(2, "0")
      const seconds = Math.floor((remaining / 1000) % 60)
        .toString()
        .padStart(2, "0")
      $("#intiface-countdown-panel").text(`Auto-disconnect in: ${hours}:${minutes}:${seconds}`).show()
    }, 1000)
  } else {
    // Pause
    isTimerPaused = true
    pauseButton.text("Resume Timer")
    updateStatus("Timer paused.")

    clearTimeout(disconnectTimerId)
    clearInterval(countdownIntervalId)
    remainingTimeOnPause = disconnectTime - Date.now()
  }
}

async function handleDeviceAdded(newDevice) {
  updateStatus("Device found!")
  device = newDevice // Store the device
  const devicesEl = $("#intiface-devices")
  devicesEl.empty() // Clear previous devices
  const deviceDiv = $(`<div id="device-${device.index}"></div>`)
  deviceDiv.html(`<h3>${device.name}</h3>`)

  const devMode = $("#intiface-dev-mode-checkbox").is(":checked");

  // Vibrate sliders
  const vibrateFeatures = getDeviceOutputFeatures(buttplug.OutputType.Vibrate)
  // Developer Mode: if the device reports no Vibrate feature, show a single fallback
  // slider anyway (same idea as the `devMode ||` gate on the oscillate/linear sections).
  if (devMode || vibrateFeatures.length > 0) {
    const vibrateFeatureCount = Math.max(1, vibrateFeatures.length)
    const vibrateContainer = $('<div id="vibrate-controls"></div>')
    for (let index = 0; index < vibrateFeatureCount; index++) {
      const sliderId = `vibrate-slider-${index}`
      const label = $(`<span>Vibrate ${index + 1}: </span>`)
      const slider = $(
        `<input type="range" min="0" max="100" value="0" id="${sliderId}" class="vibrate-slider" data-index="${index}">`,
      )
      vibrateContainer.append($("<div>").append(label).append(slider))
    }
    
    // Add Stop Vibrate / Resume / Restart Buttons
    const buttonsContainer = $('<div style="display: flex; gap: 5px; margin-top: 5px;"></div>')
    
    const stopVibrateBtn = $(`<div class="menu_button intiface-stop-vibrate-btn" style="flex: 1; ${isPatternsPaused ? 'display: none;' : ''}">Stop Vibrate</div>`)
    const resumeBtn = $(`<div class="menu_button intiface-resume-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Resume</div>`)
    const restartBtn = $(`<div class="menu_button intiface-restart-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Restart</div>`)
    
    stopVibrateBtn.on("click", async () => {
        patternGenerations.vibrate++
        togglePauseQueueAndLoops();
        
        // Stop any running automated patterns immediately
        if (vibrateIntervalId) {
            clearTimeout(vibrateIntervalId)
            vibrateIntervalId = null
            $("#intiface-interval-display").text("Interval: N/A")
        }
        
        // Reset sliders visually
        vibrateContainer.find(".vibrate-slider").val(0)
        
        // Send stop commands to all motors
        try {
            await runVibrateValues(new Array(vibrateFeatureCount).fill(0), vibrateFeatures)
            updateStatus("Patterns paused. Vibration stopped.")
        } catch (e) {
            console.error("Failed to stop vibration manually:", e)
        }
    })
    
    resumeBtn.on("click", () => togglePauseQueueAndLoops())
    restartBtn.on("click", () => restartPatterns())

    buttonsContainer.append(stopVibrateBtn).append(resumeBtn).append(restartBtn)
    vibrateContainer.append(buttonsContainer)
    deviceDiv.append(vibrateContainer)

    // Shared event handler for all vibrate sliders within this device
    vibrateContainer.on("input", ".vibrate-slider", async () => {
      const speeds = []
      vibrateContainer.find(".vibrate-slider").each(function (index) {
        const rawValue = $(this).val()
        const cappedValue = applyMaxVibrate(rawValue, index)
        speeds.push(cappedValue / 100)
      })
      try {
        // Asynchronous execution with a delay
        await runVibrateValues(speeds.map((speed) => speed * 100), vibrateFeatures)
      } catch (e) {
        console.error("Vibrate command failed:", e)
      }
    })

    const intervalDisplay = $('<div id="intiface-interval-display" style="margin-top: 10px;">Interval: N/A</div>')
    deviceDiv.append(intervalDisplay)

    try {
      // Initialize motors to 0 when connected
      await runVibrateValues(new Array(vibrateFeatureCount).fill(0), vibrateFeatures)
    } catch (e) {
      console.error("Initial vibrate command failed:", e)
    }
  }

  // Oscillate slider
  if (devMode || deviceSupportsOutput(buttplug.OutputType.Oscillate)) {
      const oscillateContainer = $('<div id="oscillate-controls"></div>')
      const oscillateSlider = $('<input type="range" min="0" max="100" value="0" id="oscillate-slider">')
      oscillateSlider.on("input", async () => {
        try {
          const rawValue = oscillateSlider.val()
          const cappedValue = applyMaxOscillate(rawValue)
          await runDevicePercent("Oscillate", cappedValue / 100)
        } catch (e) {
          // Don't worry about it, some devices don't support this.
        }
      })
      oscillateContainer.append("<span>Oscillate: </span>").append(oscillateSlider)
      
      const oscButtonsContainer = $('<div style="display: flex; gap: 5px; margin-top: 5px;"></div>')
      const stopOscillateBtn = $(`<div class="menu_button intiface-stop-oscillate-btn" style="flex: 1; ${isPatternsPaused ? 'display: none;' : ''}">Stop Oscillate</div>`)
      const resumeOscBtn = $(`<div class="menu_button intiface-resume-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Resume</div>`)
      const restartOscBtn = $(`<div class="menu_button intiface-restart-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Restart</div>`)
      
      stopOscillateBtn.on("click", async () => {
          patternGenerations.oscillate++
          togglePauseQueueAndLoops();

          if (oscillateIntervalId) {
              clearTimeout(oscillateIntervalId)
              oscillateIntervalId = null
              $("#intiface-oscillate-interval-display").text("Oscillate Interval: N/A")
          }
          
          oscillateSlider.val(0)
          try {
              await runDevicePercent("Oscillate", 0)
              updateStatus("Patterns paused. Oscillation stopped.")
          } catch (e) {
              console.error("Failed to stop oscillation manually:", e)
          }
      })
      
      resumeOscBtn.on("click", () => togglePauseQueueAndLoops())
      restartOscBtn.on("click", () => restartPatterns())

      oscButtonsContainer.append(stopOscillateBtn).append(resumeOscBtn).append(restartOscBtn)
      oscillateContainer.append(oscButtonsContainer)

      const oscillateIntervalDisplay = $(
        '<div id="intiface-oscillate-interval-display" style="margin-top: 10px;">Oscillate Interval: N/A</div>',
      )
      oscillateContainer.append(oscillateIntervalDisplay)
      deviceDiv.append(oscillateContainer)
  }

  if (devMode || deviceSupportsOutput(buttplug.OutputType.Constrict)) {
      const container = $('<div id="constrict-controls"></div>')
      const slider = $('<input type="range" min="0" max="100" value="0" id="constrict-slider">')
      slider.on("input", async () => {
        try {
          await runDevicePercent("Constrict", applyMaxConstrict(slider.val()) / 100)
        } catch (e) {
          updateStatus(`Constrict command failed: ${e.message}`, true)
        }
      })
      container.append("<span>Constrict: </span>").append(slider)

      const buttons = $('<div style="display: flex; gap: 5px; margin-top: 5px;"></div>')
      const stop = $(`<div class="menu_button intiface-stop-constrict-btn" style="flex: 1; ${isPatternsPaused ? 'display: none;' : ''}">Stop Constrict</div>`)
      const resume = $(`<div class="menu_button intiface-resume-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Resume</div>`)
      const restart = $(`<div class="menu_button intiface-restart-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Restart</div>`)
      stop.on("click", async () => {
        togglePauseQueueAndLoops()
        stopConstrictPattern()
        slider.val(0)
        try {
          await runDevicePercent("Constrict", 0)
          updateStatus("Patterns paused. Constriction stopped.")
        } catch (e) {
          updateStatus(`Failed to stop constriction: ${e.message}`, true)
        }
      })
      resume.on("click", () => togglePauseQueueAndLoops())
      restart.on("click", () => restartPatterns())
      buttons.append(stop).append(resume).append(restart)
      container.append(buttons)
      container.append('<div id="intiface-constrict-interval-display" style="margin-top: 10px;">Constrict Interval: N/A</div>')
      deviceDiv.append(container)
  }

  // Rotate slider
  if (devMode || deviceSupportsOutput(buttplug.OutputType.Rotate)) {
      const rotateContainer = $('<div id="rotate-controls"></div>')
      const rotateSlider = $('<input type="range" min="0" max="100" value="0" id="rotate-slider">')
      rotateSlider.on("input", async () => {
        try {
          const rawValue = rotateSlider.val()
          const cappedValue = applyMaxRotate(rawValue)
          await runRotate(cappedValue / 100)
        } catch (e) {
          // Don't worry about it, some devices don't support this.
        }
      })
      rotateContainer.append("<span>Rotate: </span>").append(rotateSlider)

      const rotButtonsContainer = $('<div style="display: flex; gap: 5px; margin-top: 5px;"></div>')
      const stopRotateBtn = $(`<div class="menu_button intiface-stop-rotate-btn" style="flex: 1; ${isPatternsPaused ? 'display: none;' : ''}">Stop Rotate</div>`)
      const resumeRotBtn = $(`<div class="menu_button intiface-resume-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Resume</div>`)
      const restartRotBtn = $(`<div class="menu_button intiface-restart-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Restart</div>`)

      stopRotateBtn.on("click", async () => {
          patternGenerations.rotate++
          togglePauseQueueAndLoops();

          if (rotateIntervalId) {
              clearTimeout(rotateIntervalId)
              rotateIntervalId = null
              $("#intiface-rotate-interval-display").text("Rotate Interval: N/A")
          }

          rotateSlider.val(0)
          try {
              await runRotate(0)
              updateStatus("Patterns paused. Rotation stopped.")
          } catch (e) {
              console.error("Failed to stop rotation manually:", e)
          }
      })

      resumeRotBtn.on("click", () => togglePauseQueueAndLoops())
      restartRotBtn.on("click", () => restartPatterns())

      rotButtonsContainer.append(stopRotateBtn).append(resumeRotBtn).append(restartRotBtn)
      rotateContainer.append(rotButtonsContainer)

      const rotateIntervalDisplay = $(
        '<div id="intiface-rotate-interval-display" style="margin-top: 10px;">Rotate Interval: N/A</div>',
      )
      rotateContainer.append(rotateIntervalDisplay)
      deviceDiv.append(rotateContainer)
  }

  // Linear Controls
  if (devMode || deviceSupportsOutput(buttplug.OutputType.HwPositionWithDuration)) {
      deviceDiv.append("<h4>Linear Controls</h4>")
      const startPosSlider = $('<input type="range" min="0" max="100" value="10" id="start-pos-slider">')
      const endPosSlider = $('<input type="range" min="0" max="100" value="90" id="end-pos-slider">')
      const durationInput = $('<input type="number" id="duration-input" class="text_pole" value="1000" style="width: 100%;">')
      
      const linButtonsContainer = $('<div style="display: flex; gap: 5px; margin-top: 5px;"></div>')
      const startStrokerBtn = $(`<div class="menu_button intiface-start-stroker-btn" style="flex: 1; ${isPatternsPaused ? 'display: none;' : ''}">Start Stroking</div>`)
      const stopStrokerBtn = $(`<div class="menu_button intiface-stop-stroker-btn" style="flex: 1; ${isPatternsPaused ? 'display: none;' : ''}">Stop Stroking</div>`)
      const resumeLinBtn = $(`<div class="menu_button intiface-resume-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Resume</div>`)
      const restartLinBtn = $(`<div class="menu_button intiface-restart-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Restart</div>`)

      deviceDiv.append("<div><span>Start Pos: </span></div>").append(startPosSlider)
      deviceDiv.append("<div><span>End Pos: </span></div>").append(endPosSlider)
      deviceDiv.append("<div><span>Duration (ms): </span></div>").append(durationInput)
      
      linButtonsContainer.append(startStrokerBtn).append(stopStrokerBtn).append(resumeLinBtn).append(restartLinBtn)
      deviceDiv.append(linButtonsContainer)

      let isAtStart = true

      startStrokerBtn.on("click", () => {
        if (strokerIntervalId) clearInterval(strokerIntervalId)
        const duration = Number.parseInt(durationInput.val(), 10) || 1000
        strokerIntervalId = setInterval(async () => {
          const targetPos = isAtStart ? endPosSlider.val() / 100 : startPosSlider.val() / 100
          try {
            await runLinear(targetPos, duration)
            isAtStart = !isAtStart
          } catch (e) {
            const errorMsg = `Manual Linear failed: ${e.message}`
            console.error(errorMsg, e)
            updateStatus(errorMsg, true)
          }
        }, duration)
      })

      stopStrokerBtn.on("click", () => {
        patternGenerations.linear++
        togglePauseQueueAndLoops();
        if (strokerIntervalId) {
          clearInterval(strokerIntervalId)
          strokerIntervalId = null
        }
      })
      
      resumeLinBtn.on("click", () => togglePauseQueueAndLoops())
      restartLinBtn.on("click", () => restartPatterns())
  }

  devicesEl.append(deviceDiv)
}

function handleDeviceRemoved() {
    chatAnalyzer?.invalidate("Device was removed.")
  updateStatus("Device removed")
  device = null
  $("#intiface-devices").empty()
  stopActions()
}

let strokerIntervalId = null
let vibrateIntervalId = null
let oscillateIntervalId = null
let constrictIntervalId = null
let constrictPatternGeneration = 0
let rotateIntervalId = null
const patternGenerations = { vibrate: 0, oscillate: 0, rotate: 0, linear: 0 }
let isStroking = false // To control the async stroking loop

async function rescanLastMessage() {
    updateStatus("Rescanning last message...")
    resetQueueState();

    const chat = document.querySelector('#chat');
    if (chat) {
        const messages = Array.from(chat.querySelectorAll('.mes'));
        if (messages.length > 0) {
            const lastMessageDiv = messages[messages.length - 1];
            messagePlaylist = [lastMessageDiv];
            currentPlaylistIndex = 0;
            processCurrentPlaylistMessage();
        }
    }
}

function startPlaylistFromElement(element) {
    resetQueueState();
    
    const chatContainer = document.querySelector('#chat');
    const allMessages = Array.from(chatContainer.querySelectorAll('.mes'));
    const startIndex = allMessages.indexOf(element);
    
    if (startIndex !== -1) {
        messagePlaylist = allMessages.slice(startIndex);
        currentPlaylistIndex = 0;
        processCurrentPlaylistMessage();
    }
}

function startPlaylistRange(startElement, endElement) {
    resetQueueState();
    
    const chatContainer = document.querySelector('#chat');
    const allMessages = Array.from(chatContainer.querySelectorAll('.mes'));
    const startIndex = allMessages.indexOf(startElement);
    const endIndex = allMessages.indexOf(endElement);
    
    if (startIndex !== -1 && endIndex !== -1) {
        const actualStart = Math.min(startIndex, endIndex);
        const actualEnd = Math.max(startIndex, endIndex);
        messagePlaylist = allMessages.slice(actualStart, actualEnd + 1);
        currentPlaylistIndex = 0;
        processCurrentPlaylistMessage();
    } else if (endIndex !== -1) {
        // Fallback if start element was lost from DOM
        messagePlaylist = allMessages.slice(endIndex, endIndex + 1);
        currentPlaylistIndex = 0;
        processCurrentPlaylistMessage();
    }
}

function processCurrentPlaylistMessage() {
    if (currentPlaylistIndex === -1) return; // aborted
    
    if (currentPlaylistIndex >= messagePlaylist.length) {
        // End of playlist
        if ($('#intiface-loop-pattern-checkbox').is(':checked') && client && client.connected && !isPatternsPaused) {
            const loopMode = $('input[name="intiface-loop-mode"]:checked').val();
            
            if (loopMode === 'playlist') {
                updateStatus("Looping playlist...");
                const loopInterval = parseInt($("#intiface-loop-interval-input").val()) || 1000;
                setTimeout(() => {
                    if ($('#intiface-loop-pattern-checkbox').is(':checked') && !isPatternsPaused) {
                        // Reset executed commands so we can run the matches again
                        executedCommands.clear(); 
                        currentPlaylistIndex = 0;
                        processCurrentPlaylistMessage();
                    }
                }, loopInterval);
            } else {
                // If it's last_message but we somehow reached the end (e.g. they clicked play on the last msg)
                // Let's just replay the last message
                updateStatus("Looping last message...");
                const loopInterval = parseInt($("#intiface-loop-interval-input").val()) || 1000;
                setTimeout(() => {
                    if ($('#intiface-loop-pattern-checkbox').is(':checked') && !isPatternsPaused) {
                        executedCommands.clear(); 
                        currentPlaylistIndex = messagePlaylist.length - 1; // Replay the very last one
                        processCurrentPlaylistMessage();
                    }
                }, loopInterval);
            }
        } else {
            updateStatus("Playlist finished.");
        }
        return;
    }
    
    const messageElement = messagePlaylist[currentPlaylistIndex];
    const textDiv = messageElement.querySelector('.mes_text');
    
    if (textDiv) {
        messageElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
        lastExecTime = Date.now();
        lastCommandIndex = 0;
        
        const nameDiv = messageElement.querySelector('.ch_name');
        const name = nameDiv ? nameDiv.textContent.trim() : "System";
        updateStatus(`Playing message ${currentPlaylistIndex + 1}/${messagePlaylist.length} (${name})`);
        
        processText(textDiv.textContent, textDiv);
    } else {
        // Skip empty/invalid messages
        moveToNextInPlaylist();
    }
}

async function moveToNextInPlaylist() {
    // Gap between messages
    await new Promise(r => setTimeout(r, 500));
    
    // Wait while paused
    while (isPatternsPaused) {
        await new Promise(r => setTimeout(r, 100));
    }
    
    // Safety check: if resetQueueState was called, currentPlaylistIndex is -1
    if (currentPlaylistIndex === -1) return;

    // Check if we should loop the LAST message only
    if ($('#intiface-loop-pattern-checkbox').is(':checked') && client && client.connected && !isPatternsPaused) {
        const loopMode = $('input[name="intiface-loop-mode"]:checked').val();
        
        // If we are on the very last message in the playlist, and mode is 'last_message'
        if (loopMode === 'last_message' && currentPlaylistIndex === messagePlaylist.length - 1) {
            updateStatus("Looping last message...");
            const loopInterval = parseInt($("#intiface-loop-interval-input").val()) || 1000;
            
            setTimeout(() => {
                if ($('#intiface-loop-pattern-checkbox').is(':checked') && !isPatternsPaused) {
                    executedCommands.clear(); 
                    // Do NOT increment currentPlaylistIndex, just replay it
                    processCurrentPlaylistMessage();
                }
            }, loopInterval);
            return;
        }
    }

    // CRITICAL FIX: Clear executed commands memory when moving to the next message!
    // Otherwise identical identical messages will have their commands ignored.
    executedCommands.clear();

    currentPlaylistIndex++;
    processCurrentPlaylistMessage();
}

// -------------------------------------------------------------------------
// DOM HIGHLIGHTING (CSS Custom Highlight API + Fallback)
// -------------------------------------------------------------------------

function createRangeFromIndices(element, startIndex, endIndex) {
    if (!element) return null;
    
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, null, false);
    let node;
    let currentOffset = 0;
    let startNode = null, startOffset = 0;
    let endNode = null, endOffset = 0;

    while (node = walker.nextNode()) {
        const nodeLength = node.nodeValue.length;
        
        // Check for start
        if (!startNode && currentOffset + nodeLength > startIndex) {
            startNode = node;
            startOffset = Math.max(0, startIndex - currentOffset);
        }
        
        // Check for end
        if (startNode && !endNode && currentOffset + nodeLength >= endIndex) {
            endNode = node;
            endOffset = Math.max(0, endIndex - currentOffset);
            break; 
        }
        
        currentOffset += nodeLength;
    }

    if (startNode && endNode) {
        const range = document.createRange();
        range.setStart(startNode, startOffset);
        range.setEnd(endNode, endOffset);
        return range;
    }
    return null;
}

function clearHighlights() {
    if (window.CSS && CSS.highlights) {
        CSS.highlights.delete('intiface-reading');
        CSS.highlights.delete('intiface-command');
    }
    // Remove DOM spans if any (fallback)
    const highlights = document.querySelectorAll('.intiface-command-highlight');
    highlights.forEach(el => {
        el.style.backgroundColor = 'transparent';
    });
}

function highlightCommand(element, startIndex, length) {
    if (!element) return;
    
    if (window.CSS && CSS.highlights) {
        // Use Highlight API
        const range = createRangeFromIndices(element, startIndex, startIndex + length);
        if (range) {
            // @ts-ignore
            const highlight = new Highlight(range);
            // @ts-ignore
            CSS.highlights.set('intiface-command', highlight);
            
            // Auto clear after 2 seconds
            setTimeout(() => {
                // We rely on the next command/reading to overwrite or clear if needed.
                // Or we can manually fade out by CSS transition if supported? Highlight API CSS support is limited.
                // For now, let it stick until next action to show "last triggered".
                // But user requested "yellow done THEN pink".
            }, 2000); 
        }
    } else {
        // Fallback: DOM manipulation
        const range = createRangeFromIndices(element, startIndex, startIndex + length);
        if (range) {
            try {
                const span = document.createElement('span');
                span.className = 'intiface-command-highlight';
                range.surroundContents(span);
                setTimeout(() => { 
                    span.style.backgroundColor = 'transparent'; 
                }, 2000);
            } catch (e) {
                console.warn("Intiface: Highlight failed (likely tag boundary issue)", e);
            }
        }
    }
}

function animateReading(element, start, end, duration) {
    // Only support Highlight API for reading animation
    if (!window.CSS || !CSS.highlights) {
        // Fallback: Just wait out the time without animation, respecting pause
        return new Promise(resolve => {
            const checkInterval = setInterval(() => {
                if (isPatternsPaused) return; // Wait
                clearInterval(checkInterval);
                resolve();
            }, 50);
            setTimeout(() => clearInterval(checkInterval) || resolve(), duration);
        });
    }
    
    if (duration < 50) return Promise.resolve();

    return new Promise(resolve => {
        // If there was an old resolver, call it to unblock previous await
        if (readingAnimationResolver) readingAnimationResolver();
        
        readingAnimationResolver = resolve;
        currentAnimationElapsed = 0;
        lastAnimationTimestamp = performance.now();
        isAnimationPaused = isPatternsPaused; // Inherit global pause state
        
        // Ensure previous reading highlight is cleared
        CSS.highlights.delete('intiface-reading');

        if (readingAnimationId) cancelAnimationFrame(readingAnimationId);

        function step(now) {
            if (!isAnimationPaused) {
                // Accumulate elapsed time only when not paused
                const delta = now - lastAnimationTimestamp;
                currentAnimationElapsed += delta;
            }
            lastAnimationTimestamp = now;

            if (currentAnimationElapsed >= duration) {
                // Done
                // @ts-ignore
                CSS.highlights.delete('intiface-reading');
                readingAnimationId = null;
                readingAnimationResolver = null;
                currentAnimationElapsed = 0;
                resolve();
                return;
            }
            
            const progress = currentAnimationElapsed / duration;
            const currentPos = Math.floor(start + (end - start) * progress);
            
            // Don't highlight if range is empty
            if (currentPos > start) {
                const range = createRangeFromIndices(element, start, currentPos);
                if (range) {
                    // @ts-ignore
                    const highlight = new Highlight(range);
                    // @ts-ignore
                    CSS.highlights.set('intiface-reading', highlight);
                }
            }
            
            // Keep looping until elapsed >= duration
            readingAnimationId = requestAnimationFrame(step);
        }
        
        readingAnimationId = requestAnimationFrame(step);
    });
}


// -------------------------------------------------------------------------
// NEW STREAMING & MULTI-COMMAND LOGIC
// -------------------------------------------------------------------------

const REGEX_PATTERNS = {
    LINEAR_PATTERN: /"LINEAR_PATTERN"\s*:\s*({)/gi,
    VIBRATE_ARRAY: /"VIBRATE"\s*:\s*(\[.*?\])/gi,
    VIBRATE_MULTI: /"VIBRATE"\s*:\s*({[^}]+})/gi,
    VIBRATE_SINGLE: /"VIBRATE"\s*:\s*(\d+)/gi,
    OSCILLATE_MULTI: /"OSCILLATE"\s*:\s*({[^}]+})/gi,
    OSCILLATE_SINGLE: /"OSCILLATE"\s*:\s*(\d+)/gi,
    CONSTRICT_MULTI: /"CONSTRICT"\s*:\s*({[^}]+})/gi,
    CONSTRICT_SINGLE: /"CONSTRICT"\s*:\s*(\d+)/gi,
    ROTATE_MULTI: /"ROTATE"\s*:\s*({[^}]+})/gi,
    ROTATE_SINGLE: /"ROTATE"\s*:\s*(\d+)/gi,
    LINEAR: /"LINEAR"\s*:\s*{\s*(?:")?start_position(?:")?\s*:\s*(\d+)\s*,\s*(?:")?end_position(?:")?\s*:\s*(\d+)\s*,\s*(?:")?duration(?:")?\s*:\s*(\d+)\s*}/gi,
    LINEAR_SPEED: /"LINEAR_SPEED"\s*:\s*{\s*(?:")?start_position(?:")?\s*:\s*(\d+)\s*,\s*(?:")?end_position(?:")?\s*:\s*(\d+)\s*,\s*(?:")?start_duration(?:")?\s*:\s*(\d+)\s*,\s*(?:")?end_duration(?:")?\s*:\s*(\d+)\s*,\s*(?:")?steps(?:")?\s*:\s*(\d+)\s*}/gi
};

function scanForLinearPattern(text) {
    const matches = [];
    const regex = REGEX_PATTERNS.LINEAR_PATTERN;
    regex.lastIndex = 0;
    
    let match;
    while ((match = regex.exec(text)) !== null) {
        const objectStartIndex = match.index + match[0].length - 1;
        let balance = 1;
        let objectEndIndex = -1;

        for (let i = objectStartIndex + 1; i < text.length; i++) {
            if (text[i] === "{") {
                balance++;
            } else if (text[i] === "}") {
                balance--;
            }
            if (balance === 0) {
                objectEndIndex = i;
                break;
            }
        }

        if (objectEndIndex !== -1) {
            const jsonString = text.substring(objectStartIndex, objectEndIndex + 1);
            matches.push({
                index: match.index,
                type: 'LINEAR_PATTERN',
                text: match[0] + '...}', // Approximate text for key
                length: (objectEndIndex + 1) - match.index, // Actual length
                fullJson: jsonString
            });
            regex.lastIndex = objectEndIndex + 1;
        }
    }
    return matches;
}

function processText(text, element) {
    if (!device) return;

    // Collect all potential matches
    let allMatches = [];

    // 1. Scan for LINEAR_PATTERN (complex)
    const linearPatterns = scanForLinearPattern(text);
    allMatches = allMatches.concat(linearPatterns);

    // 2. Scan for others
    for (const [type, regex] of Object.entries(REGEX_PATTERNS)) {
        if (type === 'LINEAR_PATTERN') continue;
        
        regex.lastIndex = 0; // Reset regex
        let match;
        while ((match = regex.exec(text)) !== null) {
            allMatches.push({
                index: match.index,
                type: type,
                text: match[0],
                length: match[0].length,
                captures: match
            });
        }
    }

    // 3. Sort by position
    allMatches.sort((a, b) => a.index - b.index);
    
    // Store for looping
    currentMessageMatches = allMatches;
    currentMessageElement = element;

    if (allMatches.length === 0) {
        if (!isPatternsPaused) {
            processQueue(); // Process trailing text and advance to next message
        }
        return;
    }

    // 4. Add new matches to Queue
    for (const match of allMatches) {
        const uniqueKey = `${match.index}-${match.text}`;
        
        if (!executedCommands.has(uniqueKey)) {
            console.log(`Intiface: Queuing command at index ${match.index}: ${match.type}`);
            executedCommands.add(uniqueKey);
            
            if (isPatternsPaused) continue;
            commandQueue.push({ ...match, element });
        }
    }
    
    if (!isPatternsPaused) {
        processQueue();
    }
}

async function processQueue() {
    if (isProcessingQueue || isPatternsPaused) return;
    isProcessingQueue = true;

    while (commandQueue.length > 0 && !isPatternsPaused) {
        const cmd = commandQueue[0];
        
        // --- DELAY LOGIC ---
        const distance = cmd.index - lastCommandIndex;
        // Reading speed logic
        const userSpeed = parseInt($("#intiface-reading-speed-input").val()) || 20;
        const readingSpeedMsPerChar = 1000 / userSpeed; 
        
        const calculatedDelay = Math.max(0, distance * readingSpeedMsPerChar);
        const now = Date.now();
        const timeSinceLastExec = now - lastExecTime;
        
        // Wait if simulated reading time hasn't passed
        if (lastExecTime > 0 && distance > 0 && timeSinceLastExec < calculatedDelay) {
            const waitTime = calculatedDelay - timeSinceLastExec;
            
            // Wait for reading animation to FINISH before executing command
            // Use currentMessageElement to handle DOM updates (e.g. Markdown rendering replacing the node)
            await animateReading(currentMessageElement, lastCommandIndex, cmd.index, waitTime);
        }
        
        // Note: The pause logic is now perfectly handled inside animateReading.
        // It will freeze and await until resumed. Once resolved, it means we reached the target index.

        // Check if a Restart triggered a full clear while we were awaiting
        if (commandQueue.length === 0 || commandQueue[0] !== cmd) {
             isProcessingQueue = false;
             return;
        }

        // --- EXECUTION ---
        commandQueue.shift(); // Remove from queue
        
        // Ensure reading highlight is cleared (just in case)
        if (window.CSS && CSS.highlights) {
            // @ts-ignore
            CSS.highlights.delete('intiface-reading');
        }

        // Use currentMessageElement to ensure we highlight the valid DOM node
        highlightCommand(currentMessageElement, cmd.index, cmd.length);
        await executeCommand(cmd);
        
        lastExecTime = Date.now();
        lastCommandIndex = cmd.index + cmd.length;
    }

    // Handle trailing text after the last command
    if (currentMessageElement) {
        const textContent = currentMessageElement.textContent;
        if (textContent) {
            const totalLength = textContent.length;
            const distance = totalLength - lastCommandIndex;
            
            if (distance > 0) {
                 const readingSpeed = parseInt($("#intiface-reading-speed-input").val()) || 20;
                 const readingSpeedMsPerChar = 1000 / readingSpeed; 
                 const calculatedDelay = Math.max(0, distance * readingSpeedMsPerChar);
                 
                 const now = Date.now();
                 const timeSinceLastExec = now - lastExecTime;
                 
                 if (lastExecTime > 0 && timeSinceLastExec < calculatedDelay) {
                     const waitTime = calculatedDelay - timeSinceLastExec;
                     if (waitTime < 5000) {
                        await animateReading(currentMessageElement, lastCommandIndex, totalLength, waitTime);
                     }
                 }
                 
                 lastExecTime = Date.now();
                 lastCommandIndex = totalLength;
            }
        }
    }
    
    if (isPatternsPaused) {
        isProcessingQueue = false;
        return;
    }
    
    isProcessingQueue = false;

    // If we've finished reading the message, move to the next in the playlist.
    moveToNextInPlaylist();
}


async function executeCommand(matchData) {
    // Stop previous actions when a new one triggers (Override behavior)
    // Exception: LINEAR_PATTERN handles its own stopping internally if valid
    stopActions();

    const { type, captures, fullJson } = matchData;

    try {
        switch (type) {
            case 'LINEAR_PATTERN':
                try {
                    const command = JSON.parse(fullJson);
                    handleLinearPattern(command);
                } catch (e) {
                    console.error("Failed to parse LINEAR_PATTERN JSON", e);
                }
                break;
            case 'VIBRATE_ARRAY':
                if (captures[1]) {
                    const speeds = JSON.parse(captures[1]);
                    handleArrayVibrate(speeds);
                }
                break;
            case 'VIBRATE_MULTI':
                if (captures[1]) {
                    const command = JSON.parse(captures[1]);
                    handleMultiVibrate(command);
                }
                break;
            case 'VIBRATE_SINGLE':
                if (captures[1]) {
                    const intensity = parseInt(captures[1], 10);
                    handleSingleVibrate(intensity);
                }
                break;
            case 'OSCILLATE_MULTI':
                if (captures[1]) {
                    const command = JSON.parse(captures[1]);
                    handleMultiOscillate(command);
                }
                break;
            case 'OSCILLATE_SINGLE':
                if (captures[1]) {
                    const intensity = parseInt(captures[1], 10);
                    handleSingleOscillate(intensity);
                }
                break;
            case 'CONSTRICT_MULTI':
                if (captures[1]) {
                    await handleMultiConstrict(JSON.parse(captures[1]));
                }
                break;
            case 'CONSTRICT_SINGLE':
                if (captures[1]) {
                    await handleSingleConstrict(parseInt(captures[1], 10));
                }
                break;
            case 'ROTATE_MULTI':
                if (captures[1]) {
                    const command = JSON.parse(captures[1]);
                    handleMultiRotate(command);
                }
                break;
            case 'ROTATE_SINGLE':
                if (captures[1]) {
                    const intensity = parseInt(captures[1], 10);
                    handleSingleRotate(intensity);
                }
                break;
            case 'LINEAR':
                if (captures.length === 4) {
                    const start = parseInt(captures[1], 10);
                    const end = parseInt(captures[2], 10);
                    const dur = parseInt(captures[3], 10);
                    handleLinear(start, end, dur);
                }
                break;
            case 'LINEAR_SPEED':
                 if (captures.length === 6) {
                    const startPos = parseInt(captures[1], 10);
                    const endPos = parseInt(captures[2], 10);
                    const startDur = parseInt(captures[3], 10);
                    const endDur = parseInt(captures[4], 10);
                    const steps = parseInt(captures[5], 10);
                    handleLinearSpeed(startPos, endPos, startDur, endDur, steps);
                }
                break;
        }
    } catch (e) {
        console.error(`Error executing command ${type}:`, e);
        updateStatus(`Command Error: ${e.message}`, true);
    }
}

// -------------------------------------------------------------------------
// PATTERN INTERPOLATION
// -------------------------------------------------------------------------

const INTERPOLATION_UPDATE_MS = 100
// The spline system is strictly diagonally dominant, so each sweep at least halves the error.
const SPLINE_SWEEPS = 40

// Second derivatives of a periodic cubic spline: the last point wraps around to the first.
// spans[i] is the time from point i to the next one.
function solvePeriodicSpline(points, spans) {
    const count = points.length
    const curves = new Array(count).fill(0)
    for (let sweep = 0; sweep < SPLINE_SWEEPS; sweep++) {
        for (let i = 0; i < count; i++) {
            const previous = (i + count - 1) % count
            const next = (i + 1) % count
            const slopeChange = (points[next] - points[i]) / spans[i] - (points[i] - points[previous]) / spans[previous]
            curves[i] = (6 * slopeChange - spans[previous] * curves[previous] - spans[i] * curves[next]) /
                (2 * (spans[previous] + spans[i]))
        }
    }
    return curves
}

// The last step leads back into the first one, unless the pattern ends there.
function getNextPatternStep(pattern, index, completedLoops, loopCount) {
    if (index + 1 < pattern.length) return pattern[index + 1]
    return loopCount && completedLoops + 1 >= loopCount ? undefined : pattern[0]
}

function getScalarLevels(value, applyMax) {
    return !isNaN(value) && value >= 0 && value <= 100 ? [applyMax(Number(value))] : null
}

function getVibrateLevels(step, motorCount) {
    if (!Array.isArray(step)) {
        const level = getScalarLevels(step, applyMaxVibrate)
        return level && new Array(Math.max(1, motorCount)).fill(level[0])
    }
    if (step.length === 0) return null
    return Array.from({ length: motorCount }, (_, motor) => {
        const index = Math.min(motor, step.length - 1)
        const intensity = Number.parseInt(step[index], 10)
        return applyMaxVibrate(isNaN(intensity) ? 0 : Math.max(0, Math.min(100, intensity)), index)
    })
}

// Builds the curve for one motor between pattern points `index` and `index + 1`.
function createSplineSegment(levels, spans, index, motor) {
    const points = levels.map((level) => level[motor])
    const curves = solvePeriodicSpline(points, spans)
    const next = (index + 1) % points.length
    return (t) => {
        const u = 1 - t
        return u * points[index] + t * points[next] +
            spans[index] ** 2 / 6 * ((u ** 3 - u) * curves[index] + (t ** 3 - t) * curves[next])
    }
}

function isInterpolated(mode) {
    return mode === "linear" || mode === "smooth"
}

// Remembers what an interpolated pattern last sent, so that unchanged points are merged.
function createPatternOutput(send) {
    let last = null
    const differs = (values) => !last || values.some((value, motor) => value !== last[motor])
    return {
        differs,
        forget() { last = null },
        async send(values) {
            if (!differs(values)) return
            last = values
            try {
                await send(values)
            } catch (e) {
                last = null
                throw e
            }
        },
    }
}

// Returns the values at a point (0 to 1) within one pattern step.
// Limits are re-read on every call, so a lowered intensity limit applies mid-ramp.
// `ceiling` is a full-intensity step, used to bound spline overshoot.
function createPatternRamp({ mode, pattern, intervals, index, nextStep, getLevels, ceiling = 100 }) {
    if (!isInterpolated(mode) || nextStep === undefined) return null
    const from = pattern[index]
    if (!getLevels(from) || !getLevels(nextStep)) return null

    let segments
    if (mode === "smooth") {
        const levels = pattern.map(getLevels)
        const spans = pattern.map((_, i) => Number(intervals[i % intervals.length]))
        if (!levels.every(Boolean) || !spans.every((span) => span > 0)) return null
        segments = levels[index].map((_, motor) => createSplineSegment(levels, spans, index, motor))
    }

    return (progress) => {
        const start = getLevels(from)
        const end = getLevels(nextStep)
        const limits = getLevels(ceiling)
        return start.map((value, motor) => {
            if (!segments) return Math.round(value + (end[motor] - value) * progress)
            const upper = Math.max(limits[motor], value, end[motor])
            return Math.round(Math.max(0, Math.min(upper, segments[motor](progress))))
        })
    }
}

// Waits out one pattern step, sending intermediate values when a ramp is given.
// Every timer goes through setTimer, so the existing stop paths cancel ramps too.
function schedulePatternStep({ interval, ramp, output, isCurrent, setTimer, next, onError }) {
    const samples = ramp ? Math.floor(interval / INTERPOLATION_UPDATE_MS) : 0
    if (samples < 2) {
        setTimer(setTimeout(next, interval))
        return
    }

    const spacing = interval / samples
    const startedAt = Date.now()
    const wait = (from) => {
        let sample = from
        // Points that would not change the output are folded into one longer wait.
        while (sample < samples && !output.differs(ramp(sample / samples))) sample++
        const elapsed = Date.now() - startedAt
        if (sample >= samples) {
            setTimer(setTimeout(next, Math.max(0, interval - elapsed)))
            return
        }
        setTimer(setTimeout(async () => {
            if (!isCurrent()) return
            try {
                await output.send(ramp(sample / samples))
            } catch (e) {
                if (isCurrent()) onError(e)
                return
            }
            if (!isCurrent()) return
            // Skip samples that a slow device has already missed instead of bursting them.
            wait(Math.max(sample + 1, Math.floor((Date.now() - startedAt) / spacing) + 1))
        }, Math.max(0, sample * spacing - elapsed)))
    }
    wait(1)
}

// -------------------------------------------------------------------------
// COMMAND HANDLERS
// -------------------------------------------------------------------------

function handleLinearPattern(command) {
    const generation = ++patternGenerations.linear
    const segments = command.segments
    const repeat = command.repeat === true

    if (Array.isArray(segments) && segments.length > 0) {
        let segmentIndex = 0
        let loopIndex = 0
        let durationIndex = 0
        let isAtStart = true

        const executeSegment = async () => {
        if (generation !== patternGenerations.linear) return
        if (segmentIndex >= segments.length) {
            if (repeat) {
            segmentIndex = 0
            loopIndex = 0
            durationIndex = 0
            updateStatus("Repeating pattern...")
            strokerIntervalId = setTimeout(executeSegment, 100)
            return
            }
            updateStatus("All segments finished.")
            if (strokerIntervalId) clearTimeout(strokerIntervalId)
            strokerIntervalId = null
            return
        }

        const segment = segments[segmentIndex]
        // Positions are clamped to 0-100 and durations to MIN..MAX ms.
        // "loop" is intentionally left as requested (no upper cap).
        const startPos = clampLinearPosition(segment.start)
        const endPos = clampLinearPosition(segment.end)
        const durations = Array.isArray(segment.durations) ? segment.durations.map(clampLinearDuration) : []
        const loopCount = Math.max(1, Number.parseInt(segment.loop, 10) || 1)

        if (isNaN(startPos) || isNaN(endPos) || durations.length === 0) {
            segmentIndex++
            executeSegment()
            return
        }

        if (durationIndex >= durations.length) {
            durationIndex = 0
            loopIndex++
        }

        if (loopIndex >= loopCount) {
            segmentIndex++
            loopIndex = 0
            durationIndex = 0
            executeSegment()
            return
        }

        const duration = durations[durationIndex]
        const targetPos = isAtStart ? endPos : startPos

        $("#start-pos-slider").val(startPos).trigger("input")
        $("#end-pos-slider").val(endPos).trigger("input")
        $("#duration-input").val(duration).trigger("input")
        updateStatus(
            `Segment ${segmentIndex + 1}, Loop ${loopIndex + 1}: Stroking to ${targetPos}% over ${duration}ms`,
        )

        try {
            await runLinear(targetPos / 100, duration)
            if (generation !== patternGenerations.linear) return
            isAtStart = !isAtStart
            durationIndex++
            if (strokerIntervalId) clearTimeout(strokerIntervalId)
            strokerIntervalId = setTimeout(executeSegment, duration)
        } catch (e) {
            if (generation !== patternGenerations.linear) return
            const errorMsg = `Segment ${segmentIndex + 1} failed: ${e.message}`
            console.error(errorMsg, e)
            updateStatus(errorMsg, true)
            if (strokerIntervalId) clearTimeout(strokerIntervalId)

            // Skip to the next segment after a failure
            segmentIndex++
            loopIndex = 0
            durationIndex = 0
            strokerIntervalId = setTimeout(executeSegment, 500) // Wait 0.5s before trying next segment
        }
        }
        executeSegment()
    }
}

async function handleArrayVibrate(speeds) {
    if (Array.isArray(speeds)) {
    const normalizedSpeeds = speeds.map((s, index) => {
        const intensity = Number.parseInt(s, 10)
        const clamped = isNaN(intensity) ? 0 : Math.max(0, Math.min(100, intensity))
        return applyMaxVibrate(clamped, index)
    })

    // Update sliders on UI
    normalizedSpeeds.forEach((speed, index) => {
        $(`#vibrate-slider-${index}`).val(speed)
    })

    await runVibrateValues(normalizedSpeeds)
    updateStatus(`Vibrating with pattern: [${normalizedSpeeds.join(", ")}]%`)
    }
}

async function handleMultiVibrate(command) {
    if (command.pattern && Array.isArray(command.pattern) && command.interval) {
        const generation = ++patternGenerations.vibrate
        const pattern = command.pattern
        const intervals = Array.isArray(command.interval) ? command.interval : [command.interval]
        const loopCount = command.loop
        const motorCount = Math.max(0, ...pattern.filter(Array.isArray).map((step) => step.length))
        const getLevels = (step) => getVibrateLevels(step, motorCount)
        const sendLevels = async (values) => {
          if (motorCount) {
            values.forEach((speed, index) => $(`#vibrate-slider-${index}`).val(speed))
            await runVibrateValues(values)
          } else {
            $(".vibrate-slider").val(values[0])
            await runDevicePercent("Vibrate", values[0] / 100)
          }
        }
        const output = createPatternOutput(sendLevels)
        const reportFailure = (e) => updateStatus(`Vibration pattern failed: ${e.message}`, true)
        let patternIndex = 0
        let currentLoop = 0

        const executeVibration = async () => {
          if (generation !== patternGenerations.vibrate) return
          if (patternIndex >= pattern.length) {
            patternIndex = 0
            currentLoop++
            if (loopCount && currentLoop >= loopCount) {
              if (vibrateIntervalId) clearTimeout(vibrateIntervalId)
              vibrateIntervalId = null
              await runDevicePercent("Vibrate", 0)
              updateStatus("Vibration pattern finished")
              $("#intiface-interval-display").text("Interval: N/A")
              return
            }
          }
          const patternStep = pattern[patternIndex]
          const point = isInterpolated(command.interpolate) && getLevels(patternStep)?.map(Math.round)
          if (point) {
            await output.send(point)
            updateStatus(`Vibrating with pattern: [${point.join(", ")}]%`)
          } else if (Array.isArray(patternStep)) {
            // It's an array of speeds for multiple motors
            const normalizedSpeeds = patternStep.map((s, index) => {
              const intensity = Number.parseInt(s, 10)
              const clamped = isNaN(intensity) ? 0 : Math.max(0, Math.min(100, intensity))
              return applyMaxVibrate(clamped, index)
            })

            // Update sliders on UI
            normalizedSpeeds.forEach((speed, index) => {
              $(`#vibrate-slider-${index}`).val(speed)
            })

            await runVibrateValues(normalizedSpeeds)
            updateStatus(`Vibrating with pattern: [${normalizedSpeeds.join(", ")}]%`)
          } else {
            // It's a single intensity for all motors (backward compatibility)
            const intensity = patternStep
            if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
              const cappedIntensity = applyMaxVibrate(intensity, 0)
              $(".vibrate-slider").val(cappedIntensity)
              await runDevicePercent("Vibrate", cappedIntensity / 100)
              updateStatus(`Vibrating at ${cappedIntensity}% (Pattern)`)
            }
          }
          if (generation !== patternGenerations.vibrate) return
          const currentInterval = intervals[patternIndex % intervals.length]
          $("#intiface-interval-display").text(`Interval: ${currentInterval}ms`)
          const ramp = createPatternRamp({
            mode: command.interpolate,
            pattern,
            intervals,
            index: patternIndex,
            nextStep: getNextPatternStep(pattern, patternIndex, currentLoop, loopCount),
            getLevels,
            ceiling: motorCount ? new Array(motorCount).fill(100) : 100,
          })
          patternIndex++
          if (vibrateIntervalId) clearTimeout(vibrateIntervalId)
          schedulePatternStep({
            interval: currentInterval,
            ramp,
            output,
            isCurrent: () => generation === patternGenerations.vibrate,
            setTimer: (id) => { vibrateIntervalId = id },
            next: () => executeVibration().catch(reportFailure),
            onError: reportFailure,
          })
        }
        await executeVibration()
      }
}

async function handleSingleVibrate(intensity) {
    if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
      const cappedIntensity = applyMaxVibrate(intensity, 0)
      $(".vibrate-slider").val(cappedIntensity)
      try {
        await runDevicePercent("Vibrate", cappedIntensity / 100)
        updateStatus(`Vibrating at ${cappedIntensity}%`)
      } catch (e) {
        updateStatus(`Vibrate command failed: ${e.message}`, true)
      }
    }
}

async function handleMultiOscillate(command) {
    if (command.pattern && Array.isArray(command.pattern) && command.interval) {
        const generation = ++patternGenerations.oscillate
        const pattern = command.pattern
        const intervals = Array.isArray(command.interval) ? command.interval : [command.interval]
        const loopCount = command.loop
        const getLevels = (step) => getScalarLevels(step, applyMaxOscillate)
        // No slider "input" event here: its handler would send every sample twice.
        const sendLevels = async ([value]) => {
          $("#oscillate-slider").val(value)
          try {
            await runDevicePercent("Oscillate", value / 100)
          } catch (e) {
            output.forget() // Let the next point retry.
          }
        }
        const output = createPatternOutput(sendLevels)
        let patternIndex = 0
        let currentLoop = 0

        const executeOscillation = async () => {
          if (generation !== patternGenerations.oscillate) return
          if (patternIndex >= pattern.length) {
            patternIndex = 0
            currentLoop++
            if (loopCount && currentLoop >= loopCount) {
              if (oscillateIntervalId) clearTimeout(oscillateIntervalId)
              oscillateIntervalId = null
              try {
                await runDevicePercent("Oscillate", 0)
              } catch (e) {
                /* Ignore */
              }
              updateStatus("Oscillation pattern finished")
              $("#intiface-oscillate-interval-display").text("Oscillate Interval: N/A")
              return
            }
          }
          const intensity = pattern[patternIndex]
          const point = isInterpolated(command.interpolate) && getLevels(intensity)?.map(Math.round)
          if (point) {
            await output.send(point)
            updateStatus(`Oscillating at ${point[0]}% (Pattern)`)
          } else if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
            const cappedIntensity = applyMaxOscillate(intensity)
            $("#oscillate-slider").val(cappedIntensity).trigger("input")
            try {
              await runDevicePercent("Oscillate", cappedIntensity / 100)
            } catch (e) {
              /* Ignore */
            }
            updateStatus(`Oscillating at ${cappedIntensity}% (Pattern)`)
          }
          if (generation !== patternGenerations.oscillate) return
          const currentInterval = intervals[patternIndex % intervals.length]
          $("#intiface-oscillate-interval-display").text(`Oscillate Interval: ${currentInterval}ms`)
          const ramp = createPatternRamp({
            mode: command.interpolate,
            pattern,
            intervals,
            index: patternIndex,
            nextStep: getNextPatternStep(pattern, patternIndex, currentLoop, loopCount),
            getLevels,
          })
          patternIndex++
          if (oscillateIntervalId) clearTimeout(oscillateIntervalId)
          schedulePatternStep({
            interval: currentInterval,
            ramp,
            output,
            isCurrent: () => generation === patternGenerations.oscillate,
            setTimer: (id) => { oscillateIntervalId = id },
            next: executeOscillation,
            onError: (e) => updateStatus(`Oscillation pattern failed: ${e.message}`, true),
          })
        }
        executeOscillation()
      }
}

async function handleMultiRotate(command) {
    if (command.pattern && Array.isArray(command.pattern) && command.interval) {
        const generation = ++patternGenerations.rotate
        const pattern = command.pattern
        const intervals = Array.isArray(command.interval) ? command.interval : [command.interval]
        const loopCount = command.loop
        const clockwise = command.clockwise !== false
        const getLevels = (step) => getScalarLevels(step, applyMaxRotate)
        const sendLevels = async ([value]) => {
          $("#rotate-slider").val(value)
          try {
            await runRotate(value / 100, clockwise)
          } catch (e) {
            output.forget() // Let the next point retry.
          }
        }
        const output = createPatternOutput(sendLevels)
        let patternIndex = 0
        let currentLoop = 0

        const executeRotation = async () => {
          if (generation !== patternGenerations.rotate) return
          if (patternIndex >= pattern.length) {
            patternIndex = 0
            currentLoop++
            if (loopCount && currentLoop >= loopCount) {
              if (rotateIntervalId) clearTimeout(rotateIntervalId)
              rotateIntervalId = null
              try {
                await runRotate(0, clockwise)
              } catch (e) {
                /* Ignore */
              }
              updateStatus("Rotation pattern finished")
              $("#intiface-rotate-interval-display").text("Rotate Interval: N/A")
              return
            }
          }
          const intensity = pattern[patternIndex]
          const point = isInterpolated(command.interpolate) && getLevels(intensity)?.map(Math.round)
          if (point) {
            await output.send(point)
            updateStatus(`Rotating at ${point[0]}% (Pattern)`)
          } else if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
            const cappedIntensity = applyMaxRotate(intensity)
            $("#rotate-slider").val(cappedIntensity).trigger("input")
            try {
              await runRotate(cappedIntensity / 100, clockwise)
            } catch (e) {
              /* Ignore */
            }
            updateStatus(`Rotating at ${cappedIntensity}% (Pattern)`)
          }
          if (generation !== patternGenerations.rotate) return
          const currentInterval = intervals[patternIndex % intervals.length]
          $("#intiface-rotate-interval-display").text(`Rotate Interval: ${currentInterval}ms`)
          const ramp = createPatternRamp({
            mode: command.interpolate,
            pattern,
            intervals,
            index: patternIndex,
            nextStep: getNextPatternStep(pattern, patternIndex, currentLoop, loopCount),
            getLevels,
          })
          patternIndex++
          if (rotateIntervalId) clearTimeout(rotateIntervalId)
          schedulePatternStep({
            interval: currentInterval,
            ramp,
            output,
            isCurrent: () => generation === patternGenerations.rotate,
            setTimer: (id) => { rotateIntervalId = id },
            next: executeRotation,
            onError: (e) => updateStatus(`Rotation pattern failed: ${e.message}`, true),
          })
        }
        executeRotation()
      }
}

async function handleSingleRotate(intensity, clockwise = true) {
    if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
      const cappedIntensity = applyMaxRotate(intensity)
      $("#rotate-slider").val(cappedIntensity).trigger("input")
      try {
        await runRotate(cappedIntensity / 100, clockwise)
        updateStatus(`Rotating at ${cappedIntensity}%`)
      } catch (e) {
        // Don't worry about it, some devices don't support this.
      }
    }
}

async function handleSingleOscillate(intensity) {
    if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
      const cappedIntensity = applyMaxOscillate(intensity)
      $("#oscillate-slider").val(cappedIntensity).trigger("input")
      try {
        await runDevicePercent("Oscillate", cappedIntensity / 100)
        updateStatus(`Oscillating at ${cappedIntensity}%`)
      } catch (e) {
        // Don't worry about it, some devices don't support this.
      }
    }
}

function stopConstrictPattern() {
    constrictPatternGeneration++
    if (constrictIntervalId) clearTimeout(constrictIntervalId)
    constrictIntervalId = null
    $("#intiface-constrict-interval-display").text("Constrict Interval: N/A")
}

async function handleSingleConstrict(intensity) {
    if (!Number.isFinite(intensity) || intensity < 0 || intensity > 100) {
        throw new Error("Constrict intensity must be between 0 and 100.")
    }
    const cappedIntensity = applyMaxConstrict(intensity)
    $("#constrict-slider").val(cappedIntensity)
    await runDevicePercent("Constrict", cappedIntensity / 100)
    updateStatus(`Constricting at ${cappedIntensity}%`)
}

async function handleMultiConstrict(command) {
    if (!Array.isArray(command.pattern) || !command.pattern.length ||
        command.pattern.some((value) => typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100)) {
        throw new Error("Constrict pattern must contain intensities between 0 and 100.")
    }
    const intervals = Array.isArray(command.interval) ? command.interval : [command.interval]
    if (!intervals.length || intervals.some((value) => !Number.isInteger(value) || value < 1 || value > 86400000) ||
        (command.loop !== undefined && (!Number.isSafeInteger(command.loop) || command.loop < 1))) {
        throw new Error("Constrict pattern requires valid intervals and loop count.")
    }
    stopConstrictPattern()
    const generation = constrictPatternGeneration
    let index = 0
    let loops = 0
    const getLevels = (value) => getScalarLevels(value, applyMaxConstrict)
    const sendLevels = async ([value]) => {
        $("#constrict-slider").val(value)
        await runDevicePercent("Constrict", value / 100)
    }
    const output = createPatternOutput(sendLevels)
    const reportFailure = (e) => updateStatus(`Constrict pattern failed: ${e.message}`, true)
    const step = async () => {
        if (generation !== constrictPatternGeneration) return
        if (index >= command.pattern.length) {
            index = 0
            loops++
            if (command.loop !== undefined && loops >= command.loop) {
                await handleSingleConstrict(0)
                if (generation === constrictPatternGeneration) {
                    $("#intiface-constrict-interval-display").text("Constrict Interval: N/A")
                    updateStatus("Constriction pattern finished")
                }
                return
            }
        }
        const point = isInterpolated(command.interpolate) && getLevels(command.pattern[index])?.map(Math.round)
        if (point) {
            await output.send(point)
            updateStatus(`Constricting at ${point[0]}%`)
        } else {
            await handleSingleConstrict(command.pattern[index])
        }
        if (generation !== constrictPatternGeneration) return
        const interval = intervals[index % intervals.length]
        $("#intiface-constrict-interval-display").text(`Constrict Interval: ${interval}ms`)
        const ramp = createPatternRamp({
            mode: command.interpolate,
            pattern: command.pattern,
            intervals,
            index,
            nextStep: getNextPatternStep(command.pattern, index, loops, command.loop),
            getLevels,
        })
        index++
        schedulePatternStep({
            interval,
            ramp,
            output,
            isCurrent: () => generation === constrictPatternGeneration,
            setTimer: (id) => { constrictIntervalId = id },
            next: () => step().catch(reportFailure),
            onError: reportFailure,
        })
    }
    await step()
}

function handleLinear(startPos, endPos, duration) {
    startPos = clampLinearPosition(startPos)
    endPos = clampLinearPosition(endPos)
    duration = clampLinearDuration(duration)
    if (!isNaN(startPos) && !isNaN(endPos)) {
      updateStatus(`Linear command received: ${startPos}-${endPos}% over ${duration}ms`)
      $("#start-pos-slider").val(startPos).trigger("input")
      $("#end-pos-slider").val(endPos).trigger("input")
      $("#duration-input").val(duration).trigger("input")

      let isAtStart = true
      const move = () =>
        runLinear(isAtStart ? endPos / 100 : startPos / 100, duration).catch((e) => {
          const errorMsg = `Linear command failed: ${e.message}`
          console.error(errorMsg, e)
          updateStatus(errorMsg, true)
        })
      move()
      isAtStart = !isAtStart
      strokerIntervalId = setInterval(() => {
        move()
        isAtStart = !isAtStart
      }, duration)
    }
}

function handleLinearSpeed(startPos, endPos, startDur, endDur, steps) {
    startPos = clampLinearPosition(startPos)
    endPos = clampLinearPosition(endPos)
    startDur = clampLinearDuration(startDur)
    endDur = clampLinearDuration(endDur)
    steps = Number.parseInt(steps, 10)
    if (!isNaN(startPos) && !isNaN(endPos) && !isNaN(steps) && steps > 1) {
      $("#start-pos-slider").val(startPos).trigger("input")
      $("#end-pos-slider").val(endPos).trigger("input")

      let isAtStart = true
      let currentStep = 0
      isStroking = true

      const strokerLoop = async () => {
        if (!isStroking) return
        const progress = currentStep / (steps - 1)
        const duration = Math.round(startDur + (endDur - startDur) * progress)
        $("#duration-input").val(duration).trigger("input")
        updateStatus(`Stroking. Duration: ${duration}ms`)
        const targetPos = isAtStart ? endPos / 100 : startPos / 100
        try {
          await runLinear(targetPos, duration)
          await new Promise((resolve) => setTimeout(resolve, duration))
          isAtStart = !isAtStart
          currentStep++
          if (currentStep >= steps) currentStep = 0
          strokerLoop()
        } catch (e) {
          const errorMsg = `Linear Speed command failed: ${e.message}`
          console.error(errorMsg, e)
          updateStatus(errorMsg, true)
          isStroking = false
        }
      }
      strokerLoop()
    }
}

async function executeDeviceToolCommand(operation, args) {
    switch (operation) {
        case "connect":
            await connect(args.server_address)
            return
        case "scan":
            await client.startScanning()
            updateStatus("Scanning for devices...")
            return
        case "vibrate":
            if (args.pattern !== undefined) {
                await handleMultiVibrate(args)
            } else if (args.motors !== undefined) {
                await handleArrayVibrate(args.motors)
            } else {
                await handleSingleVibrate(Number(args.intensity))
            }
            return
        case "oscillate":
            if (args.pattern !== undefined) {
                await handleMultiOscillate(args)
            } else {
                await handleSingleOscillate(Number(args.intensity))
            }
            return
        case "constrict":
            if (args.pattern !== undefined) {
                await handleMultiConstrict(args)
            } else {
                await handleSingleConstrict(args.intensity)
            }
            return
        case "rotate":
            if (args.pattern !== undefined) {
                await handleMultiRotate(args)
            } else {
                await handleSingleRotate(Number(args.intensity), args.clockwise !== false)
            }
            return
        case "linear":
            handleLinear(Number(args.start_position), Number(args.end_position), Number(args.duration))
            return
        case "linear_speed":
            handleLinearSpeed(
                Number(args.start_position),
                Number(args.end_position),
                Number(args.start_duration),
                Number(args.end_duration),
                Number(args.steps),
            )
            return
        case "linear_pattern":
            handleLinearPattern(args)
            return
    }
}

function isAnalysisEnabled() {
    return localStorage.getItem("intiface-control-mode") === "analysis"
}

function supportsDeviceOperation(operation) {
    if (operation === "vibrate") return deviceSupportsOutput(buttplug.OutputType.Vibrate)
    if (operation === "oscillate") return deviceSupportsOutput(buttplug.OutputType.Oscillate)
    if (operation === "constrict") return deviceSupportsOutput(buttplug.OutputType.Constrict)
    if (operation === "rotate") return deviceSupportsOutput(buttplug.OutputType.Rotate)
    return deviceSupportsOutput(buttplug.OutputType.HwPositionWithDuration)
}

const deviceAction = createIntifaceDeviceAction({
    minimumDuration: MIN_LINEAR_DURATION_MS,
    maximumDuration: MAX_LINEAR_DURATION_MS,
    isAvailable: () => Boolean(client?.connected && device),
    isConnected: () => Boolean(client?.connected),
    supports: supportsDeviceOperation,
    stopActions,
    stopAll: stopAllNow,
    execute: executeDeviceToolCommand,
})

async function executeAnalysisDeviceCommand(command, isCurrent) {
    if (command.operation !== "stop") {
        validateIntifaceArguments(command, MIN_LINEAR_DURATION_MS, MAX_LINEAR_DURATION_MS)
        stopActions()
        await client.stopAllDevices()
        if (!isCurrent()) return false
    }
    await deviceAction(command)
    return true
}

function registerIntifaceFunctionTool() {
    registerIntifaceDeviceTool({
        getContext,
        minimumDuration: MIN_LINEAR_DURATION_MS,
        maximumDuration: MAX_LINEAR_DURATION_MS,
        shouldRegister: () => !isAnalysisEnabled(),
        action: (args) => {
            if (isAnalysisEnabled()) throw new Error("Intiface is configured for chat analysis, not character tool calling.")
            chatAnalyzer?.invalidate()
            return deviceAction(args)
        },
        logName: NAME,
    })
}

registerIntifaceFunctionTool()

// -------------------------------------------------------------------------
// INITIALIZATION
// -------------------------------------------------------------------------

async function toggleConnection() {
  if (client.connected) {
    await disconnect()
  } else {
    try {
      await connect()
    } catch (e) {
      console.error(`${NAME}: Connection failed.`, e)
    }
  }
}

// Dynamically load the buttplug.js library
function loadScript(url) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script")
    script.src = url
    script.onload = resolve
    script.onerror = reject
    document.head.appendChild(script)
  })
}

function initObserver() {
    const chatContainer = document.querySelector('#chat');
    if (!chatContainer) {
        setTimeout(initObserver, 1000); // Retry
        return;
    }

    if (chatObserver) chatObserver.disconnect();

    const injectPlayButtons = () => {
        const messages = chatContainer.querySelectorAll('.mes');
        messages.forEach(mes => {
            const buttonsContainer = mes.querySelector('.mes_buttons');
            if (buttonsContainer && !buttonsContainer.querySelector('.intiface-play-msg-btn')) {
                const playBtn = document.createElement('div');
                playBtn.className = 'mes_button intiface-play-msg-btn';
                playBtn.title = 'Play Intiface from here to end';
                playBtn.innerHTML = '<i class="fa-solid fa-play"></i>';
                playBtn.style.cursor = 'pointer';
                playBtn.style.opacity = '0.5';
                
                playBtn.addEventListener('mouseenter', () => playBtn.style.opacity = '1');
                playBtn.addEventListener('mouseleave', () => playBtn.style.opacity = '0.5');
                
                playBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    startPlaylistFromElement(mes);
                });

                const startBtn = document.createElement('div');
                startBtn.className = 'mes_button intiface-start-range-btn';
                startBtn.title = 'Set Intiface Playlist Start';
                startBtn.innerHTML = '<i class="fa-solid fa-flag"></i>';
                startBtn.style.cursor = 'pointer';
                
                if (customPlaylistStartElement === mes) {
                    startBtn.style.color = 'var(--intiface-command-color, #ff69b4)';
                    startBtn.style.opacity = '1';
                } else {
                    startBtn.style.opacity = '0.5';
                }
                
                startBtn.addEventListener('mouseenter', () => startBtn.style.opacity = '1');
                startBtn.addEventListener('mouseleave', () => {
                    if (customPlaylistStartElement !== mes) {
                        startBtn.style.opacity = '0.5';
                    }
                });
                
                startBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    document.querySelectorAll('.intiface-start-range-btn').forEach(btn => {
                        // @ts-ignore
                        btn.style.color = '';
                        // @ts-ignore
                        btn.style.opacity = '0.5';
                    });
                    
                    if (customPlaylistStartElement === mes) {
                        customPlaylistStartElement = null;
                    } else {
                        customPlaylistStartElement = mes;
                        startBtn.style.color = 'var(--intiface-command-color, #ff69b4)';
                        startBtn.style.opacity = '1';
                    }
                });

                const playRangeBtn = document.createElement('div');
                playRangeBtn.className = 'mes_button intiface-play-range-btn';
                playRangeBtn.title = 'Play Intiface from Start to Here';
                playRangeBtn.innerHTML = '<i class="fa-solid fa-flag-checkered"></i>';
                playRangeBtn.style.cursor = 'pointer';
                playRangeBtn.style.opacity = '0.5';
                
                playRangeBtn.addEventListener('mouseenter', () => playRangeBtn.style.opacity = '1');
                playRangeBtn.addEventListener('mouseleave', () => playRangeBtn.style.opacity = '0.5');
                
                playRangeBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (!customPlaylistStartElement) {
                        startPlaylistRange(mes, mes);
                    } else {
                        startPlaylistRange(customPlaylistStartElement, mes);
                    }
                });
                
                // Add to the beginning of the buttons in reverse order to appear as:
                // [Start Flag] [End/Play Flag] [Play to End]
                buttonsContainer.insertBefore(playBtn, buttonsContainer.firstChild);
                buttonsContainer.insertBefore(playRangeBtn, buttonsContainer.firstChild);
                buttonsContainer.insertBefore(startBtn, buttonsContainer.firstChild);
            }
        });
    };

    chatObserver = new MutationObserver((mutations) => {
        const messages = chatContainer.querySelectorAll('.mes');
        if (messages.length === 0) return;
        
        injectPlayButtons();
        if (isAnalysisEnabled()) return;
        
        // If the user manually triggered a custom playlist, DO NOT interrupt it when new text streams in!
        // The streaming text will still visually update, but we shouldn't hijack currentPlaylistIndex 
        // if they are actively playing back a previous segment.
        if (currentPlaylistIndex !== -1 && messagePlaylist.length > 1) {
            return; // We are in the middle of a multi-message playlist playback, ignore DOM mutations
        }

        const lastMessageDiv = messages[messages.length - 1];
        const textDiv = lastMessageDiv.querySelector('.mes_text');
        
        // Determine what to track to know if the message has genuinely changed
        // We track the index to know if a NEW message started
        const msgIndex = messages.length - 1;
        const currentMsgId = `msg-${msgIndex}`;

        if (currentMsgId !== lastMessageId) {
            // A completely new message block has appeared!
            lastMessageId = currentMsgId;
            
            // Only interrupt if the user isn't in a custom playlist
            resetQueueState();
            messagePlaylist = [lastMessageDiv];
            currentPlaylistIndex = 0;
            processCurrentPlaylistMessage();
        } else {
            // Streaming update: The same message is getting longer.
            // DO NOT reset queue! Just call processText again to pick up the NEW regex matches.
            if (currentPlaylistIndex !== -1 && messagePlaylist.length === 1) {
                const textDiv = messagePlaylist[0].querySelector('.mes_text');
                if (textDiv) {
                    processText(textDiv.textContent, textDiv);
                }
            }
        }
    });

    chatObserver.observe(chatContainer, { 
        childList: true, 
        subtree: true, 
        characterData: true 
    });
    
    console.log("Intiface Plugin: Chat observer initialized.");
    
    // Initial injection for existing messages on load
    injectPlayButtons();
}

$(async () => {
  try {
    if (!localStorage.getItem("intifaceDisclaimerShown")) {
      alert(
        "This is a free plugin. If you paid for it, please request a refund immediately.\nIf you have questions about the plugin, you can contact the author.",
      )
      localStorage.setItem("intifaceDisclaimerShown", "true")
    }
    await loadScript(BUTTPLUG_CDN_URL)
    // @ts-ignore
    buttplug = window.buttplug
    client = new buttplug.ButtplugClient("SillyTavern Intiface Client") // Initial client

    // Connector is now created dynamically in connect()

    const template = await renderExtensionTemplateAsync(`third-party/${extensionName}`, "settings")
    const extensionSettings = $("#extensions_settings2")
    if (extensionSettings.length) {
      extensionSettings.append(template)
    } else {
      $("#extensions-settings-button").after(template)
    }

    $("#intiface-connect-action-button").on("click", toggleConnection)
    $("#intiface-start-timer-button").on("click", startTimer)
    $("#intiface-pause-timer-button").on("click", togglePauseTimer)
    $("#intiface-rescan-button").on("click", rescanLastMessage)
    $("#intiface-stop-all-button").on("click", stopAllNow)

    $("#intiface-control-mode").val(isAnalysisEnabled() ? "analysis" : "tool")
    const savedInstructions = localStorage.getItem("intiface-analysis-instructions")
    const analysisInstructions = resolveAnalysisInstructions(savedInstructions)
    if (savedInstructions !== null && savedInstructions !== analysisInstructions) {
      localStorage.setItem("intiface-analysis-instructions", analysisInstructions)
    }
    $("#intiface-analysis-instructions").val(analysisInstructions)
    $("#intiface-analysis-options").toggle(isAnalysisEnabled())
    $("#intiface-control-mode").on("change", function () {
      localStorage.setItem("intiface-control-mode", $(this).val())
      chatAnalyzer?.invalidate("Control mode changed.")
      if (client?.connected) void stopAllNow()
      else {
        stopActions()
        resetQueueState()
      }
      $("#intiface-analysis-options").toggle(isAnalysisEnabled())
    })
    $("#intiface-analysis-instructions").on("input", function () {
      localStorage.setItem("intiface-analysis-instructions", $(this).val())
      chatAnalyzer?.invalidate("Instructions changed.")
    })
    $("#intiface-analysis-reset-instructions").on("click", () => {
      $("#intiface-analysis-instructions").val(DEFAULT_ANALYSIS_INSTRUCTIONS).trigger("input")
    })
    $("#intiface-analysis-response-tokens").val(localStorage.getItem("intiface-analysis-response-tokens") ?? String(DEFAULT_ANALYSIS_RESPONSE_TOKENS))
    $("#intiface-analysis-response-tokens").on("input", function () {
      localStorage.setItem("intiface-analysis-response-tokens", $(this).val())
      chatAnalyzer?.invalidate("Analysis response token limit changed.")
    })

    const traceBuffer = createAnalysisTraceBuffer((entries) => {
      $("#intiface-analysis-debug-output").text(entries.length ? JSON.stringify(entries, null, 2) : "No diagnostics recorded.")
    })
    $("#intiface-analysis-debug").prop("checked", false).on("change", function () {
      const enabled = $(this).is(":checked")
      traceBuffer.setEnabled(enabled)
      $("#intiface-analysis-debug-panel").toggle(enabled)
    })
    $("#intiface-analysis-clear").on("click", () => traceBuffer.clear())
    $("#intiface-analysis-run").on("click", () => {
      const chat = getContext().chat
      void chatAnalyzer.analyze(Array.isArray(chat) ? chat.length - 1 : -1)
    })

    chatAnalyzer = createChatAnalyzer({
      getContext,
      isEnabled: isAnalysisEnabled,
      getInstructions: () => String($("#intiface-analysis-instructions").val()),
      getResponseLength: () => parseAnalysisResponseLength($("#intiface-analysis-response-tokens").val()),
      getDevice: () => client?.connected ? device : null,
      getSupportedOperations: () => ["vibrate", "oscillate", "constrict", "rotate", "linear_pattern"].filter(supportsDeviceOperation),
      minimumDuration: MIN_LINEAR_DURATION_MS,
      maximumDuration: MAX_LINEAR_DURATION_MS,
      execute: executeAnalysisDeviceCommand,
      onTrace: (event) => traceBuffer.record(event),
      reportError: (error) => {
        console.error(`${NAME}: Chat analysis failed.`, error)
        updateStatus(`Chat analysis failed: ${error.message}`, true)
      },
    })
    const { eventSource, eventTypes } = getContext()
    const hasAnalysisEvents = Boolean(eventSource && eventTypes?.USER_MESSAGE_RENDERED && eventTypes?.CHARACTER_MESSAGE_RENDERED && eventTypes?.CHAT_CHANGED)
    if (hasAnalysisEvents) {
      eventSource.on(eventTypes.USER_MESSAGE_RENDERED, (id) => { void chatAnalyzer.analyze(id) })
      eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, (id, type) => {
        if (type !== "first_message") void chatAnalyzer.analyze(id)
      })
      eventSource.on(eventTypes.CHAT_CHANGED, () => {
        chatAnalyzer.invalidate("Chat changed.")
        traceBuffer.clear()
      })
    } else {
      console.error(`${NAME}: Chat analysis is unavailable: required SillyTavern message events are missing.`)
      $("#intiface-control-mode option[value='analysis']").prop("disabled", true)
    }
    $("#intiface-devices").on("click input change", (event) => {
      if (event.originalEvent) chatAnalyzer.invalidate("Device controls were used.")
    })

    // Best-effort stop when the page is really going away (reload / close / navigation).
    // Deliberately NOT hooked to "visibilitychange": switching apps, locking the screen
    // or hiding the tab on mobile must keep the session running.
    let unloadStopSent = false
    const stopAllOnUnload = () => {
      if (unloadStopSent) return
      unloadStopSent = true
      try {
        if (client && client.connected) {
          client.stopAllDevices()
        }
      } catch (e) {
        /* ignore */
      }
    }
    window.addEventListener("pagehide", stopAllOnUnload)
    window.addEventListener("beforeunload", stopAllOnUnload)
    window.addEventListener("pageshow", () => {
      unloadStopSent = false
    })

    // Load saved IP address
    const savedIp = localStorage.getItem("intiface-server-ip")
    if (savedIp) {
      $("#intiface-ip-input").val(savedIp)
    }

    // Save IP on change
    $("#intiface-ip-input").on("input", function () {
      localStorage.setItem("intiface-server-ip", $(this).val())
    })

    // Load saved max vibrate values
    const savedMaxVibrate1 = localStorage.getItem("intiface-max-vibrate-1")
    if (savedMaxVibrate1) {
      $("#intiface-max-vibrate-1-input").val(savedMaxVibrate1)
    }

    const savedMaxVibrate2 = localStorage.getItem("intiface-max-vibrate-2")
    if (savedMaxVibrate2) {
      $("#intiface-max-vibrate-2-input").val(savedMaxVibrate2)
    }

    const savedMaxOscillate = localStorage.getItem("intiface-max-oscillate")
    if (savedMaxOscillate) {
      $("#intiface-max-oscillate-input").val(savedMaxOscillate)
    }

    const savedMaxConstrict = localStorage.getItem("intiface-max-constrict")
    if (savedMaxConstrict !== null) {
      $("#intiface-max-constrict-input").val(savedMaxConstrict)
    }

    $("#intiface-max-vibrate-1-input").on("input", function () {
      localStorage.setItem("intiface-max-vibrate-1", $(this).val())
    })

    $("#intiface-max-vibrate-2-input").on("input", function () {
      localStorage.setItem("intiface-max-vibrate-2", $(this).val())
    })

    $("#intiface-max-oscillate-input").on("input", function () {
      localStorage.setItem("intiface-max-oscillate", $(this).val())
    })
    $("#intiface-max-constrict-input").on("input", function () {
      localStorage.setItem("intiface-max-constrict", $(this).val())
    })

    // Loop setting
    const savedLoopSetting = localStorage.getItem("intiface-loop-pattern") === "true";
    $("#intiface-loop-pattern-checkbox").prop("checked", savedLoopSetting);
    
    // Initial visibility
    $("#intiface-loop-options-container").toggle(savedLoopSetting);

    $("#intiface-loop-pattern-checkbox").on("change", function() {
        const isChecked = $(this).is(":checked");
        localStorage.setItem("intiface-loop-pattern", isChecked);
        $("#intiface-loop-options-container").toggle(isChecked);
    });

    // Loop Mode setting
    const savedLoopMode = localStorage.getItem("intiface-loop-mode") || "playlist";
    $(`input[name="intiface-loop-mode"][value="${savedLoopMode}"]`).prop("checked", true);
    
    $('input[name="intiface-loop-mode"]').on("change", function() {
        localStorage.setItem("intiface-loop-mode", $(this).val());
    });

    // Loop Interval setting
    const savedLoopInterval = localStorage.getItem("intiface-loop-interval");
    if (savedLoopInterval) {
        $("#intiface-loop-interval-input").val(savedLoopInterval);
    }
    $("#intiface-loop-interval-input").on("input", function() {
        const val = parseInt($(this).val());
        if (!isNaN(val) && val >= 0) {
            localStorage.setItem("intiface-loop-interval", val.toString());
        }
    });

    // Reading Speed setting
    const savedReadingSpeed = localStorage.getItem("intiface-reading-speed");
    if (savedReadingSpeed) {
        $("#intiface-reading-speed-input").val(savedReadingSpeed);
    }
    $("#intiface-reading-speed-input").on("input", function() {
        const val = parseInt($(this).val());
        if (!isNaN(val) && val > 0) {
            localStorage.setItem("intiface-reading-speed", val.toString());
        }
    });

    // Detection Source setting
    const savedDetectionSource = localStorage.getItem("intiface-detection-source");
    if (savedDetectionSource) {
        $("#intiface-detection-source").val(savedDetectionSource);
    }
    $("#intiface-detection-source").on("change", function() {
        localStorage.setItem("intiface-detection-source", $(this).val());
    });

    // Detection Target setting
    const savedDetectionTarget = localStorage.getItem("intiface-detection-target");
    if (savedDetectionTarget) {
        $("#intiface-detection-target").val(savedDetectionTarget);
    }
    $("#intiface-detection-target").on("change", function() {
        localStorage.setItem("intiface-detection-target", $(this).val());
    });

    // Dev Mode setting
    const savedDevMode = localStorage.getItem("intiface-dev-mode") === "true";
    $("#intiface-dev-mode-checkbox").prop("checked", savedDevMode);
    $("#intiface-dev-mode-checkbox").on("change", function() {
        const isChecked = $(this).is(":checked");
        localStorage.setItem("intiface-dev-mode", isChecked);
        // Refresh UI if connected
        if (client && client.connected && device) {
            handleDeviceAdded(device);
        }
    });

    // Static Icon setting
    const savedStaticIcon = localStorage.getItem("intiface-static-icon") === "true";
    $("#intiface-static-icon-checkbox").prop("checked", savedStaticIcon);
    $("#intiface-static-icon-checkbox").on("change", function() {
        const isChecked = $(this).is(":checked");
        localStorage.setItem("intiface-static-icon", isChecked);
        // Refresh button state if connected
        if (client) {
             updateButtonStates(client.connected);
        }
    });

    // Colors
    const defaultReadingColor = "rgba(255, 255, 0, 0.3)";
    const defaultCommandColor = "rgba(255, 105, 180, 0.6)";

    function initColorPickers() {
        const reading = localStorage.getItem("intiface-reading-color") || defaultReadingColor;
        const command = localStorage.getItem("intiface-command-color") || defaultCommandColor;
        
        // Initial CSS vars
        document.documentElement.style.setProperty('--intiface-reading-color', reading);
        document.documentElement.style.setProperty('--intiface-command-color', command);

        // Inject Pickers dynamically to bypass HTML sanitization
        const readingPicker = $('<toolcool-color-picker id="intiface-reading-color-picker"></toolcool-color-picker>');
        const commandPicker = $('<toolcool-color-picker id="intiface-command-color-picker"></toolcool-color-picker>');
        
        readingPicker.attr('color', reading);
        commandPicker.attr('color', command);
        
        // Add some style to ensure they look like buttons if default style is missing
        const pickerStyle = {
            'cursor': 'pointer',
            'display': 'inline-block'
        };
        readingPicker.css(pickerStyle);
        commandPicker.css(pickerStyle);

        $("#intiface-reading-color-picker-container").append(readingPicker);
        $("#intiface-command-color-picker-container").append(commandPicker);

        // Event Listeners
        readingPicker[0].addEventListener('change', (evt) => {
            // @ts-ignore
            const val = evt.detail.rgba;
            localStorage.setItem("intiface-reading-color", val);
            document.documentElement.style.setProperty('--intiface-reading-color', val);
        });
        
        commandPicker[0].addEventListener('change', (evt) => {
            // @ts-ignore
            const val = evt.detail.rgba;
            localStorage.setItem("intiface-command-color", val);
            document.documentElement.style.setProperty('--intiface-command-color', val);
        });
    }
    
    initColorPickers();

    updateButtonStates(client.connected)
    if (!hasAnalysisEvents && isAnalysisEnabled()) {
      updateStatus("Chat analysis unavailable: SillyTavern message events are missing.", true)
    } else {
      updateStatus("Disconnected")
    }

    // Start Observer
    initObserver();

  } catch (error) {
    console.error(`${NAME}: Failed to initialize.`, error)
    const statusPanel = $("#intiface-status-panel")
    if (statusPanel.length) {
      updateStatus("Failed to load Buttplug.js. Check console.", true)
    }
  }
})
