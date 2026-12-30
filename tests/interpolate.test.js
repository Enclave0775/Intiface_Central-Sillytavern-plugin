import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import vm from "node:vm"
import * as buttplug from "buttplug"
import { createIntifaceDeviceAction, registerIntifaceDeviceTool, validateIntifaceArguments } from "../tool-calling.js"

// Runs script.js against a virtual clock so ramp timing can be asserted exactly.
function createHarness({ motors = 0 } = {}) {
    let now = 0
    let timerId = 0
    let tool
    const timers = new Map()
    const outputs = []
    const values = new Map()
    const $ = (selector) => {
        if (typeof selector === "function") return
        const element = {
            val(value) { if (value === undefined) return values.get(selector); values.set(selector, value); return this },
            text() { return this },
            trigger() { return this },
        }
        return element
    }
    const features = new Map(Array.from({ length: motors }, (_, motor) => [motor, {
        hasOutput: (type) => type === buttplug.OutputType.Vibrate,
        runOutput: async (command) => outputs.push({ at: now, motor, percent: command.percent }),
    }]))
    const device = {
        features,
        hasOutput: () => true,
        runOutput: async (command) => outputs.push({ at: now, percent: command.percent }),
    }
    const context = vm.createContext({
        window: { $, SillyTavern: { getContext: () => ({ registerFunctionTool: (value) => { tool = value } }) } },
        registerIntifaceDeviceTool,
        createIntifaceDeviceAction,
        validateIntifaceArguments,
        localStorage: { getItem: () => null },
        console,
        Date: { now: () => now },
        setTimeout: (callback, delay) => { timers.set(++timerId, { callback, at: now + delay }); return timerId },
        clearTimeout: (id) => timers.delete(id),
        clearInterval() {},
        injectedButtplug: buttplug,
        injectedDevice: device,
    })
    const script = readFileSync(new URL("../script.js", import.meta.url), "utf8").replace(/^import .*$/gm, "")
    vm.runInContext(`${script}
        buttplug = injectedButtplug;
        client = { connected: true };
        device = injectedDevice;
        globalThis.testApi = { stopActions };
    `, context)

    async function run(until = Infinity) {
        await new Promise((resolve) => setImmediate(resolve))
        while (timers.size) {
            const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0]
            if (timer.at > until) return
            timers.delete(id)
            now = timer.at
            await timer.callback()
            await new Promise((resolve) => setImmediate(resolve))
        }
    }

    const trace = (motor) => outputs.filter((output) => output.motor === motor)
        .map((output) => [output.at, Math.round(output.percent * 100)])
    return { api: context.testApi, tool, values, timers, outputs, run, trace }
}

test("linear ramps toward the next step and holds the last step of the final loop", async () => {
    const { tool, run, trace } = createHarness()
    await tool.action({ operation: "oscillate", pattern: [0, 40], interval: 400, loop: 2, interpolate: "linear" })
    await run()
    assert.deepEqual(trace(), [
        [0, 0], [100, 10], [200, 20], [300, 30],
        [400, 40], [500, 30], [600, 20], [700, 10],
        [800, 0], [900, 10], [1000, 20], [1100, 30],
        [1200, 40],
        [1600, 0],
    ])
})

test("smooth follows a periodic cubic spline that wraps into the first point", async () => {
    const { tool, run, trace } = createHarness()
    await tool.action({ operation: "rotate", pattern: [0, 50, 100, 50], interval: 400, loop: 2, interpolate: "smooth" })
    await run()
    const cycle = [0, 4, 16, 32, 50, 68, 84, 96, 100, 96, 84, 68, 50, 32, 16, 4]
    const expected = [...cycle, ...cycle.slice(0, 13)].map((value, sample) => [sample * 100, value])
    assert.deepEqual(trace(), [...expected, [3200, 0]])
})

test("smooth accounts for uneven intervals", async () => {
    const { tool, run, trace } = createHarness()
    await tool.action({ operation: "oscillate", pattern: [0, 100], interval: [400, 800], loop: 1, interpolate: "smooth" })
    await run(400)
    assert.deepEqual(trace(), [[0, 0], [100, 20], [200, 50], [300, 80], [400, 100]])
})

test("smooth overshoot stays between zero and each motor's limit", async () => {
    const { tool, values, run, trace } = createHarness({ motors: 2 })
    values.set("#intiface-max-vibrate-1-input", "90")
    values.set("#intiface-max-vibrate-2-input", "40")
    const pattern = [[0, 0], [80, 40], [80, 40], [0, 0]]
    await tool.action({ operation: "vibrate", pattern, interval: 400, loop: 2, interpolate: "smooth" })
    await run()
    for (const [motor, limit] of [[0, 90], [1, 40]]) {
        const levels = trace(motor).map(([, level]) => level)
        assert.equal(Math.max(...levels), limit)
        assert.equal(Math.min(...levels), 0)
    }
})

test("omission stays stepped", async () => {
    for (const interpolate of [undefined, "none"]) {
        const stepped = createHarness()
        await stepped.tool.action({ operation: "constrict", pattern: [10, 90], interval: 400, loop: 1, interpolate })
        await stepped.run()
        assert.deepEqual(stepped.trace(), [[0, 10], [400, 90], [800, 0]])
    }
})

test("ramps each motor independently within its own intensity limit", async () => {
    const { tool, values, run, trace } = createHarness({ motors: 2 })
    values.set("#intiface-max-vibrate-1-input", "50")
    values.set("#intiface-max-vibrate-2-input", "20")
    await tool.action({ operation: "vibrate", pattern: [[0, 100], [100, 0]], interval: 400, loop: 1, interpolate: "linear" })
    await run(400)
    assert.deepEqual(trace(0), [[0, 0], [100, 13], [200, 25], [300, 38], [400, 50]])
    assert.deepEqual(trace(1), [[0, 20], [100, 15], [200, 10], [300, 5], [400, 0]])
})

test("stopping cancels a ramp part way through", async () => {
    for (const operation of ["vibrate", "oscillate", "constrict", "rotate"]) {
        const { api, tool, run, timers, outputs } = createHarness()
        await tool.action({ operation, pattern: [0, 100], interval: 1000, interpolate: "linear" })
        await run(300)
        const sent = outputs.length
        api.stopActions()
        assert.equal(timers.size, 0, operation)
        await run()
        assert.equal(outputs.length, sent, operation)
    }
})

test("short steps are not ramped, keeping the update rate bounded", async () => {
    const { tool, run, trace } = createHarness()
    await tool.action({ operation: "oscillate", pattern: [0, 100], interval: 150, loop: 1, interpolate: "linear" })
    await run()
    assert.deepEqual(trace(), [[0, 0], [150, 100], [300, 0]])
})

test("interpolated points with an unchanged value are combined", async () => {
    const flat = createHarness()
    await flat.tool.action({ operation: "oscillate", pattern: [30, 30, 30], interval: 1000, loop: 1, interpolate: "linear" })
    await flat.run(0)
    assert.deepEqual([...flat.timers.values()].map((timer) => timer.at), [1000])
    await flat.run()
    assert.deepEqual(flat.trace(), [[0, 30], [3000, 0]])

    const slow = createHarness()
    await slow.tool.action({ operation: "constrict", pattern: [0, 2], interval: 1000, loop: 1, interpolate: "linear" })
    assert.deepEqual([...slow.timers.values()].map((timer) => timer.at), [300])
    await slow.run()
    assert.deepEqual(slow.trace(), [[0, 0], [300, 1], [800, 2], [2000, 0]])

    const stepped = createHarness()
    await stepped.tool.action({ operation: "oscillate", pattern: [30, 30], interval: 1000, loop: 1 })
    await stepped.run()
    assert.deepEqual(stepped.trace(), [[0, 30], [1000, 30], [2000, 0]])
})

test("rejects unknown interpolation modes", async () => {
    const { tool } = createHarness()
    await assert.rejects(tool.action({ operation: "vibrate", pattern: [10], interval: 500, interpolate: "cubic" }), /interpolate/)
})
