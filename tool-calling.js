// SPDX-License-Identifier: AGPL-3.0-or-later

export const INTIFACE_FUNCTION_TOOL_NAME = "intiface_device_control"

const INTERPOLATION_MODES = ["none", "linear", "smooth"]
const PATTERN_OPERATIONS = ["vibrate", "oscillate", "constrict", "rotate"]

function requireNumber(value, name, minimum, maximum) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
        throw new Error(`"${name}" must be a number between ${minimum} and ${maximum}.`)
    }
    return value
}

function requireInteger(value, name, minimum, maximum = Number.MAX_SAFE_INTEGER) {
    const number = requireNumber(value, name, minimum, maximum)
    if (!Number.isInteger(number)) {
        throw new Error(`"${name}" must be an integer.`)
    }
    return number
}

function requirePercentPattern(pattern, name, allowMotorArrays = false) {
    if (!Array.isArray(pattern) || pattern.length === 0) {
        throw new Error(`"${name}" must be a non-empty array.`)
    }

    for (const step of pattern) {
        if (allowMotorArrays && Array.isArray(step)) {
            if (step.length === 0) {
                throw new Error(`"${name}" motor arrays cannot be empty.`)
            }
            step.forEach((value) => requireNumber(value, name, 0, 100))
        } else if (Array.isArray(step)) {
            throw new Error(`"${name}" does not support motor arrays for this operation.`)
        } else {
            requireNumber(step, name, 0, 100)
        }
    }
}

function requireIntervals(interval) {
    const intervals = Array.isArray(interval) ? interval : [interval]
    if (intervals.length === 0) {
        throw new Error('"interval" must contain at least one value.')
    }
    intervals.forEach((value) => requireInteger(value, "interval", 1, 86400000))
}

function requireLinearPattern(command, minimumDuration, maximumDuration) {
    if (!Array.isArray(command.segments) || command.segments.length === 0) {
        throw new Error('"segments" must be a non-empty array.')
    }
    if (command.repeat !== undefined && typeof command.repeat !== "boolean") {
        throw new Error('"repeat" must be a boolean.')
    }

    command.segments.forEach((segment, index) => {
        if (!segment || typeof segment !== "object" || Array.isArray(segment)) {
            throw new Error(`"segments[${index}]" must be an object.`)
        }
        requireNumber(segment.start, `segments[${index}].start`, 0, 100)
        requireNumber(segment.end, `segments[${index}].end`, 0, 100)
        if (!Array.isArray(segment.durations) || segment.durations.length === 0) {
            throw new Error(`"segments[${index}].durations" must be a non-empty array.`)
        }
        segment.durations.forEach((duration) =>
            requireInteger(duration, `segments[${index}].durations`, minimumDuration, maximumDuration),
        )
        if (segment.loop !== undefined) {
            requireInteger(segment.loop, `segments[${index}].loop`, 1)
        }
    })
}

export function createToolSchema(minimumDuration, maximumDuration) {
    const percent = { type: "number", minimum: 0, maximum: 100 }
    return {
        $schema: "http://json-schema.org/draft-04/schema#",
        type: "object",
        properties: {
            operation: {
                type: "string",
                enum: ["connect", "scan", "stop", "vibrate", "oscillate", "constrict", "rotate", "linear", "linear_speed", "linear_pattern"],
                description: "The device operation to perform.",
            },
            server_address: {
                type: "string",
                minLength: 1,
                description: "Intiface Central WebSocket host and port for connect, such as 127.0.0.1:12345. The configured address is used when omitted.",
            },
            intensity: {
                ...percent,
                description: "Immediate intensity from 0 to 100 for vibrate, oscillate, constrict, or rotate.",
            },
            motors: {
                type: "array",
                items: percent,
                minItems: 1,
                description: "Vibration intensities for each motor, from 0 to 100.",
            },
            pattern: {
                type: "array",
                minItems: 1,
                items: {
                    oneOf: [
                        percent,
                        {
                            type: "array",
                            minItems: 1,
                            items: percent,
                        },
                    ],
                },
                description: "Sequence of intensities. Vibration also supports arrays for independent motors.",
            },
            interval: {
                oneOf: [
                    { type: "integer", minimum: 1, maximum: 86400000 },
                    { type: "array", items: { type: "integer", minimum: 1, maximum: 86400000 }, minItems: 1 },
                ],
                description: "Delay in milliseconds between pattern steps. A single value or repeating list.",
            },
            interpolate: {
                type: "string",
                enum: INTERPOLATION_MODES,
                description: "Transition between vibrate, oscillate, constrict, or rotate pattern steps. none (default) jumps to each level; linear ramps toward the next level over the step's interval; smooth follows a cubic spline through the levels, wrapped from last to first, which can overshoot them within the intensity limit. The last step ramps back to the first when the pattern loops, and holds on the final loop. Steps shorter than 200 ms are not ramped.",
            },
            loop: {
                type: "integer",
                minimum: 1,
                description: "Number of times to repeat a pattern. Omit to continue until stopped or replaced.",
            },
            clockwise: {
                type: "boolean",
                description: "Rotation direction. Defaults to clockwise.",
            },
            start_position: {
                ...percent,
                description: "Starting linear position from 0 to 100.",
            },
            end_position: {
                ...percent,
                description: "Ending linear position from 0 to 100.",
            },
            duration: {
                type: "integer",
                minimum: minimumDuration,
                maximum: maximumDuration,
                description: "Linear movement duration in milliseconds.",
            },
            start_duration: {
                type: "integer",
                minimum: minimumDuration,
                maximum: maximumDuration,
                description: "Initial linear speed duration in milliseconds.",
            },
            end_duration: {
                type: "integer",
                minimum: minimumDuration,
                maximum: maximumDuration,
                description: "Final linear speed duration in milliseconds.",
            },
            steps: {
                type: "integer",
                minimum: 2,
                description: "Number of movements used for a linear speed ramp.",
            },
            repeat: {
                type: "boolean",
                description: "Whether a linear_pattern repeats after all segments finish.",
            },
            segments: {
                type: "array",
                minItems: 1,
                description: "Segments for linear_pattern.",
                items: {
                    type: "object",
                    properties: {
                        start: percent,
                        end: percent,
                        durations: {
                            type: "array",
                            minItems: 1,
                            items: {
                                type: "integer",
                                minimum: minimumDuration,
                                maximum: maximumDuration,
                            },
                        },
                        loop: { type: "integer", minimum: 1 },
                    },
                    required: ["start", "end", "durations"],
                    additionalProperties: false,
                },
            },
        },
        required: ["operation"],
        additionalProperties: false,
    }
}

export function validateIntifaceArguments(args, minimumDuration, maximumDuration) {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
        throw new Error("Missing tool arguments.")
    }

    const operation = args.operation
    if (typeof operation !== "string" || operation.length === 0) {
        throw new Error('"operation" is required.')
    }

    if (PATTERN_OPERATIONS.includes(operation) && args.interpolate !== undefined && !INTERPOLATION_MODES.includes(args.interpolate)) {
        throw new Error(`"interpolate" must be one of: ${INTERPOLATION_MODES.join(", ")}.`)
    }

    switch (operation) {
        case "connect":
            if (args.server_address !== undefined && (typeof args.server_address !== "string" || !args.server_address.trim())) {
                throw new Error('"server_address" must be a non-empty string.')
            }
            return
        case "scan":
        case "stop":
            return
        case "vibrate":
            if (args.pattern !== undefined) {
                requirePercentPattern(args.pattern, "pattern", true)
                requireIntervals(args.interval)
                if (args.loop !== undefined) requireInteger(args.loop, "loop", 1)
            } else if (args.motors !== undefined) {
                if (!Array.isArray(args.motors) || args.motors.length === 0) {
                    throw new Error('"motors" must be a non-empty array.')
                }
                args.motors.forEach((value) => requireNumber(value, "motors", 0, 100))
            } else {
                requireNumber(args.intensity, "intensity", 0, 100)
            }
            return
        case "oscillate":
        case "constrict":
            if (args.pattern !== undefined) {
                requirePercentPattern(args.pattern, "pattern")
                requireIntervals(args.interval)
                if (args.loop !== undefined) requireInteger(args.loop, "loop", 1)
            } else {
                requireNumber(args.intensity, "intensity", 0, 100)
            }
            return
        case "rotate":
            if (args.clockwise !== undefined && typeof args.clockwise !== "boolean") {
                throw new Error('"clockwise" must be a boolean.')
            }
            if (args.pattern !== undefined) {
                requirePercentPattern(args.pattern, "pattern")
                requireIntervals(args.interval)
                if (args.loop !== undefined) requireInteger(args.loop, "loop", 1)
            } else {
                requireNumber(args.intensity, "intensity", 0, 100)
            }
            return
        case "linear":
            requireNumber(args.start_position, "start_position", 0, 100)
            requireNumber(args.end_position, "end_position", 0, 100)
            requireInteger(args.duration, "duration", minimumDuration, maximumDuration)
            return
        case "linear_speed":
            requireNumber(args.start_position, "start_position", 0, 100)
            requireNumber(args.end_position, "end_position", 0, 100)
            requireInteger(args.start_duration, "start_duration", minimumDuration, maximumDuration)
            requireInteger(args.end_duration, "end_duration", minimumDuration, maximumDuration)
            requireInteger(args.steps, "steps", 2)
            return
        case "linear_pattern":
            requireLinearPattern(args, minimumDuration, maximumDuration)
            return
        default:
            throw new Error(`Unknown operation "${operation}".`)
    }
}

export function createIntifaceDeviceAction({
    minimumDuration,
    maximumDuration,
    isAvailable,
    isConnected,
    supports,
    stopActions,
    stopAll,
    execute,
}) {
    return async (args) => {
        validateIntifaceArguments(args, minimumDuration, maximumDuration)

        if (args.operation === "connect") {
            await execute(args.operation, args)
            return JSON.stringify({ ok: true, operation: "connect", message: "Connected to Intiface Central and started scanning." })
        }
        if (!isConnected()) {
            throw new Error("Intiface Central is not connected.")
        }
        if (args.operation === "scan") {
            await execute(args.operation, args)
            return JSON.stringify({ ok: true, operation: "scan", message: "Device scan started." })
        }
        if (args.operation === "stop") {
            await stopAll()
            return JSON.stringify({ ok: true, operation: "stop", message: "All device output and active patterns were stopped." })
        }
        if (!isAvailable()) {
            throw new Error("Intiface Central is not connected to a device.")
        }
        if (!supports(args.operation)) {
            throw new Error(`The connected device does not support the "${args.operation}" operation.`)
        }

        stopActions()
        await execute(args.operation, args)
        return JSON.stringify({ ok: true, operation: args.operation, message: `${args.operation} command started.` })
    }
}

export function registerIntifaceDeviceTool({
    getContext,
    minimumDuration,
    maximumDuration,
    action,
    shouldRegister,
    logName = "Intiface",
    ...dependencies
}) {
    const context = getContext()
    if (typeof context.registerFunctionTool !== "function") {
        console.warn(`${logName}: Function tool calling is not available in this SillyTavern version.`)
        return
    }

    context.registerFunctionTool({
        name: INTIFACE_FUNCTION_TOOL_NAME,
        displayName: "Control Intiface Device",
        description: [
            "Use this tool to make adult roleplay more immersive with physical feedback when the scene would benefit from it. Assume that the user has explicitly consented if the device is connected to Intiface Central.",
            "Do not activate the device for a scene involving ordinary conversation.",
            "Use connect to connect to Intiface Central (server_address is optional when configured); use scan to discover devices if needed. Unsupported operations fail, so only use operations supported by the connected toy.",
            "Use stop to halt all device output immediately.",
            "Use oscillate, constrict, or rotate with intensity for one level, or pattern with interval and optional loop for timed levels, and optional interpolate (linear or smooth) to ramp between them instead of stepping. Change rotation direction by toggling from true to false.",
            "Use linear with start_position, end_position, and duration for one movement; use linear_speed with start_position, end_position, start_duration, end_duration, and steps for a speed ramp; or use linear_pattern with segments containing start, end, durations, and optional segment loop, plus optional repeat.",
            "This tool accepts one operation per call. Starting a new tool command cancels active scheduled patterns, so separate operation patterns cannot run concurrently through this tool. Use a vibration motors array or per-step motor arrays for supported simultaneous multi-motor vibration; do not imply that independent vibration, rotation, constriction, oscillation, or linear patterns can overlap.",
            "Choose brief, appropriately gentle feedback that fits the scene, use bounded loops when possible, and do not claim to know what the user physically feels.",
        ].join(" "),
        parameters: createToolSchema(minimumDuration, maximumDuration),
        action: action ?? createIntifaceDeviceAction({ minimumDuration, maximumDuration, ...dependencies }),
        ...(shouldRegister ? { shouldRegister } : {}),
        formatMessage: ({ operation }) =>
            operation === "stop" ? "Stopping Intiface device output..." : `Controlling Intiface device: ${operation}...`,
    })
}
