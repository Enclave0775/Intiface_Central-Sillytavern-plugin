import assert from "node:assert/strict"
import test from "node:test"

import { INTIFACE_FUNCTION_TOOL_NAME, registerIntifaceDeviceTool } from "../tool-calling.js"

function createTool(overrides = {}) {
    let registeredTool
    const calls = {
        stopActions: 0,
        stopAll: 0,
        execute: [],
    }
    const state = {
        available: true,
        connected: true,
        supported: true,
    }

    registerIntifaceDeviceTool({
        getContext: () => ({
            registerFunctionTool: (tool) => {
                registeredTool = tool
            },
        }),
        minimumDuration: 100,
        maximumDuration: 60000,
        isAvailable: () => state.available,
        isConnected: () => state.connected,
        supports: () => state.supported,
        stopActions: () => calls.stopActions++,
        stopAll: async () => calls.stopAll++,
        execute: async (operation, args) => calls.execute.push({ operation, args }),
        ...overrides,
    })

    assert.ok(registeredTool)
    return { tool: registeredTool, calls, state }
}

test("registers the Intiface tool with a structured schema", () => {
    const { tool } = createTool()

    assert.equal(tool.name, INTIFACE_FUNCTION_TOOL_NAME)
    assert.deepEqual(tool.parameters.required, ["operation"])
    assert.equal(tool.shouldRegister, undefined)
})

test("describes consensual roleplay use, available controls, and concurrency limits", () => {
    const { tool } = createTool()

    assert.match(tool.description, /explicitly opted in/)
    assert.match(tool.description, /asks to stop, pause, or indicates discomfort/)
    assert.match(tool.description, /simultaneous per-motor levels/)
    assert.match(tool.description, /linear_speed/)
    assert.match(tool.description, /separate operation patterns cannot run concurrently/)
})

test("valid vibration starts only after validation", async () => {
    const { tool, calls } = createTool()

    const result = JSON.parse(await tool.action({ operation: "vibrate", intensity: 35 }))

    assert.equal(result.ok, true)
    assert.equal(calls.stopActions, 1)
    assert.deepEqual(calls.execute, [
        { operation: "vibrate", args: { operation: "vibrate", intensity: 35 } },
    ])
})

test("connect is always executable without an existing connection", async () => {
    const { tool, calls, state } = createTool()
    state.available = false
    state.connected = false

    const result = JSON.parse(await tool.action({ operation: "connect", server_address: "127.0.0.1:12345" }))

    assert.equal(result.ok, true)
    assert.equal(calls.stopActions, 0)
    assert.deepEqual(calls.execute, [
        {
            operation: "connect",
            args: { operation: "connect", server_address: "127.0.0.1:12345" },
        },
    ])
})

test("scan requires a server connection but not a discovered device", async () => {
    const { tool, calls, state } = createTool()
    state.available = false

    const result = JSON.parse(await tool.action({ operation: "scan" }))

    assert.equal(result.ok, true)
    assert.equal(calls.stopActions, 0)
    assert.deepEqual(calls.execute, [{ operation: "scan", args: { operation: "scan" } }])
})

test("invalid arguments do not interrupt an active command", async () => {
    const { tool, calls } = createTool()

    await assert.rejects(
        tool.action({ operation: "oscillate", pattern: [25], interval: 0 }),
        /interval/,
    )

    assert.equal(calls.stopActions, 0)
    assert.deepEqual(calls.execute, [])
})

test("unsupported operations are rejected before stopping active output", async () => {
    const { tool, calls, state } = createTool()
    state.supported = false

    await assert.rejects(tool.action({ operation: "linear", start_position: 10, end_position: 90, duration: 1000 }), /does not support/)

    assert.equal(calls.stopActions, 0)
    assert.deepEqual(calls.execute, [])
})

test("disconnected execution returns a clear error without stopping active output", async () => {
    const { tool, calls, state } = createTool()
    state.available = false
    state.connected = false

    await assert.rejects(tool.action({ operation: "vibrate", intensity: 25 }), /not connected/)

    assert.equal(calls.stopActions, 0)
    assert.deepEqual(calls.execute, [])
})

test("scan reports a clear error while disconnected", async () => {
    const { tool, calls, state } = createTool()
    state.connected = false

    await assert.rejects(tool.action({ operation: "scan" }), /not connected/)

    assert.equal(calls.stopActions, 0)
    assert.deepEqual(calls.execute, [])
})

test("stop uses the emergency stop path", async () => {
    const { tool, calls, state } = createTool()
    state.available = false

    const result = JSON.parse(await tool.action({ operation: "stop" }))

    assert.equal(result.ok, true)
    assert.equal(calls.stopAll, 1)
    assert.equal(calls.stopActions, 0)
    assert.deepEqual(calls.execute, [])
})
