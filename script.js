// SPDX-License-Identifier: AGPL-3.0-or-later

import { renderExtensionTemplateAsync } from "../../../extensions.js"

// @ts-ignore: Hack to suppress IDE errors
const $ = window.$
// @ts-ignore
const { getContext } = window.SillyTavern
const NAME = "intiface-connect"
const extensionName = "Intiface_Central-Sillytavern-plugin"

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

function getMaxRotate() {
  const maxValue = Number.parseInt($("#intiface-max-rotate-input").val(), 10)
  return isNaN(maxValue) ? 100 : Math.max(0, Math.min(100, maxValue))
}

function applyMaxRotate(value) {
  const maxRotate = getMaxRotate()
  return Math.min(value, maxRotate)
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

function clickHandlerHack() {
  try {
    const element = document.querySelector("#extensions-settings-button .drawer-toggle")
    if (element) {
      const events = $._data(element, "events")
      if (events && events.click && events.click[0]) {
        const doNavbarIconClick = events.click[0].handler
        $("#intiface-connect-button .drawer-toggle").on("click", doNavbarIconClick)
      }
    }
  } catch (error) {
    console.error(`${NAME}: Failed to apply click handler hack.`, error)
  }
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
  $("#intiface-connect-button .drawer-icon").toggleClass("flashing-icon", shouldFlash)
}

function initializeClient() {
    client = new buttplug.ButtplugClient("SillyTavern Intiface Client");
    client.addListener("deviceadded", handleDeviceAdded);
    client.addListener("deviceremoved", handleDeviceRemoved);
}

async function connect() {
  try {
    const serverIp = $("#intiface-ip-input").val()
    const serverUrl = `ws://${serverIp}`
    localStorage.setItem("intiface-server-ip", serverIp) // Save on connect
    
    // Re-initialize client to ensure fresh state and listeners
    initializeClient();
    
    connector = new buttplug.ButtplugBrowserWebsocketClientConnector(serverUrl)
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
        $(".intiface-stop-rotate-btn").hide();
        $(".intiface-stop-stroker-btn").hide();
        $(".intiface-start-stroker-btn").hide();
        $(".intiface-resume-btn").show();
        $(".intiface-restart-btn").show();
    } else {
        $(".intiface-stop-vibrate-btn").show();
        $(".intiface-stop-oscillate-btn").show();
        $(".intiface-stop-rotate-btn").show();
        $(".intiface-stop-stroker-btn").show();
        $(".intiface-start-stroker-btn").show();
        $(".intiface-resume-btn").hide();
        $(".intiface-restart-btn").hide();
    }
}

async function disconnect() {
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
  stopActions()
  resetQueueState()

  if ($("#intiface-loop-pattern-checkbox").is(":checked")) {
    $("#intiface-loop-pattern-checkbox").prop("checked", false).trigger("change")
  }

  // Reset the manual controls, so the UI does not claim the device is still running
  $(".vibrate-slider").val(0)
  $("#oscillate-slider").val(0)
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
    $("#intiface-pause-timer-button").text("暫停計時 (Pause Timer)").show()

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
      countdownPanel.text(`自動斷開倒數計時 (Auto-disconnect in): ${hours}:${minutes}:${seconds}`).show()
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
    pauseButton.text("暫停計時 (Pause Timer)")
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
      $("#intiface-countdown-panel").text(`自動斷開倒數計時 (Auto-disconnect in): ${hours}:${minutes}:${seconds}`).show()
    }, 1000)
  } else {
    // Pause
    isTimerPaused = true
    pauseButton.text("繼續計時 (Resume Timer)")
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
  let vibrateAttributes = device.vibrateAttributes
  // Developer Mode: if the device reports no Vibrate feature, show a single fallback
  // slider anyway (same idea as the `devMode ||` gate on the oscillate/linear sections).
  if ((!vibrateAttributes || vibrateAttributes.length === 0) && devMode) {
    vibrateAttributes = [{ Index: 0 }]
  }
  if (vibrateAttributes && vibrateAttributes.length > 0) {
    const vibrateContainer = $('<div id="vibrate-controls"></div>')
    vibrateAttributes.forEach((attr, index) => {
      const sliderId = `vibrate-slider-${index}`
      const label = $(`<span>Vibrate ${index + 1}: </span>`)
      const slider = $(
        `<input type="range" min="0" max="100" value="0" id="${sliderId}" class="vibrate-slider" data-index="${index}">`,
      )
      vibrateContainer.append($("<div>").append(label).append(slider))
    })
    
    // Add Stop Vibrate / Resume / Restart Buttons
    const buttonsContainer = $('<div style="display: flex; gap: 5px; margin-top: 5px;"></div>')
    
    const stopVibrateBtn = $(`<div class="menu_button intiface-stop-vibrate-btn" style="flex: 1; ${isPatternsPaused ? 'display: none;' : ''}">Stop Vibrate</div>`)
    const resumeBtn = $(`<div class="menu_button intiface-resume-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Resume</div>`)
    const restartBtn = $(`<div class="menu_button intiface-restart-btn" style="flex: 1; ${isPatternsPaused ? '' : 'display: none;'}">Restart</div>`)
    
    stopVibrateBtn.on("click", async () => {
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
            for (let i = 0; i < vibrateAttributes.length; i++) {
                // @ts-ignore
                const scalarCommand = new buttplug.ScalarSubcommand(vibrateAttributes[i].Index, 0, "Vibrate")
                await device.scalar(scalarCommand)
            }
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
        if (vibrateAttributes && vibrateAttributes.length > 0) {
          for (let i = 0; i < speeds.length; i++) {
            const speed = speeds[i]
            // @ts-ignore
            const scalarCommand = new buttplug.ScalarSubcommand(vibrateAttributes[i].Index, speed, "Vibrate")
            await device.scalar(scalarCommand)
            await new Promise((resolve) => setTimeout(resolve, 50)) // 50ms delay
          }
        }
      } catch (e) {
        console.error("Vibrate command failed:", e)
      }
    })

    const intervalDisplay = $('<div id="intiface-interval-display" style="margin-top: 10px;">Interval: N/A</div>')
    deviceDiv.append(intervalDisplay)

    try {
      // Initialize motors to 0 when connected
      const initialSpeeds = new Array(vibrateAttributes.length).fill(0)
      if (vibrateAttributes && vibrateAttributes.length > 0) {
        for (let i = 0; i < initialSpeeds.length; i++) {
          const speed = initialSpeeds[i]
          // @ts-ignore
          const scalarCommand = new buttplug.ScalarSubcommand(vibrateAttributes[i].Index, speed, "Vibrate")
          await device.scalar(scalarCommand)
          await new Promise((resolve) => setTimeout(resolve, 50)) // 50ms delay
        }
      }
    } catch (e) {
      console.error("Initial vibrate command failed:", e)
    }
  }

  // Oscillate slider
  if (devMode || (device.oscillateAttributes && device.oscillateAttributes.length > 0)) {
      const oscillateContainer = $('<div id="oscillate-controls"></div>')
      const oscillateSlider = $('<input type="range" min="0" max="100" value="0" id="oscillate-slider">')
      oscillateSlider.on("input", async () => {
        try {
          const rawValue = oscillateSlider.val()
          const cappedValue = applyMaxOscillate(rawValue)
          await device.oscillate(cappedValue / 100)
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
          togglePauseQueueAndLoops();

          if (oscillateIntervalId) {
              clearTimeout(oscillateIntervalId)
              oscillateIntervalId = null
              $("#intiface-oscillate-interval-display").text("Oscillate Interval: N/A")
          }
          
          oscillateSlider.val(0)
          try {
              await device.oscillate(0)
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

  // Rotate slider
  if (devMode || (device.rotateAttributes && device.rotateAttributes.length > 0)) {
      const rotateContainer = $('<div id="rotate-controls"></div>')
      const rotateSlider = $('<input type="range" min="0" max="100" value="0" id="rotate-slider">')
      rotateSlider.on("input", async () => {
        try {
          const rawValue = rotateSlider.val()
          const cappedValue = applyMaxRotate(rawValue)
          await device.rotate(cappedValue / 100, true)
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
          togglePauseQueueAndLoops();

          if (rotateIntervalId) {
              clearTimeout(rotateIntervalId)
              rotateIntervalId = null
              $("#intiface-rotate-interval-display").text("Rotate Interval: N/A")
          }

          rotateSlider.val(0)
          try {
              await device.rotate(0, true)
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
  if (devMode || (device.linearAttributes && device.linearAttributes.length > 0)) {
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
            await device.linear(targetPos, duration)
            isAtStart = !isAtStart
          } catch (e) {
            const errorMsg = `Manual Linear failed: ${e.message}`
            console.error(errorMsg, e)
            updateStatus(errorMsg, true)
          }
        }, duration)
      })

      stopStrokerBtn.on("click", () => {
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
  updateStatus("Device removed")
  device = null
  $("#intiface-devices").empty()
  stopActions()
}

let strokerIntervalId = null
let vibrateIntervalId = null
let oscillateIntervalId = null
let rotateIntervalId = null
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
// COMMAND HANDLERS
// -------------------------------------------------------------------------

function handleLinearPattern(command) {
    const segments = command.segments
    const repeat = command.repeat === true

    if (Array.isArray(segments) && segments.length > 0) {
        let segmentIndex = 0
        let loopIndex = 0
        let durationIndex = 0
        let isAtStart = true

        const executeSegment = async () => {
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

        if (loopIndex >= loopCount) {
            segmentIndex++
            loopIndex = 0
            durationIndex = 0
            executeSegment()
            return
        }

        if (durationIndex >= durations.length) {
            durationIndex = 0
            loopIndex++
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
            await device.linear(targetPos / 100, duration)
            isAtStart = !isAtStart
            durationIndex++
            if (strokerIntervalId) clearTimeout(strokerIntervalId)
            strokerIntervalId = setTimeout(executeSegment, duration)
        } catch (e) {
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

    const vibrateAttributes = device.vibrateAttributes
    if (vibrateAttributes && vibrateAttributes.length >= normalizedSpeeds.length) {
        // Asynchronous execution with a delay
        for (let i = 0; i < normalizedSpeeds.length; i++) {
        const speed = normalizedSpeeds[i]
        // @ts-ignore
        const scalarCommand = new buttplug.ScalarSubcommand(vibrateAttributes[i].Index, speed / 100, "Vibrate")
        await device.scalar(scalarCommand)
        await new Promise((resolve) => setTimeout(resolve, 50)) // 50ms delay
        }
    } else {
        // Fallback to the original method if something is off, also async
        const speeds = normalizedSpeeds.map((s) => s / 100)
        for (const speed of speeds) {
        await device.vibrate(speed)
        await new Promise((resolve) => setTimeout(resolve, 50)) // 50ms delay
        }
    }
    updateStatus(`Vibrating with pattern: [${normalizedSpeeds.join(", ")}]%`)
    }
}

async function handleMultiVibrate(command) {
    if (command.pattern && Array.isArray(command.pattern) && command.interval) {
        const pattern = command.pattern
        const intervals = Array.isArray(command.interval) ? command.interval : [command.interval]
        const loopCount = command.loop
        let patternIndex = 0
        let currentLoop = 0

        const executeVibration = async () => {
          if (patternIndex >= pattern.length) {
            patternIndex = 0
            currentLoop++
            if (loopCount && currentLoop >= loopCount) {
              if (vibrateIntervalId) clearTimeout(vibrateIntervalId)
              vibrateIntervalId = null
              await device.vibrate(0)
              updateStatus("Vibration pattern finished")
              $("#intiface-interval-display").text("Interval: N/A")
              return
            }
          }
          const patternStep = pattern[patternIndex]
          if (Array.isArray(patternStep)) {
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

            const vibrateAttributes = device.vibrateAttributes
            if (vibrateAttributes && vibrateAttributes.length >= normalizedSpeeds.length) {
              // Asynchronous execution with a delay
              for (let i = 0; i < normalizedSpeeds.length; i++) {
                const speed = normalizedSpeeds[i]
                // @ts-ignore
                const scalarCommand = new buttplug.ScalarSubcommand(vibrateAttributes[i].Index, speed / 100, "Vibrate")
                await device.scalar(scalarCommand)
                await new Promise((resolve) => setTimeout(resolve, 50)) // 50ms delay
              }
            } else {
              // Fallback to the original method if something is off, also async
              const speeds = normalizedSpeeds.map((s) => s / 100)
              for (const speed of speeds) {
                await device.vibrate(speed)
                await new Promise((resolve) => setTimeout(resolve, 50)) // 50ms delay
              }
            }
            updateStatus(`Vibrating with pattern: [${normalizedSpeeds.join(", ")}]%`)
          } else {
            // It's a single intensity for all motors (backward compatibility)
            const intensity = patternStep
            if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
              const cappedIntensity = applyMaxVibrate(intensity, 0)
              $(".vibrate-slider").val(cappedIntensity)
              await device.vibrate(cappedIntensity / 100)
              updateStatus(`Vibrating at ${cappedIntensity}% (Pattern)`)
            }
          }
          const currentInterval = intervals[patternIndex % intervals.length]
          $("#intiface-interval-display").text(`Interval: ${currentInterval}ms`)
          patternIndex++
          if (vibrateIntervalId) clearTimeout(vibrateIntervalId)
          vibrateIntervalId = setTimeout(executeVibration, currentInterval)
        }
        executeVibration()
      }
}

async function handleSingleVibrate(intensity) {
    if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
      const cappedIntensity = applyMaxVibrate(intensity, 0)
      $(".vibrate-slider").val(cappedIntensity)
      try {
        await device.vibrate(cappedIntensity / 100)
        updateStatus(`Vibrating at ${cappedIntensity}%`)
      } catch (e) {
        updateStatus(`Vibrate command failed: ${e.message}`, true)
      }
    }
}

async function handleMultiOscillate(command) {
    if (command.pattern && Array.isArray(command.pattern) && command.interval) {
        const pattern = command.pattern
        const intervals = Array.isArray(command.interval) ? command.interval : [command.interval]
        const loopCount = command.loop
        let patternIndex = 0
        let currentLoop = 0

        const executeOscillation = async () => {
          if (patternIndex >= pattern.length) {
            patternIndex = 0
            currentLoop++
            if (loopCount && currentLoop >= loopCount) {
              if (oscillateIntervalId) clearTimeout(oscillateIntervalId)
              oscillateIntervalId = null
              try {
                await device.oscillate(0)
              } catch (e) {
                /* Ignore */
              }
              updateStatus("Oscillation pattern finished")
              $("#intiface-oscillate-interval-display").text("Oscillate Interval: N/A")
              return
            }
          }
          const intensity = pattern[patternIndex]
          if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
            const cappedIntensity = applyMaxOscillate(intensity)
            $("#oscillate-slider").val(cappedIntensity).trigger("input")
            try {
              await device.oscillate(cappedIntensity / 100)
            } catch (e) {
              /* Ignore */
            }
            updateStatus(`Oscillating at ${cappedIntensity}% (Pattern)`)
          }
          const currentInterval = intervals[patternIndex % intervals.length]
          $("#intiface-oscillate-interval-display").text(`Oscillate Interval: ${currentInterval}ms`)
          patternIndex++
          if (oscillateIntervalId) clearTimeout(oscillateIntervalId)
          oscillateIntervalId = setTimeout(executeOscillation, currentInterval)
        }
        executeOscillation()
      }
}

async function handleMultiRotate(command) {
    if (command.pattern && Array.isArray(command.pattern) && command.interval) {
        const pattern = command.pattern
        const intervals = Array.isArray(command.interval) ? command.interval : [command.interval]
        const loopCount = command.loop
        const clockwise = command.clockwise !== false
        let patternIndex = 0
        let currentLoop = 0

        const executeRotation = async () => {
          if (patternIndex >= pattern.length) {
            patternIndex = 0
            currentLoop++
            if (loopCount && currentLoop >= loopCount) {
              if (rotateIntervalId) clearTimeout(rotateIntervalId)
              rotateIntervalId = null
              try {
                await device.rotate(0, clockwise)
              } catch (e) {
                /* Ignore */
              }
              updateStatus("Rotation pattern finished")
              $("#intiface-rotate-interval-display").text("Rotate Interval: N/A")
              return
            }
          }
          const intensity = pattern[patternIndex]
          if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
            const cappedIntensity = applyMaxRotate(intensity)
            $("#rotate-slider").val(cappedIntensity).trigger("input")
            try {
              await device.rotate(cappedIntensity / 100, clockwise)
            } catch (e) {
              /* Ignore */
            }
            updateStatus(`Rotating at ${cappedIntensity}% (Pattern)`)
          }
          const currentInterval = intervals[patternIndex % intervals.length]
          $("#intiface-rotate-interval-display").text(`Rotate Interval: ${currentInterval}ms`)
          patternIndex++
          if (rotateIntervalId) clearTimeout(rotateIntervalId)
          rotateIntervalId = setTimeout(executeRotation, currentInterval)
        }
        executeRotation()
      }
}

async function handleSingleRotate(intensity) {
    if (!isNaN(intensity) && intensity >= 0 && intensity <= 100) {
      const cappedIntensity = applyMaxRotate(intensity)
      $("#rotate-slider").val(cappedIntensity).trigger("input")
      try {
        await device.rotate(cappedIntensity / 100, true)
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
        await device.oscillate(cappedIntensity / 100)
        updateStatus(`Oscillating at ${cappedIntensity}%`)
      } catch (e) {
        // Don't worry about it, some devices don't support this.
      }
    }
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
        device.linear(isAtStart ? endPos / 100 : startPos / 100, duration).catch((e) => {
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
          await device.linear(targetPos, duration)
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

// -------------------------------------------------------------------------
// INITIALIZATION
// -------------------------------------------------------------------------

async function toggleConnection() {
  if (client.connected) {
    await disconnect()
  } else {
    await connect()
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
        "This is a free plugin. If you paid for it, please request a refund immediately.\nIf you have any questions about the plugin, you can contact the author.\n\n本插件為免費插件，如果你是付費購買的，請立即要求退款。\n對於插件有問題可聯絡提問",
      )
      localStorage.setItem("intifaceDisclaimerShown", "true")
    }
    await loadScript(`/scripts/extensions/third-party/${extensionName}/lib/buttplug.js`)
    // @ts-ignore
    buttplug = window.buttplug
    client = new buttplug.ButtplugClient("SillyTavern Intiface Client") // Initial client

    // Connector is now created dynamically in connect()

    const template = await renderExtensionTemplateAsync(`third-party/${extensionName}`, "settings")
    $("#extensions-settings-button").after(template)

    clickHandlerHack()

    $("#intiface-connect-action-button").on("click", toggleConnection)
    $("#intiface-start-timer-button").on("click", startTimer)
    $("#intiface-pause-timer-button").on("click", togglePauseTimer)
    $("#intiface-rescan-button").on("click", rescanLastMessage)
    $("#intiface-stop-all-button").on("click", stopAllNow)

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

    $("#intiface-max-vibrate-1-input").on("input", function () {
      localStorage.setItem("intiface-max-vibrate-1", $(this).val())
    })

    $("#intiface-max-vibrate-2-input").on("input", function () {
      localStorage.setItem("intiface-max-vibrate-2", $(this).val())
    })

    $("#intiface-max-oscillate-input").on("input", function () {
      localStorage.setItem("intiface-max-oscillate", $(this).val())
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
    updateStatus("Disconnected")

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
